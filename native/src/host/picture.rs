//! From the screen to the pieces of video that go to the device.
//!
//! One thread looks at the screen and makes the picture as small as the connection needs; another
//! packs it as H.264. While one picture is being packed, the next one is already being made, just in
//! time to be as new as possible. A screen that doesn't change costs next to nothing: nothing is packed, apart from a few
//! extra passes right after a change that make text perfectly sharp, and one tiny picture a second
//! so that the other side can notice a lost packet.
//!
//! On a weak connection there are fewer pictures a second, not blurrier ones: text stays readable.
use super::Hub;
use crate::log;
use crate::platform::{Capture, Got};
use openh264_sys2::*;
use std::ffi::c_void;
use std::sync::Arc;
use std::sync::mpsc::{Receiver, SyncSender, TryRecvError, sync_channel};
use std::time::{Duration, Instant};
use tokio::sync::mpsc::Sender;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Preset { pub name: &'static str, pub max_kbps: u32, pub fps: u32, pub max_height: u32, pub film: bool }
const PRESETS: [Preset; 4] = [
    Preset { name: "auto", max_kbps: 20_000, fps: 60, max_height: 0, film: false },
    Preset { name: "sharp", max_kbps: 30_000, fps: 30, max_height: 0, film: false },
    Preset { name: "smooth", max_kbps: 20_000, fps: 60, max_height: 1080, film: true },
    Preset { name: "saver", max_kbps: 2500, fps: 30, max_height: 720, film: false },
];
impl Preset {
    pub fn named(n: &str) -> Self { *PRESETS.iter().find(|p| p.name == n).unwrap_or(&PRESETS[0]) }
}

pub enum Order {
    /// The link is up: start sending.
    Go,
    /// The device missed something: send a whole picture.
    Whole,
    /// The connection carries this many bits a second now.
    Rate(u64),
    Preset(Preset),
    /// Another screen was chosen, or this one changed.
    Screen,
    Stop,
}
pub struct Picture { pub at: Instant, pub ticks: u64, pub data: Vec<u8>, pub width: u32, pub height: u32, pub took: f32, pub new: bool }
pub enum Encoded { Picture(Picture), Failed(String) }

const REFINE_EVERY: Duration = Duration::from_millis(70);
/// How finely a still picture is packed, step by step: text ends up as sharp as on the screen itself.
/// The encoder leaves a still block alone once it is at 26 or finer, and unless it gets at least 6 finer.
const REFINE: [i32; 3] = [35, 28, 18];
const STILL_EVERY: Duration = Duration::from_millis(1000);
const MAX_SIDE: (u32, u32) = (3840, 2160);       // the most this H.264 encoder takes

/// The size to send: at most the preset's height and what the encoder takes, both sides even.
pub fn fit(w: u32, h: u32, max_height: u32) -> (u32, u32) {
    let (mw, mh) = if w >= h { MAX_SIDE } else { (MAX_SIDE.1, MAX_SIDE.0) };
    let mh = if max_height > 0 { mh.min(max_height) } else { mh };
    let s = (mw as f64 / w as f64).min(mh as f64 / h as f64).min(1.0);
    let even = |v: u32| (((v as f64 * s).round() as u32) & !1).max(16);
    (even(w), even(h))
}

/// A picture on its way to the packing thread, and what comes back once it is packed.
struct Job { yuv: Yuv, preset: Preset, rate: u32, qp: Option<i32>, whole: bool, began: Instant, ticks: u64, new: bool }
struct Done { yuv: Yuv, bits: f64, took: Duration, again: bool }

pub fn start(hub: Arc<Hub>, preset: Preset, orders: Receiver<Order>, to: Sender<Encoded>) {
    let (jobs, work) = sync_channel::<Job>(2);
    let (back, done) = sync_channel::<Done>(4);
    let out = to.clone();
    std::thread::Builder::new().name("packing".into()).spawn(move || {
        crate::platform::hurry_thread();
        pack(&work, &back, &out);
    }).expect("a thread");
    std::thread::Builder::new().name("picture".into()).spawn(move || {
        crate::platform::hurry_thread();
        Studio { hub, preset, to, jobs, done, spare: Vec::new(), busy: 0, pace: Pace::default(), rate: 6_000_000, debt: 0.0, paid: Instant::now(), start: Instant::now(), whole: true, screen: Vec::new() }.run(&orders);
    }).expect("a thread");
}

/// The packing thread: ends when either side is gone.
fn pack(work: &Receiver<Job>, back: &SyncSender<Done>, to: &Sender<Encoded>) {
    let mut enc: Option<(Encoder, Preset)> = None;
    while let Ok(j) = work.recv() {
        let from = Instant::now();
        let mut whole = j.whole;
        if enc.as_ref().is_none_or(|(e, p)| e.size != j.yuv.size || *p != j.preset) {
            enc = match Encoder::new(j.yuv.size, j.preset.fps, j.rate, j.preset.film) { Ok(e) => Some((e, j.preset)), Err(e) => { let _ = to.blocking_send(Encoded::Failed(e)); return } };
            whole = true;
        }
        let (e, _) = enc.as_mut().expect("just made");
        e.rate(j.rate);
        e.fixed(j.qp);
        let (width, height) = j.yuv.size;
        let data = e.encode(&j.yuv, j.ticks / 90, whole).unwrap_or_else(|why| { log!("Encoder: {why}"); enc = None; Vec::new() });
        let (bits, again) = (data.len() as f64 * 8.0, enc.is_none());
        if !data.is_empty() {
            let p = Picture { at: j.began, ticks: j.ticks, data, width, height, took: j.began.elapsed().as_secs_f32() * 1000.0, new: j.new };
            if to.blocking_send(Encoded::Picture(p)).is_err() { return }
        }
        if back.send(Done { yuv: j.yuv, bits, took: from.elapsed(), again }).is_err() { return }
    }
}

/// How long the two halves of the work take, so that the next picture is ready just when the packing thread is.
#[derive(Default)]
struct Pace { making: f64, packing: f64, free: Option<Instant> }
impl Pace {
    fn learn(old: &mut f64, now: Duration) { let n = now.as_secs_f64(); *old = if *old == 0.0 { n } else { *old * 0.8 + n * 0.2 } }
    /// How long to wait before looking at the screen again.
    fn wait(&self, now: Instant) -> Duration {
        let Some(free) = self.free else { return Duration::ZERO };
        (free.saturating_duration_since(now)).saturating_sub(Duration::from_secs_f64(self.making * 1.2 + 0.001))
    }
}

struct Studio {
    hub: Arc<Hub>,
    preset: Preset,
    to: Sender<Encoded>,
    jobs: SyncSender<Job>,
    done: Receiver<Done>,
    spare: Vec<Yuv>,
    busy: usize,                // pictures with the packing thread
    pace: Pace,
    rate: u64,
    debt: f64,                  // bits sent beyond what the connection has carried away by now
    paid: Instant,
    start: Instant,
    whole: bool,
    screen: Vec<u8>,            // the picture, made smaller when needed
}

impl Studio {
    fn target(&self) -> u32 { ((self.rate as f64 * 0.9) as u32).clamp(250_000, self.preset.max_kbps * 1000) }
    fn pay(&mut self) {
        let now = Instant::now();
        self.debt = (self.debt - now.duration_since(self.paid).as_secs_f64() * self.target() as f64).max(0.0);
        self.paid = now;
    }
    /// Takes back what is packed, waiting at most this long for the first. False when the packing thread is gone.
    fn collect(&mut self, wait: Duration) -> bool {
        use std::sync::mpsc::RecvTimeoutError::{Disconnected, Timeout};
        let mut wait = if self.busy > 0 { wait } else { Duration::ZERO };
        loop {
            match self.done.recv_timeout(wait) {
                Ok(d) => {
                    self.busy -= 1;
                    self.debt += d.bits;
                    self.whole |= d.again;
                    Pace::learn(&mut self.pace.packing, d.took);
                    self.pace.free = (self.busy > 0).then(|| Instant::now() + Duration::from_secs_f64(self.pace.packing));
                    self.spare.push(d.yuv);
                }
                Err(Timeout) => return true,
                Err(Disconnected) => return false,
            }
            wait = Duration::ZERO;
        }
    }

    fn run(mut self, orders: &Receiver<Order>) {
        let mut going = false;
        let mut cap: Option<Box<dyn Capture>> = None;
        let (mut fresh, mut still_since, mut refined, mut last_sent, mut fails) = (false, Instant::now(), 0, Instant::now(), 0u32);
        loop {
            loop {
                let next = if going { orders.try_recv() } else { orders.recv().map_err(|_| TryRecvError::Disconnected) };
                match next {
                    Ok(Order::Go) => { going = true; self.whole = true; self.paid = Instant::now() }
                    Ok(Order::Whole) => self.whole = true,
                    Ok(Order::Rate(r)) => self.rate = r,
                    Ok(Order::Preset(p)) => { self.preset = p; fresh = true }
                    Ok(Order::Screen) => cap = None,
                    Ok(Order::Stop) | Err(TryRecvError::Disconnected) => return,
                    Err(TryRecvError::Empty) => break,
                }
            }
            if !self.collect(Duration::ZERO) { return }
            // One picture being packed and one ready is enough: any more would only be older.
            if self.busy > 1 { if !self.collect(Duration::from_millis(20)) { return } continue }
            let early = self.pace.wait(Instant::now());
            if self.busy > 0 && early > Duration::from_millis(1) { if !self.collect(early) { return } continue }
            // ---------- look ----------
            let frame_time = Duration::from_secs_f64(1.0 / self.preset.fps as f64);
            let Some(c) = cap.as_mut() else {
                match self.hub.screens.capture() {
                    Ok(c) => { cap = Some(c); fresh = true; self.whole = true; fails = 0 }
                    Err(e) => {
                        // The system can end a capture by itself (a graphics driver restart, a screen that
                        // was unplugged, the lock screen): keep trying, so the picture comes back.
                        fails += 1;
                        if fails == 1 { log!("Capturing the screen: {e}") }
                        if fails == 12 { if self.to.blocking_send(Encoded::Failed(e)).is_err() { return } }
                        std::thread::sleep(Duration::from_millis((200 * u64::from(fails)).min(3000)));
                    }
                }
                continue;
            };
            let began = Instant::now();
            match c.look(frame_time) {
                Ok(Got::New) => { fresh = true; still_since = began; refined = 0 }
                Ok(Got::Same) => {}
                Err(e) => { log!("Capturing the screen again: {e}"); cap = None; std::thread::sleep(Duration::from_millis(50)); continue }
            }
            // ---------- is it time to send? ----------
            let target = self.target();
            self.pay();
            let since = last_sent.elapsed();
            let room = self.debt < target as f64 * 0.12 && self.to.capacity() > 1;
            let refine = !fresh && refined < REFINE.len() && still_since.elapsed() > REFINE_EVERY && since > REFINE_EVERY && self.busy == 0;
            let due = self.whole || fresh || refine || since > STILL_EVERY;
            if !due || !room || (since + Duration::from_millis(1) < frame_time && !self.whole) {
                let pause = if fresh { frame_time.saturating_sub(since).clamp(Duration::from_millis(1), Duration::from_millis(8)) } else { frame_time.saturating_sub(began.elapsed()) };
                if !c.waits() || fresh { std::thread::sleep(pause) }
                continue;
            }
            // ---------- make the picture ----------
            let view = c.view();
            let size = fit(view.width, view.height, self.preset.max_height);
            let new = fresh;
            let making = Instant::now();
            // A still screen is packed again from the picture that came back last.
            let mut yuv = self.spare.pop().unwrap_or_default();
            if fresh || yuv.size != size || self.busy > 0 {
                let r = if size == (view.width & !1, view.height & !1) { yuv.fill(view.data, view.stride, size) } else {
                    shrink(view.data, view.stride, (view.width, view.height), size, &mut self.screen).and_then(|()| yuv.fill(&self.screen, size.0 as usize * 4, size))
                };
                if let Err(e) = r { log!("Picture: {e}"); cap = None; continue }
                Pace::learn(&mut self.pace.making, making.duration_since(began).min(Duration::from_millis(10)) + making.elapsed());
            }
            // On a slow connection the last, heaviest steps are left out, so the next change isn't kept waiting.
            let finest = if target < 4_000_000 { 28 } else { REFINE[REFINE.len() - 1] };
            if self.whole { refined = 0 }
            let qp = (!self.whole && !new && (refine || refined > 0)).then(|| REFINE[refined.min(REFINE.len() - 1)].max(finest));
            let ticks = began.duration_since(self.start).as_micros() as u64 * 9 / 100;
            let job = Job { yuv, preset: self.preset, rate: target, qp, whole: self.whole, began, ticks, new };
            if self.jobs.send(job).is_err() { return }
            if self.busy == 0 { self.pace.free = Some(Instant::now() + Duration::from_secs_f64(self.pace.packing)) }
            self.busy += 1;
            self.whole = false;
            fresh = false;
            if refine && qp.is_some() { refined += 1 }
            last_sent = began;
        }
    }
}

fn shrink(src: &[u8], stride: usize, from: (u32, u32), to: (u32, u32), out: &mut Vec<u8>) -> Result<(), String> {
    use fast_image_resize::{FilterType, PixelType, ResizeAlg, ResizeOptions, Resizer, images::{Image, ImageRef}};
    out.resize(to.0 as usize * to.1 as usize * 4, 0);
    let row = from.0 as usize * 4;
    let tight;
    let src = if stride == row { &src[..row * from.1 as usize] } else { tight = src.chunks(stride).take(from.1 as usize).flat_map(|r| &r[..row]).copied().collect::<Vec<u8>>(); &tight };
    let a = ImageRef::new(from.0, from.1, src, PixelType::U8x4).map_err(|e| e.to_string())?;
    let mut b = Image::from_slice_u8(to.0, to.1, out, PixelType::U8x4).map_err(|e| e.to_string())?;
    Resizer::new().resize(&a, &mut b, &ResizeOptions::new().resize_alg(ResizeAlg::Convolution(FilterType::Bilinear)).use_alpha(false)).map_err(|e| e.to_string())
}

/// A picture as brightness and colour, which is what video is made of.
#[derive(Default)]
pub struct Yuv { pub size: (u32, u32), pub y: Vec<u8>, pub u: Vec<u8>, pub v: Vec<u8> }
impl Yuv {
    pub fn fill(&mut self, bgra: &[u8], stride: usize, size: (u32, u32)) -> Result<(), String> {
        let (w, h) = (size.0 as usize, size.1 as usize);
        if self.size != size {
            self.size = size;
            self.y = vec![0; w * h];
            self.u = vec![128; w / 2 * (h / 2)];
            self.v = vec![128; w / 2 * (h / 2)];
        }
        let mut img = yuv::YuvPlanarImageMut {
            y_plane: yuv::BufferStoreMut::Borrowed(&mut self.y), y_stride: size.0,
            u_plane: yuv::BufferStoreMut::Borrowed(&mut self.u), u_stride: size.0 / 2,
            v_plane: yuv::BufferStoreMut::Borrowed(&mut self.v), v_stride: size.0 / 2,
            width: size.0, height: size.1,
        };
        yuv::bgra_to_yuv420(&mut img, bgra, stride as u32, yuv::YuvRange::Limited, yuv::YuvStandardMatrix::Bt709, yuv::YuvConversionMode::Balanced).map_err(|e| e.to_string())
    }
}

/// Cisco's OpenH264, set up for a computer screen: every processor core helps with one picture, so
/// it is ready sooner, and blurriness has a limit.
pub struct Encoder { api: openh264::OpenH264API, raw: *mut *const ISVCEncoderVtbl, info: Box<SFrameBSInfo>, pub size: (u32, u32), rate: u32, param: Box<SEncParamExt>, fixed: Option<i32> }
unsafe impl Send for Encoder {}
impl Encoder {
    fn table(&self) -> &ISVCEncoderVtbl { unsafe { &**self.raw } }
    pub fn new(size: (u32, u32), fps: u32, rate: u32, film: bool) -> Result<Self, String> {
        let api = openh264::OpenH264API::from_source();
        let mut raw: *mut *const ISVCEncoderVtbl = std::ptr::null_mut();
        let ok = |what: &str, r: i32| if r == 0 { Ok(()) } else { Err(format!("the H.264 encoder didn't start ({what} {r})")) };
        unsafe {
            ok("create", api.WelsCreateSVCEncoder(&mut raw) as i32)?;
            let mut me = Encoder { api, raw, info: Box::default(), size, rate, param: Box::default(), fixed: None };
            let t = &**me.raw;
            let mut p = SEncParamExt::default();
            ok("defaults", t.GetDefaultParams.ok_or("no defaults")?(raw, &mut p))?;
            let threads = std::thread::available_parallelism().map_or(2, |n| (n.get() * 2).div_ceil(3)).clamp(1, 8);
            // Small pictures aren't worth cutting up.
            let slices = threads.min((size.1 as usize / 16 / 8).max(1)) as u32;
            p.iUsageType = if film { CAMERA_VIDEO_REAL_TIME } else { SCREEN_CONTENT_REAL_TIME };
            p.iPicWidth = size.0 as i32;
            p.iPicHeight = size.1 as i32;
            p.iTargetBitrate = rate as i32;
            p.iMaxBitrate = UNSPECIFIED_BIT_RATE as i32;
            p.iRCMode = RC_BITRATE_MODE;
            p.fMaxFrameRate = fps as f32;
            p.iTemporalLayerNum = 1;
            p.iSpatialLayerNum = 1;
            p.iComplexityMode = LOW_COMPLEXITY;
            p.uiIntraPeriod = 0;
            p.iNumRefFrame = 1;
            p.eSpsPpsIdStrategy = CONSTANT_ID;
            p.iEntropyCodingModeFlag = 0;
            p.bEnableFrameSkip = false;
            p.iMinQp = 16;
            p.iMaxQp = 38;
            p.iMultipleThreadIdc = slices as u16;
            p.bUseLoadBalancing = true;
            p.bEnableDenoise = false;
            p.bEnableBackgroundDetection = false;
            p.bEnableAdaptiveQuant = false;
            p.bEnableSceneChangeDetect = false;
            p.bEnableLongTermReference = false;
            let l = &mut p.sSpatialLayers[0];
            l.iVideoWidth = size.0 as i32;
            l.iVideoHeight = size.1 as i32;
            l.fFrameRate = fps as f32;
            l.iSpatialBitrate = rate as i32;
            l.iMaxSpatialBitrate = UNSPECIFIED_BIT_RATE as i32;
            l.uiProfileIdc = PRO_BASELINE;
            l.sSliceArgument.uiSliceMode = if slices > 1 { SM_FIXEDSLCNUM_SLICE } else { SM_SINGLE_SLICE };
            l.sSliceArgument.uiSliceNum = slices;
            l.bVideoSignalTypePresent = true;
            l.bColorDescriptionPresent = true;
            l.bFullRange = false;
            l.uiVideoFormat = 5;
            (l.uiColorPrimaries, l.uiTransferCharacteristics, l.uiColorMatrix) = (1, 1, 1);      // BT.709
            let mut quiet = WELS_LOG_QUIET;
            t.SetOption.ok_or("no options")?(raw, ENCODER_OPTION_TRACE_LEVEL, (&raw mut quiet).cast::<c_void>());
            ok("start", t.InitializeExt.ok_or("no start")?(raw, &p))?;
            *me.param = p;
            Ok(me)
        }
    }
    pub fn rate(&mut self, bps: u32) {
        // Small wobbles aren't worth it.
        if self.rate.abs_diff(bps) * 20 < self.rate { return }
        self.rate = bps;
        let mut b = SBitrateInfo { iLayer: SPATIAL_LAYER_ALL, iBitrate: bps as i32 };
        if let Some(set) = self.table().SetOption { unsafe { set(self.raw, ENCODER_OPTION_BITRATE, (&raw mut b).cast::<c_void>()); } }
    }
    /// Pack with exactly this fineness (smaller is finer), or leave it to the bits there are. Changing
    /// it doesn't start a new whole picture.
    pub fn fixed(&mut self, qp: Option<i32>) {
        if self.fixed == qp { return }
        self.fixed = qp;
        let Some(set) = self.table().SetOption else { return };
        let bps = self.rate as i32;
        let p = &mut *self.param;
        p.iRCMode = if qp.is_some() { RC_OFF_MODE } else { RC_BITRATE_MODE };
        p.iTargetBitrate = bps;
        p.sSpatialLayers[0].iSpatialBitrate = bps;
        if let Some(q) = qp { p.sSpatialLayers[0].iDLayerQp = q }
        let mut mode = p.iRCMode;
        unsafe {
            set(self.raw, ENCODER_OPTION_SVC_ENCODE_PARAM_EXT, (&raw mut *p).cast::<c_void>());
            set(self.raw, ENCODER_OPTION_RC_MODE, (&raw mut mode).cast::<c_void>());
        }
    }
    /// → Annex B video, empty when the encoder had nothing to say.
    pub fn encode(&mut self, p: &Yuv, ms: u64, whole: bool) -> Result<Vec<u8>, String> {
        let mut pic = SSourcePicture::default();
        pic.iColorFormat = videoFormatI420 as _;
        pic.iPicWidth = p.size.0 as i32;
        pic.iPicHeight = p.size.1 as i32;
        pic.iStride = [p.size.0 as i32, p.size.0 as i32 / 2, p.size.0 as i32 / 2, 0];
        pic.pData = [p.y.as_ptr().cast_mut(), p.u.as_ptr().cast_mut(), p.v.as_ptr().cast_mut(), std::ptr::null_mut()];
        pic.uiTimeStamp = ms as i64;
        unsafe {
            if whole && let Some(f) = self.table().ForceIntraFrame { f(self.raw, true); }
            let r = self.table().EncodeFrame.ok_or("no encoder")?(self.raw, &pic, &mut *self.info);
            if r != 0 { return Err(format!("code {r}")) }
            let mut out = Vec::with_capacity(self.info.iFrameSizeInBytes.max(0) as usize);
            for l in &self.info.sLayerInfo[..self.info.iLayerNum.max(0) as usize] {
                let n: i32 = std::slice::from_raw_parts(l.pNalLengthInByte, l.iNalCount as usize).iter().sum();
                out.extend_from_slice(std::slice::from_raw_parts(l.pBsBuf, n as usize));
            }
            Ok(out)
        }
    }
}
impl Drop for Encoder {
    fn drop(&mut self) {
        unsafe {
            if let Some(f) = self.table().Uninitialize { f(self.raw); }
            self.api.WelsDestroySVCEncoder(self.raw);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use openh264::formats::YUVSource;

    #[test]
    fn sizes_fit_and_are_even() {
        assert_eq!(fit(3440, 1440, 0), (3440, 1440));
        assert_eq!(fit(1367, 769, 0), (1366, 768));
        assert_eq!(fit(3440, 1440, 1080), (2580, 1080));
        assert_eq!(fit(5120, 1440, 0), (3840, 1080));
        assert_eq!(fit(1440, 3440, 0), (1440, 3440));
        assert_eq!(fit(1280, 720, 1080), (1280, 720));
    }

    // Colours survive the trip through the encoder and a decoder.
    #[test]
    fn a_picture_comes_out_as_it_went_in() {
        let (w, h) = (640u32, 368u32);
        let bgra: Vec<u8> = (0..h).flat_map(|y| (0..w).flat_map(move |x| if x < w / 2 { [220, 60, 20, 255] } else if y < h / 2 { [10, 230, 10, 255] } else { [255, 255, 255, 255] })).collect();
        let mut yuv = Yuv::default();
        yuv.fill(&bgra, w as usize * 4, (w, h)).unwrap();
        let mut e = Encoder::new((w, h), 60, 4_000_000, false).unwrap();
        let mut d = openh264::decoder::Decoder::new().unwrap();
        for i in 0..4 {
            let data = e.encode(&yuv, i * 16, i == 0).unwrap();
            assert!(i > 0 || data.len() > 100);
            if let Ok(Some(p)) = d.decode(&data) {
                assert_eq!(p.dimensions(), (w as usize, h as usize));
                let y = |x: usize, r: usize| p.y()[r * p.strides().0 + x] as i32;
                let want = |x: usize, r: usize| yuv.y[r * w as usize + x] as i32;
                for (x, r) in [(20, 20), (600, 20), (600, 300)] { assert!((y(x, r) - want(x, r)).abs() < 8) }
            } else { assert!(i > 0, "the first picture is whole") }
        }
    }

    // Once the screen is still, text gets sharper step by step, without a new whole picture.
    #[test]
    fn a_still_picture_gets_sharper() {
        let (w, h) = (640usize, 368usize);
        let bgra: Vec<u8> = (0..w * h).flat_map(|k| { let v = if (k % w / 2 * 7919 + k / w / 3 * 104_729) % 61 < 20 { 230 } else { 20 }; [v, v, v, 255] }).collect();
        for film in [false, true] {
            let mut yuv = Yuv::default();
            yuv.fill(&bgra, w * 4, (w as u32, h as u32)).unwrap();
            let mut e = Encoder::new((w as u32, h as u32), 60, 1_000_000, film).unwrap();
            let mut d = openh264::decoder::Decoder::new().unwrap();
            let mut off = |data: &[u8]| {
                let p = d.decode(data).unwrap().expect("a picture");
                let s = p.strides().0;
                (0..h).map(|r| yuv.y[r * w..(r + 1) * w].iter().zip(&p.y()[r * s..]).map(|(a, b)| u64::from(a.abs_diff(*b)).pow(2)).sum::<u64>()).sum::<u64>() as f64 / (w * h) as f64
            };
            let first = off(&e.encode(&yuv, 0, true).unwrap());
            let mut now = first;
            for (i, qp) in REFINE.into_iter().enumerate() {
                e.fixed(Some(qp));
                let data = e.encode(&yuv, 16 + i as u64 * 16, false).unwrap();
                assert_ne!(data[4] & 31, 7, "not a whole picture");
                now = off(&data);
            }
            assert!(now < first / 3.0 && now < 12.0, "film {film}: {first} then {now}");
            e.fixed(None);
            assert!(!e.encode(&yuv, 200, false).unwrap().is_empty());
        }
    }

    // One picture is being packed while the next is made, and it is made just in time.
    #[test]
    fn the_next_picture_is_ready_just_in_time() {
        let now = Instant::now();
        let mut p = Pace::default();
        assert_eq!(p.wait(now), Duration::ZERO, "nothing is known yet");
        for _ in 0..40 { Pace::learn(&mut p.making, Duration::from_millis(5)); Pace::learn(&mut p.packing, Duration::from_millis(30)) }
        p.free = Some(now + Duration::from_millis(30));
        assert!((22..=24).contains(&p.wait(now).as_millis()), "{:?}", p.wait(now));
        assert_eq!(p.wait(now + Duration::from_millis(28)), Duration::ZERO);
    }

    // How long one ultrawide picture takes.
    // Run with: cargo test --release encoder_speed -- --ignored --nocapture
    #[test]
    #[ignore]
    fn encoder_speed() {
        let (w, h) = (3440usize, 1440usize);
        // Letters: made-up 7x12 shapes on a 9x20 grid, with softened edges.
        let letter = |x: usize, y: usize| -> u8 {
            let (cx, cy, gx, gy) = (x / 9, y / 20, x % 9, y % 20);
            let n = (cx * 7919 + cy * 104_729) % 61;
            if gx > 6 || !(4..16).contains(&gy) || n < 9 { return 20 }
            let bit = |a: usize, b: usize| (n * 2_654_435_761 >> ((a / 2 + b / 3 * 4) % 24)) & 1 == 1;
            if bit(gx, gy) { if gx % 2 == 0 { 220 } else { 150 } } else { 20 }
        };
        for (name, film) in [("text", false), ("film", true)] {
            for step in [3, 100] {
                let mut bgra = vec![0u8; w * h * 4];
                let mut yuv = Yuv::default();
                let mut e = Encoder::new((w as u32, h as u32), 60, 18_000_000, film).unwrap();
                let (mut conv, mut enc, mut bytes) = (vec![], vec![], 0);
                for i in 0..40usize {
                    for (k, px) in bgra.chunks_exact_mut(4).enumerate() {
                        let (x, y) = (k % w, k / w);
                        px[..3].fill(if (200..2600).contains(&x) && (100..1300).contains(&y) { letter(x, y + i * step) } else { (x / 40) as u8 });
                    }
                    let t = Instant::now();
                    yuv.fill(&bgra, w * 4, (w as u32, h as u32)).unwrap();
                    conv.push(t.elapsed().as_secs_f64() * 1e3);
                    let t = Instant::now();
                    bytes += e.encode(&yuv, i as u64 * 16, i == 0).unwrap().len();
                    enc.push(t.elapsed().as_secs_f64() * 1e3);
                }
                conv.sort_by(f64::total_cmp);
                enc.sort_by(f64::total_cmp);
                println!("{name}, {step} lines a picture: colours {:.1} ms, packing {:.1} ms (90%: {:.1}), {} kB", conv[20], enc[20], enc[36], bytes / 1000);
            }
        }
    }
}
