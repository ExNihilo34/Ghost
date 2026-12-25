//! One connected device: the live link (WebRTC) that carries the picture and sound there, and its
//! mouse, keyboard, clipboard and files back.
//!
//! Three data channels: `control` (in order), `pointer` (mouse moves only: a late one is dropped
//! rather than waited for) and `files`.
use super::displaymode::Mode;
use super::picture::{self, Encoded, Order, Preset};
use super::transfers::{self, Done, Incoming};
use super::{Hub, web::Out};
use crate::log;
use crate::platform;
use crate::util::Locked;
use serde_json::{Value, json};
use std::collections::VecDeque;
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::{Duration, Instant};
use str0m::bwe::{Bitrate, BweKind};
use str0m::change::{SdpAnswer, SdpPendingOffer};
use str0m::channel::{ChannelConfig, ChannelId, Reliability};
use str0m::format::{Codec, FormatParams};
use str0m::media::{Direction, Frequency, MediaKind, MediaTime, Mid, Pt};
use str0m::net::{Protocol, Receive};
use str0m::rtp::{Extension, ExtensionMap};
use str0m::{Candidate, Event, IceConnectionState, Input as RtcIn, Output, Rtc};
use tokio::net::UdpSocket;
use tokio::sync::mpsc;

/// Messages a viewer may send that become mouse and keyboard input on this computer.
const INPUT: [&str; 13] = ["mousemove", "mousedown", "mouseup", "wheel", "keydown", "keyup", "tap", "combo", "text", "paste", "clipboard", "release-all", "ping"];
const STATS_EVERY: Duration = Duration::from_secs(2);
const PICTURE_WAIT: Duration = Duration::from_secs(9);
const MAX_MESSAGE: usize = 1_100_000;
const GOT_EVERY: u64 = 1024 * 1024;              // how often a file's progress is confirmed
const FILE_BUFFER: usize = 512 * 1024;           // how much of a file waits inside the link
const DROPPED: Duration = Duration::from_secs(20);

/// What the rest of Ghost tells a session.
pub enum Tell {
    Answer(String),
    Ice(Value),
    Clipboard(String),
    /// The name, version or what is shared changed.
    Info,
    /// Locked, about to sleep...
    HostState,
    Displays,
    Picked(Option<Vec<std::path::PathBuf>>),
    Mode(Value),
}

pub struct Start { pub id: String, pub device: super::Device, pub quality: String, pub sound: bool, pub out: mpsc::UnboundedSender<Out> }

pub struct Sound { pub at: Instant, pub samples: u64, pub opus: Vec<u8> }

pub struct Net { pub packets: mpsc::Receiver<(SocketAddr, SocketAddr, Vec<u8>)>, pub sockets: Vec<(SocketAddr, Arc<UdpSocket>)> }
impl Net {
    pub async fn open(ips: Vec<std::net::Ipv4Addr>) -> Self {
        let (tx, packets) = mpsc::channel(2048);
        let mut sockets = vec![];
        for ip in ips {
            let made = (|| {
                let s = socket2::Socket::new(socket2::Domain::IPV4, socket2::Type::DGRAM, None)?;
                let _ = s.set_send_buffer_size(4 << 20);
                let _ = s.set_recv_buffer_size(1 << 20);
                s.set_nonblocking(true)?;
                s.bind(&SocketAddr::from((ip, 0)).into())?;
                platform::quiet_udp(&s);
                UdpSocket::from_std(s.into())
            })();
            let Ok(s) = made.map(Arc::new) else { continue };
            let Ok(local) = s.local_addr() else { continue };
            let (r, tx) = (s.clone(), tx.clone());
            tokio::spawn(async move {
                let mut buf = vec![0u8; 2048];
                loop {
                    tokio::select! {
                        _ = tx.closed() => return,
                        got = r.recv_from(&mut buf) => match got {
                            Ok((n, from)) => if tx.send((local, from, buf[..n].to_vec())).await.is_err() { return },
                            Err(_) => tokio::time::sleep(Duration::from_millis(5)).await,
                        }
                    }
                }
            });
            sockets.push((local, s));
        }
        Net { packets, sockets }
    }
    pub fn send(&self, from: SocketAddr, to: SocketAddr, data: &[u8]) {
        if let Some((_, s)) = self.sockets.iter().find(|(a, _)| *a == from) { let _ = s.try_send_to(data, to); }
    }
}

/// A link that can send a picture and sound. Shared with the tests.
pub fn new_rtc() -> Rtc {
    let mut ext = ExtensionMap::empty();
    for (id, e) in [(2, Extension::AbsoluteSendTime), (3, Extension::TransportSequenceNumber), (4, Extension::RtpMid), (5, Extension::PlayoutDelay)] { ext.set(id, e) }
    let mut c = Rtc::builder().clear_codecs().set_extension_map(ext)
        .enable_bwe(Some(Bitrate::kbps(6000)))
        .set_stats_interval(Some(STATS_EVERY))
        .set_send_buffer_video(4000)
        .set_sctp_max_buffered_amount(4 * 1024 * 1024);
    c.codec_config().add_h264(Pt::new_with_value(102), Some(Pt::new_with_value(103)), true, 0x42e01f);
    c.codec_config().add_config(Pt::new_with_value(111), None, Codec::Opus, Frequency::FORTY_EIGHT_KHZ, Some(2),
        FormatParams { min_p_time: Some(10), use_inband_fec: Some(true), ..Default::default() });
    c.build(Instant::now())
}

/// Sends the rest of a file bit by bit, as fast as the device takes it.
struct Sending { id: String, file: std::fs::File, left: u64 }

struct Session {
    hub: Arc<Hub>,
    id: String,
    device: super::Device,
    out: mpsc::UnboundedSender<Out>,
    rtc: Rtc,
    pending: Option<SdpPendingOffer>,
    early_ice: Vec<Value>,
    video: Mid,
    audio: Mid,
    control: ChannelId,
    pointer: ChannelId,
    files: ChannelId,
    control_open: bool,
    files_open: bool,
    orders: std::sync::mpsc::Sender<Order>,
    preset: Preset,
    estimate: u64,
    last_move: i64,
    sound_on: bool,
    has_sound: bool,
    incoming: Option<Incoming>,
    pulling: bool,
    pull_queue: VecDeque<transfers::Outgoing>,
    sending: Option<Sending>,
    // For the numbers a device shows:
    frames: u32,
    size: (u32, u32),
    encode_ms: f32,
    bytes: Option<(u64, Instant)>,
    rtt: Option<Duration>,
    first_picture: bool,
    dropped_at: Option<Instant>,
    over: bool,
}

/// Runs until the device leaves (its channel closes) or the link is lost for good.
pub async fn run(hub: Arc<Hub>, s: Start, mut tells: mpsc::UnboundedReceiver<Tell>) {
    let ips = super::net::stream_ips(&platform::cards());
    let mut net = Net::open(ips).await;
    let mut rtc = new_rtc();
    for (addr, _) in &net.sockets { if let Ok(c) = Candidate::host(*addr, "udp") { rtc.add_local_candidate(c); } }

    let with_sound = platform::HAS_SOUND && hub.store.get().is("shareSound");
    let mut api = rtc.sdp_api();
    let channel = |label: &str, ordered, reliability| ChannelConfig { label: label.into(), ordered, reliability, negotiated: None, protocol: String::new() };
    let video = api.add_media(MediaKind::Video, Direction::SendOnly, Some("ghost-picture".into()), Some("picture".into()), None);
    // Sound travels in its own stream: viewers then don't hold the picture back to line it up.
    let audio = api.add_media(MediaKind::Audio, Direction::SendOnly, Some("ghost-sound".into()), Some("sound".into()), None);
    let control = api.add_channel_with_config(channel("control", true, Reliability::Reliable));
    let pointer = api.add_channel_with_config(channel("pointer", false, Reliability::MaxRetransmits { retransmits: 0 }));
    let files = api.add_channel_with_config(channel("files", true, Reliability::Reliable));
    let Some((offer, pending)) = api.apply() else { return };
    let _ = s.out.send(Out::Json(json!({"type": "offer", "sessionId": s.id, "offer": {"type": "offer", "sdp": offer.to_sdp_string()}})));

    let preset = Preset::named(&s.quality);
    let (orders, order_rx) = std::sync::mpsc::channel();
    let (pic_tx, mut pictures) = mpsc::channel::<Encoded>(4);
    picture::start(hub.clone(), preset, order_rx, pic_tx);
    let (sound_tx, mut sounds) = mpsc::channel::<Sound>(16);
    let speaker = if with_sound { platform::listen(sound_tx).map_err(|e| log!("Sound capture failed ({e}); sharing the picture only")).ok() } else { None };

    let mut me = Session {
        id: s.id, device: s.device, out: s.out, rtc, pending: Some(pending), early_ice: vec![], video, audio, control, pointer, files, control_open: false, files_open: false,
        orders, preset, estimate: 6_000_000, last_move: -1, sound_on: s.sound, has_sound: speaker.is_some(), incoming: None, pulling: false, pull_queue: VecDeque::new(), sending: None,
        frames: 0, size: (0, 0), encode_ms: 0.0, bytes: None, rtt: None, first_picture: false, dropped_at: None, over: false, hub,
    };
    me.rtc.bwe().set_bitrate(Bitrate::kbps(300), Bitrate::kbps(preset.max_kbps as u64));

    let mut stats = tokio::time::interval(STATS_EVERY);
    stats.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    stats.tick().await;
    let started = Instant::now();
    loop {
        let wake = match me.flush(&net) { Ok(t) => t, Err(e) => { log!("Session ended: {e}"); break } };
        if me.over || !me.rtc.is_alive() { break }
        if me.dropped_at.is_some_and(|t| t.elapsed() > DROPPED) { log!("Session ended: the connection was lost"); break }
        if !me.first_picture && started.elapsed() > PICTURE_WAIT && me.control_open {
            me.hub.kick(Some(&me.id), "no-picture", "That computer couldn’t capture its screen. Restart Ghost there and try again.");
            break;
        }
        // Nothing left to send: sleep until something happens.
        let idle = wake.saturating_duration_since(Instant::now());
        let result = tokio::select! {
            biased;
            tell = tells.recv() => match tell { Some(t) => me.told(t), None => break },
            got = net.packets.recv() => match got {
                Some(p) => {
                    let mut r = me.receive(p);
                    // Each packet is worked through before the next: the encryption holds only a few at a time.
                    while r.is_ok() { match net.packets.try_recv() { Ok(p) => { r = me.flush(&net).map(drop); if r.is_ok() { r = me.receive(p) } } Err(_) => break } }
                    r
                }
                None => break,
            },
            Some(p) = pictures.recv() => me.show(p),
            Some(a) = sounds.recv() => me.play(a),
            _ = stats.tick() => { me.report(); Ok(()) }
            _ = tokio::time::sleep(idle) => me.rtc.handle_input(RtcIn::Timeout(Instant::now())),
        };
        if let Err(e) = result { log!("Session ended: {e}"); break }
    }
    let _ = me.rtc.close();
    let _ = me.flush(&net);
    let _ = me.orders.send(Order::Stop);
    me.hub.input.release_all();
    drop(speaker);
}

type Res = Result<(), str0m::error::RtcError>;

impl Session {
    // Sends everything that is ready. → when to look again.
    fn flush(&mut self, net: &Net) -> Result<Instant, str0m::error::RtcError> {
        loop {
            match self.rtc.poll_output()? {
                Output::Transmit(t) => net.send(t.source, t.destination, &t.contents),
                Output::Event(e) => self.event(e),
                Output::Timeout(t) => {
                    if !self.feed_file() { return Ok(t) }
                }
            }
        }
    }
    fn receive(&mut self, (local, from, data): (SocketAddr, SocketAddr, Vec<u8>)) -> Res {
        let Ok(contents) = data.as_slice().try_into() else { return Ok(()) };
        self.rtc.handle_input(RtcIn::Receive(Instant::now(), Receive { proto: Protocol::Udp, source: from, destination: local, contents }))
    }

    fn event(&mut self, e: Event) {
        match e {
            Event::Connected => { log!("Streaming to {}", self.device.name); let _ = self.orders.send(Order::Go); }
            Event::IceConnectionStateChange(st) => {
                self.dropped_at = (st == IceConnectionState::Disconnected).then(Instant::now);
                if self.dropped_at.is_some() { self.hub.input.release_all() }
            }
            Event::ChannelOpen(id, _) if id == self.control => {
                self.control_open = true;
                self.info();
                self.say(&self.hub.host_state());
                self.displays();
            }
            Event::ChannelOpen(id, _) if id == self.files => {
                self.files_open = true;
                if let Some(mut c) = self.rtc.channel(self.files) { let _ = c.set_buffered_amount_low_threshold(FILE_BUFFER / 2); }
            }
            Event::ChannelData(d) => {
                if d.id == self.files { self.file_data(d.binary, &d.data) } else if !d.binary && d.data.len() <= MAX_MESSAGE && let Ok(v) = serde_json::from_slice::<Value>(&d.data) { self.heard(v) }
            }
            Event::ChannelClose(id) if id == self.control => {
                self.control_open = false;
                self.hub.input.release_all();
                self.dropped_at.get_or_insert_with(Instant::now);
            }
            Event::KeyframeRequest(_) => { let _ = self.orders.send(Order::Whole); }
            Event::EgressBitrateEstimate(BweKind::Twcc { estimate, .. }) => {
                self.estimate = estimate.as_u64();
                let _ = self.orders.send(Order::Rate(self.estimate));
            }
            Event::PeerStats(s) => {
                self.rtt = s.selected_candidate_pair.as_ref().and_then(|p| p.current_round_trip_time).or(s.rtt).or(self.rtt);
                let now = (s.bytes_tx, s.timestamp);
                let kbps = self.bytes.map(|(b, t)| (now.0.saturating_sub(b) as f64 * 8.0 / now.1.duration_since(t).as_millis().max(1) as f64).round() as u64);
                self.bytes = Some(now);
                self.hub.stats(&self.id, |st| st["kbps"] = json!(kbps));
            }
            _ => {}
        }
    }

    // ---------- to the device ----------
    fn say(&mut self, v: &Value) { self.write(self.control, v) }
    fn say_file(&mut self, v: Value) { self.write(self.files, &v) }
    fn write(&mut self, ch: ChannelId, v: &Value) {
        if let Some(mut c) = self.rtc.channel(ch) && !matches!(c.write(false, v.to_string().as_bytes()), Ok(true)) { log!("A message didn't fit in the link") }
    }
    /// What this computer is and can do, so the viewer shows only what works.
    fn info(&mut self) {
        let v = json!({
            "type": "host-info", "name": self.hub.store.get().name(), "version": crate::util::VERSION, "platform": platform::NAME, "sound": self.has_sound,
            "clipboard": self.hub.store.get().is("clipboardSync"), "files": true, "pull": true, "picture": true, "lock": true, "quality": self.preset.name,
        });
        if self.control_open { self.say(&v) }
    }
    fn displays(&mut self) {
        let v = self.hub.screens.describe();
        if self.control_open { self.say(&v) }
    }
    fn show(&mut self, p: Encoded) -> Res {
        let p = match p { Encoded::Picture(p) => p, Encoded::Failed(why) => {
            log!("Screen capture failed: {why}");
            if !self.first_picture { self.hub.kick(Some(&self.id), "no-picture", "That computer couldn’t capture its screen. Restart Ghost there and try again."); self.over = true; }
            return Ok(());
        } };
        if !self.first_picture { self.first_picture = true; log!("First picture: {}×{}", p.width, p.height) }
        self.frames += u32::from(p.new);
        self.size = (p.width, p.height);
        self.encode_ms = if self.encode_ms == 0.0 { p.took } else { self.encode_ms * 0.9 + p.took * 0.1 };
        let Some(w) = self.rtc.writer(self.video) else { return Ok(()) };
        let Some(pt) = w.payload_params().next().map(|x| x.pt()) else { return Ok(()) };
        let none = MediaTime::from_millis(0);
        w.playout_delay(none, none).write(pt, p.at, MediaTime::new(p.ticks, Frequency::NINETY_KHZ), p.data)
    }
    fn play(&mut self, a: Sound) -> Res {
        if !self.sound_on || !self.rtc.is_connected() { return Ok(()) }
        let Some(w) = self.rtc.writer(self.audio) else { return Ok(()) };
        let Some(pt) = w.payload_params().next().map(|x| x.pt()) else { return Ok(()) };
        w.write(pt, a.at, MediaTime::new(a.samples, Frequency::FORTY_EIGHT_KHZ), a.opus)
    }
    fn report(&mut self) {
        let fps = (self.frames as f64 / STATS_EVERY.as_secs_f64()).round() as u32;
        self.frames = 0;
        let limit = if self.estimate < 2_500_000.min(self.preset.max_kbps as u64 * 900) { "bandwidth" } else { "none" };
        let (w, h) = self.size;
        let st = self.hub.stats(&self.id, |st| {
            for (k, v) in [("fps", json!(fps)), ("width", json!(w)), ("height", json!(h)), ("codec", json!("H264")), ("encoder", json!("Ghost")), ("limit", json!(limit)),
                ("rtt", json!(self.rtt.map(|r| r.as_millis() as u64))), ("encodeMs", json!((self.encode_ms * 10.0).round() / 10.0))] { st[k] = v }
        });
        if !self.control_open { return }
        let mut v = st;
        v["type"] = json!("host-stats");
        v["pc"] = self.hub.health();
        self.say(&v);
    }

    // ---------- from the device ----------
    fn heard(&mut self, msg: Value) {
        let Some(kind) = msg.get("type").and_then(Value::as_str) else { return };
        // Moves travel on a fast lane that may arrive out of order: keep the newest, and never one
        // older than a click (that would nudge the pointer mid-click).
        let seq = msg.get("seq").and_then(Value::as_i64);
        if kind == "mousemove" && let Some(n) = seq && n <= self.last_move && self.last_move - n < 1_000_000 { return }
        if let Some(n) = seq && (n > self.last_move || kind == "mousemove") { self.last_move = n }
        if INPUT.contains(&kind) {
            if kind == "clipboard" && !self.hub.store.get().is("clipboardSync") { return }
            self.hub.input.push(msg);
            return;
        }
        match kind {
            "switch-display" => {
                let id = match &msg["displayId"] { Value::String(s) => s.clone(), v => v.to_string() };
                self.hub.screens.select(&id);
                let _ = self.orders.send(Order::Screen);
                self.displays();
            }
            "quality" => {
                self.preset = Preset::named(msg["preset"].as_str().unwrap_or(""));
                self.rtc.bwe().set_bitrate(Bitrate::kbps(300), Bitrate::kbps(self.preset.max_kbps as u64));
                let _ = self.orders.send(Order::Preset(self.preset));
                self.say(&json!({"type": "quality", "preset": self.preset.name}));
            }
            "lock" => { self.hub.input.release_all(); platform::lock_screen() }
            "audio" => self.sound_on = msg["enabled"].as_bool().unwrap_or(false),
            "file-pull" => self.pull(),
            "file-pull-cancel" => self.cancel_pull(),
            "display-mode" => {
                let side = |k: &str| msg[k].as_f64().unwrap_or(0.0).clamp(0.0, 20_000.0) as u32;
                let op = match msg["op"].as_str() { Some(o @ ("fit" | "set" | "reset")) => o.to_string(), _ => "list".into() };
                let (hub, id, want) = (self.hub.clone(), self.id.clone(), Mode { width: side("width"), height: side("height") });
                // Windows can take a second to change a screen: not on this task.
                tokio::task::spawn_blocking(move || {
                    let mut v = hub.screens.size(&op, want);
                    v["type"] = json!("display-mode");
                    v["op"] = json!(op);
                    hub.tell(&id, Tell::Mode(v));
                });
            }
            _ => {}
        }
    }

    fn told(&mut self, t: Tell) -> Res {
        match t {
            Tell::Answer(sdp) => {
                let Some(pending) = self.pending.take() else { return Ok(()) };
                let answer = SdpAnswer::from_sdp_string(&sdp).map_err(|e| { log!("The answer can't be read: {e}"); }).ok();
                let Some(answer) = answer else { self.over = true; return Ok(()) };
                self.rtc.sdp_api().accept_answer(pending, answer)?;
                for c in std::mem::take(&mut self.early_ice) { self.ice(&c) }
            }
            Tell::Ice(c) => if self.pending.is_some() { if self.early_ice.len() < 64 { self.early_ice.push(c) } } else { self.ice(&c) },
            Tell::Clipboard(text) => if self.control_open { self.say(&json!({"type": "clipboard", "text": text})) },
            Tell::Info => self.info(),
            Tell::HostState => { let v = self.hub.host_state(); if self.control_open { self.say(&v) } }
            Tell::Displays => { let _ = self.orders.send(Order::Screen); self.displays() }
            Tell::Picked(files) => self.picked(files),
            Tell::Mode(v) => {
                let refresh = v["ok"] == true && v["op"] != "list";
                self.say(&v);
                if refresh { let _ = self.orders.send(Order::Screen); self.displays() }
            }
        }
        Ok(())
    }
    // Names ending in .local (which browsers use to hide addresses) can't be looked up here; those
    // devices are found when they knock on one of our own addresses.
    fn ice(&mut self, c: &Value) {
        let Some(line) = c.get("candidate").and_then(Value::as_str).filter(|l| !l.is_empty()) else { return };
        if let Ok(c) = Candidate::from_sdp_string(line) { self.rtc.add_remote_candidate(c) }
    }

    // ---------- files from the device ----------
    fn file_data(&mut self, binary: bool, data: &[u8]) {
        if binary {
            let Some(job) = self.incoming.as_mut() else { return };
            let before = job.got / GOT_EVERY;
            match job.add(data) {
                // Tell the sender how much is safely stored, so it never runs far ahead of a slow disk.
                Ok(()) => if job.got / GOT_EVERY > before { let v = json!({"type": "file-got", "id": job.id, "bytes": job.got}); self.say_file(v) },
                Err(e) => { let v = json!({"type": "file-failed", "id": job.id, "error": e}); self.incoming = None; self.say_file(v) }
            }
            return;
        }
        let Ok(m) = serde_json::from_slice::<Value>(data) else { return };
        let id = match &m["id"] { Value::String(s) => s.clone(), v => v.to_string() };
        match m["type"].as_str() {
            Some("file-start") => {
                self.incoming = None;
                let name = m["name"].as_str().unwrap_or("file");
                let size = m["size"].as_u64().or_else(|| m["size"].as_f64().filter(|f| *f >= 0.0).map(|f| f as u64));
                let v = match Incoming::start(&crate::util::received_dir(), &id, name, size, m["picture"] == true) {
                    Ok((job, saved)) => { self.incoming = Some(job); json!({"type": "file-ack", "id": id, "ok": true, "savedAs": saved}) }
                    Err(e) => json!({"type": "file-ack", "id": id, "ok": false, "error": e}),
                };
                self.say_file(v);
            }
            Some("file-end") if self.incoming.as_ref().is_some_and(|j| j.id == id) => {
                let done = self.incoming.take().expect("checked").end();
                let v = match done {
                    Ok(Done::File { path, name }) => { self.hub.received(&name, &path, &self.device.name); json!({"type": "file-done", "id": id, "ok": true, "savedAs": name, "folder": "Downloads › Ghost"}) }
                    Ok(Done::Picture(p)) => match self.hub.paste_picture(&p) { Ok(()) => json!({"type": "file-done", "id": id, "ok": true}), Err(e) => json!({"type": "file-done", "id": id, "ok": false, "error": e}) },
                    Err(e) => json!({"type": "file-done", "id": id, "ok": false, "error": e}),
                };
                self.say_file(v);
            }
            Some("file-abort") if self.incoming.as_ref().is_some_and(|j| j.id == id) => self.incoming = None,
            _ => {}
        }
    }

    // ---------- files to the device ----------
    // The person picks them in a window on this computer.
    fn pull(&mut self) {
        if self.pulling { return }
        self.pulling = true;
        let (hub, id, name) = (self.hub.clone(), self.id.clone(), self.device.name.clone());
        std::thread::spawn(move || {
            let files = match crate::util::test_dir() {
                Some(d) => Some(std::fs::read_to_string(d.join("picks.txt")).unwrap_or_default().lines().filter(|l| !l.is_empty()).map(Into::into).collect()),
                None => platform::pick_files(&name),
            };
            hub.tell(&id, Tell::Picked(files));
        });
    }
    fn picked(&mut self, files: Option<Vec<std::path::PathBuf>>) {
        if !self.pulling { return }
        let Some(files) = files else { self.pulling = false; self.say_file(json!({"type": "pull-none", "error": "That computer couldn’t open its file window."})); return };
        let list = transfers::open_picked(&files);
        if list.is_empty() { self.pulling = false; self.say_file(json!({"type": "pull-none"})); return }
        self.pull_queue = list.into();
        self.next_file();
    }
    fn next_file(&mut self) {
        while let Some(f) = self.pull_queue.pop_front() {
            match f.file {
                Err(e) => { let too_big = e.is_none(); self.say_file(json!({"type": "pull-skip", "name": f.name, "size": f.size, "tooBig": too_big, "error": e.unwrap_or_else(|| "Files up to 2 GB can be sent.".into())})) }
                Ok(file) => {
                    let id = crate::util::hex(&crate::util::random::<8>());
                    self.say_file(json!({"type": "pull-start", "id": id, "name": f.name, "size": f.size}));
                    self.sending = Some(Sending { id, file, left: f.size });
                    return;
                }
            }
        }
        self.pulling = false;
    }
    fn cancel_pull(&mut self) {
        self.pull_queue.clear();
        if let Some(s) = self.sending.take() { self.say_file(json!({"type": "pull-abort", "id": s.id})) }
        self.pulling = false;
    }
    // Puts the next pieces of a file in the link while there is room. True when it added something.
    fn feed_file(&mut self) -> bool {
        let Some(mut s) = self.sending.take() else { return false };
        let Some(mut ch) = self.rtc.channel(self.files) else { self.pulling = false; return false };
        if ch.buffered_amount() > FILE_BUFFER { self.sending = Some(s); return false }
        if s.left == 0 {
            log!("Sent a file");
            self.say_file(json!({"type": "pull-end", "id": s.id}));
            self.next_file();
            return true;
        }
        match transfers::next_piece(&mut s.file, s.left) {
            Ok(p) if !p.is_empty() && matches!(ch.write(true, &p), Ok(true)) => { s.left -= p.len() as u64; self.sending = Some(s) }
            _ => { self.say_file(json!({"type": "pull-abort", "id": s.id})); self.next_file() }
        }
        true
    }
}
