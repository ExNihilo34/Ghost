//! From the screen to the pieces of video that go to the device.
//!
//! One thread looks at the screen, makes the picture as small as the connection needs, and packs it
//! as H.264. A screen that doesn't change costs next to nothing: nothing is packed, apart from a few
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
use std::sync::mpsc::{Receiver, TryRecvError};
use std::time::{Duration, Instant};
use tokio::sync::mpsc::Sender;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Preset { pub name: &'static str, pub max_kbps: u32, pub fps: u32, pub max_height: u32 }
const PRESETS: [Preset; 4] = [
    Preset { name: "auto", max_kbps: 20_000, fps: 60, max_height: 0 },
    Preset { name: "sharp", max_kbps: 30_000, fps: 30, max_height: 0 },
    Preset { name: "smooth", max_kbps: 20_000, fps: 60, max_height: 1080 },
    Preset { name: "saver", max_kbps: 2500, fps: 30, max_height: 720 },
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
const REFINE_TIMES: u32 = 7;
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

pub fn start(hub: Arc<Hub>, preset: Preset, orders: Receiver<Order>, to: Sender<Encoded>) {
    std::thread::Builder::new().name("picture".into()).spawn(move || {
        crate::platform::hurry_thread();
        Studio { hub, preset, to, rate: 6_000_000, debt: 0.0, paid: Instant::now(), start: Instant::now(), whole: true, screen: Vec::new() }.run(&orders);
    }).expect("a thread");
}

struct Studio {
    hub: Arc<Hub>,
    preset: Preset,
    to: Sender<Encoded>,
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

    fn run(mut self, orders: &Receiver<Order>) {
        let mut going = false;
        let mut cap: Option<Box<dyn Capture>> = None;
        let mut enc: Option<Encoder> = None;
        let mut yuv = Yuv::default();
        let (mut fresh, mut still_since, mut refined, mut last_sent, mut fails) = (false, Instant::now(), 0, Instant::now(), 0u32);
        loop {
            loop {
                let next = if going { orders.try_recv() } else { orders.recv().map_err(|_| TryRecvError::Disconnected) };
                match next {
                    Ok(Order::Go) => { going = true; self.whole = true; self.paid = Instant::now() }
                    Ok(Order::Whole) => self.whole = true,
                    Ok(Order::Rate(r)) => self.rate = r,
                    Ok(Order::Preset(p)) => { self.preset = p; enc = None; fresh = true }
                    Ok(Order::Screen) => cap = None,
                    Ok(Order::Stop) | Err(TryRecvError::Disconnected) => return,
                    Err(TryRecvError::Empty) => break,
                }
            }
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
            self.pay();
            let since = last_sent.elapsed();
            let room = self.debt < self.target() as f64 * 0.12 && self.to.capacity() > 1;
            let refine = !fresh && refined < REFINE_TIMES && still_since.elapsed() > REFINE_EVERY && since > REFINE_EVERY;
            let due = self.whole || fresh || refine || since > STILL_EVERY;
            if !due || !room || (since + Duration::from_millis(1) < frame_time && !self.whole) {
                let pause = if fresh { frame_time.saturating_sub(since).clamp(Duration::from_millis(1), Duration::from_millis(8)) } else { frame_time.saturating_sub(began.elapsed()) };
                if !c.waits() || fresh { std::thread::sleep(pause) }
                continue;
            }
            // ---------- pack ----------
            let view = c.view();
            let size = fit(view.width, view.height, self.preset.max_height);
            let new = fresh;
            if fresh || yuv.size != size {
                let r = if size == (view.width & !1, view.height & !1) { yuv.fill(view.data, view.stride, size) } else {
                    shrink(view.data, view.stride, (view.width, view.height), size, &mut self.screen).and_then(|()| yuv.fill(&self.screen, size.0 as usize * 4, size))
                };
                if let Err(e) = r { log!("Picture: {e}"); cap = None; continue }
            }
            if enc.as_ref().is_none_or(|e| e.size != size) {
                enc = match Encoder::new(size, self.preset.fps, self.target()) { Ok(e) => Some(e), Err(e) => { if self.to.blocking_send(Encoded::Failed(e)).is_err() { return } return } };
                self.whole = true;
            }
            let e = enc.as_mut().expect("just made");
            e.rate(self.target());
            let ticks = began.duration_since(self.start).as_micros() as u64 * 9 / 100;
            let data = match e.encode(&yuv, ticks / 90, self.whole) { Ok(d) => d, Err(why) => { log!("Encoder: {why}"); enc = None; continue } };
            self.whole = false;
            fresh = false;
            if !new { refined += 1 }
            if data.is_empty() { continue }
            last_sent = began;
            self.debt += data.len() as f64 * 8.0;
            let p = Picture { at: began, ticks, data, width: size.0, height: size.1, took: began.elapsed().as_secs_f32() * 1000.0, new };
            if self.to.blocking_send(Encoded::Picture(p)).is_err() { return }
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
pub struct Encoder { api: openh264::OpenH264API, raw: *mut *const ISVCEncoderVtbl, info: Box<SFrameBSInfo>, pub size: (u32, u32), rate: u32 }
unsafe impl Send for Encoder {}
impl Encoder {
    fn table(&self) -> &ISVCEncoderVtbl { unsafe { &**self.raw } }
    pub fn new(size: (u32, u32), fps: u32, rate: u32) -> Result<Self, String> {
        let api = openh264::OpenH264API::from_source();
        let mut raw: *mut *const ISVCEncoderVtbl = std::ptr::null_mut();
        let ok = |what: &str, r: i32| if r == 0 { Ok(()) } else { Err(format!("the H.264 encoder didn't start ({what} {r})")) };
        unsafe {
            ok("create", api.WelsCreateSVCEncoder(&mut raw) as i32)?;
            let me = Encoder { api, raw, info: Box::default(), size, rate };
            let t = me.table();
            let mut p = SEncParamExt::default();
            ok("defaults", t.GetDefaultParams.ok_or("no defaults")?(raw, &mut p))?;
            let threads = std::thread::available_parallelism().map_or(2, |n| n.get()).div_ceil(2).clamp(1, 8);
            // Small pictures aren't worth cutting up.
            let slices = threads.min((size.1 as usize / 16 / 8).max(1)) as u32;
            p.iUsageType = SCREEN_CONTENT_REAL_TIME;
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
        let mut e = Encoder::new((w, h), 60, 4_000_000).unwrap();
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

    // How long one ultrawide picture takes. Run with: cargo test --release encoder_speed -- --ignored --nocapture
    #[test]
    #[ignore]
    fn encoder_speed() {
        for (w, h) in [(1920u32, 1080u32), (3440, 1440)] {
            let mut bgra = vec![0u8; (w * h * 4) as usize];
            let mut yuv = Yuv::default();
            let mut e = Encoder::new((w, h), 60, 18_000_000).unwrap();
            let (mut conv, mut enc) = (vec![], vec![]);
            for i in 0..60u32 {
                // Text-like stripes that scroll.
                for (k, px) in bgra.chunks_exact_mut(4).enumerate() { let (x, y) = (k as u32 % w, k as u32 / w + i * 3); let on = (x / 3 + y / 9 * 7) % 5 < 2 && y % 18 < 12; px[..3].copy_from_slice(if on { &[200, 220, 200] } else { &[20, 24, 20] }) }
                let t = Instant::now();
                yuv.fill(&bgra, w as usize * 4, (w, h)).unwrap();
                conv.push(t.elapsed().as_secs_f64() * 1e3);
                let t = Instant::now();
                e.encode(&yuv, u64::from(i) * 16, false).unwrap();
                enc.push(t.elapsed().as_secs_f64() * 1e3);
            }
            conv.sort_by(f64::total_cmp);
            enc.sort_by(f64::total_cmp);
            println!("{w}x{h}: colours {:.1} ms, encode median {:.1} ms, 90% {:.1} ms", conv[30], enc[30], enc[54]);
        }
    }
}
