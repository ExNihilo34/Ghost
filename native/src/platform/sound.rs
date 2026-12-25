//! What the computer plays, as Opus packets of 20 ms.
use crate::host::session::Sound;
use crate::log;
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender, channel};
use std::time::{Duration, Instant};

const FRAME: usize = 960;       // 20 ms at 48,000 a second

/// Any number of channels at any speed → stereo at 48,000 a second.
pub struct Resample { step: f64, at: f64, last: [f32; 2], channels: usize }
impl Resample {
    pub fn new(rate: u32, channels: usize) -> Self { Self { step: rate as f64 / 48_000.0, at: 1.0, last: [0.0; 2], channels: channels.max(1) } }
    pub fn feed(&mut self, from: &[f32], to: &mut Vec<f32>) {
        for f in from.chunks_exact(self.channels) {
            let now = match f { [m] => [*m; 2], [l, r] => [*l, *r], [l, r, c, _, rest @ ..] if !rest.is_empty() => [l + c * 0.7 + rest[0] * 0.7, r + c * 0.7 + rest.get(1).copied().unwrap_or(0.0) * 0.7], f => [f[0], f[1]] };
            while self.at <= 1.0 {
                for c in 0..2 { to.push((self.last[c] + (now[c] - self.last[c]) * self.at as f32).clamp(-1.0, 1.0)) }
                self.at += self.step;
            }
            self.at -= 1.0;
            self.last = now;
        }
    }
}

fn play(out: &tokio::sync::mpsc::Sender<Sound>, stop: &Receiver<()>, clock: Instant) -> Result<bool, String> {
    let s = |e: &dyn std::fmt::Display| e.to_string();
    let device = cpal::default_host().default_output_device().ok_or("this computer has no speakers")?;
    let config = device.default_output_config().map_err(|e| s(&e))?;
    if config.sample_format() != cpal::SampleFormat::F32 { return Err(format!("unexpected sound format {}", config.sample_format())) }
    let (tx, rx) = channel::<Result<Vec<f32>, String>>();
    let bad = tx.clone();
    let (rate, channels) = (config.sample_rate(), config.channels() as usize);
    // Listening to a device that plays: Windows calls it loopback.
    let stream = device.build_input_stream(config.into(), move |d: &[f32], _: &_| { let _ = tx.send(Ok(d.to_vec())); }, move |e| { let _ = bad.send(Err(e.to_string())); }, None).map_err(|e| s(&e))?;
    stream.play().map_err(|e| s(&e))?;
    let mut enc = opus::Encoder::new(48_000, opus::Channels::Stereo, opus::Application::Audio).map_err(|e| s(&e))?;
    let _ = enc.set_bitrate(opus::Bitrate::Bits(128_000));
    let mut re = Resample::new(rate, channels);
    let mut have: Vec<f32> = vec![];
    let mut packet = [0u8; 1500];
    let mut samples = 0u64;
    loop {
        if !matches!(stop.try_recv(), Err(std::sync::mpsc::TryRecvError::Empty)) { return Ok(false) }
        match rx.recv_timeout(Duration::from_millis(100)) {
            Ok(Ok(d)) => {
                // Nothing arrives while nothing plays; afterwards the clock has moved on.
                let now = clock.elapsed().as_micros() as u64 * 48 / 1000;
                if now > samples + 9_600 { samples = now; have.clear() }
                re.feed(&d, &mut have);
                let mut used = 0;
                while have.len() - used >= FRAME * 2 {
                    let n = enc.encode_float(&have[used..used + FRAME * 2], &mut packet).map_err(|e| s(&e))?;
                    used += FRAME * 2;
                    if out.is_closed() { return Ok(false) }
                    let _ = out.try_send(Sound { at: Instant::now(), samples, opus: packet[..n].to_vec() });
                    samples += FRAME as u64;
                }
                have.drain(..used);
            }
            Ok(Err(e)) => return Err(e),
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => return Err("the sound stopped".into()),
        }
    }
}
/// Listens until what it returns is dropped.
pub fn listen(out: tokio::sync::mpsc::Sender<Sound>) -> Result<Sender<()>, String> {
    if cpal::default_host().default_output_device().is_none() { return Err("this computer has no speakers".into()) }
    let (tx, stop) = channel();
    std::thread::Builder::new().name("sound".into()).spawn(move || {
        super::hurry_thread();
        let clock = Instant::now();
        let mut said = false;
        // Headphones come and go: start again on whatever plays now.
        loop {
            match play(&out, &stop, clock) { Ok(_) => return, Err(e) => if !std::mem::replace(&mut said, true) { log!("Sound: {e}; trying again") } }
            if !matches!(stop.recv_timeout(Duration::from_secs(1)), Err(RecvTimeoutError::Timeout)) { return }
        }
    }).map_err(|e| e.to_string())?;
    Ok(tx)
}
