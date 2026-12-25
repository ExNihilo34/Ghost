//! Macs: the screen and its sound through ScreenCaptureKit, mouse and keyboard through CoreGraphics.
use super::{Capture, Got, Local, Screen, View, tray_picture};
use crate::host::displaymode::Mode;
use crate::host::input::{Button, Hands};
use crate::host::keymap::{Key, Role, role};
use crate::host::net::Card;
use crate::host::session::Sound;
use crate::host::{Hub, Look, Pick, Power, Tray};
use crate::log;
use crate::util::Locked;
use block2::RcBlock;
use dispatch2::{DispatchQueue, DispatchRetained};
use objc2::rc::Retained;
use objc2::runtime::{AnyObject, Bool, NSObject, NSObjectProtocol, ProtocolObject};
use objc2::{AnyThread, DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send, sel};
use objc2_app_kit::*;
use objc2_core_foundation::{CFRetained, CFString, CGPoint, CGRect};
use objc2_core_graphics::*;
use objc2_core_media::{CMSampleBuffer, CMTime};
use objc2_core_video::*;
use objc2_foundation::*;
use objc2_screen_capture_kit::*;
use objc2_user_notifications::*;
use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::ffi::{CStr, c_void};
use std::os::unix::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::ptr::{NonNull, null_mut};
use std::sync::atomic::{AtomicU64, Ordering::SeqCst};
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender, channel};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

pub const NAME: &str = "darwin";
pub const HAS_SOUND: bool = true;
const APP_ID: &str = "com.ghost.desktop";
const ANSWER: Duration = Duration::from_secs(5);      // macOS never answers some questions while a permission is missing

pub fn prepare() {}
/// macOS takes back free memory by itself.
pub fn tidy() {}
pub fn let_others_focus() {}
/// For the thread that streams: goes first.
pub fn hurry_thread() { unsafe { libc::pthread_set_qos_class_self_np(libc::qos_class_t::QOS_CLASS_USER_INTERACTIVE, 0); } }
pub fn quiet_udp(_: &socket2::Socket) {}
fn e(e: impl std::fmt::Display) -> String { e.to_string() }
fn home() -> PathBuf { std::env::home_dir().unwrap_or_else(|| "/tmp".into()) }
pub fn app_data() -> PathBuf { home().join("Library/Application Support") }
pub fn downloads() -> PathBuf { home().join("Downloads") }

fn sysctl<T: Copy>(name: &CStr) -> Option<T> {
    let mut v = std::mem::MaybeUninit::<T>::uninit();
    let mut n = size_of::<T>();
    unsafe { (libc::sysctlbyname(name.as_ptr(), v.as_mut_ptr().cast(), &mut n, null_mut(), 0) == 0 && n == size_of::<T>()).then(|| v.assume_init()) }
}
fn c_text(b: &[u8]) -> String { String::from_utf8_lossy(&b[..b.iter().position(|c| *c == 0).unwrap_or(b.len())]).into_owned() }
pub fn os_version() -> String {
    let mut b = [0u8; 64];
    let mut n = b.len();
    unsafe { libc::sysctlbyname(c"kern.osproductversion".as_ptr(), b.as_mut_ptr().cast(), &mut n, null_mut(), 0) };
    c_text(&b)
}
pub fn hostname() -> String {
    let mut b = [0u8; 256];
    unsafe { libc::gethostname(b.as_mut_ptr().cast(), b.len() - 1) };
    c_text(&b).split('.').next().unwrap_or("").to_string()
}
pub fn self_path() -> std::io::Result<PathBuf> { std::env::current_exe() }
/// A real app in a real place: not a plain program, not opened from inside its disk image.
fn is_app(p: &str) -> bool { p.contains(".app/Contents/MacOS/") && !p.starts_with("/Volumes/") && !p.contains("/AppTranslocation/") }
pub fn is_installed() -> bool { std::env::current_exe().is_ok_and(|p| is_app(&p.to_string_lossy())) }

#[link(name = "ServiceManagement", kind = "framework")]
unsafe extern "C" {}
fn agent(program: &str) -> String {
    let p = program.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;");
    format!("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">\n<plist version=\"1.0\"><dict>\n<key>Label</key><string>{APP_ID}</string>\n<key>ProgramArguments</key><array><string>{p}</string><string>--hidden</string></array>\n<key>AssociatedBundleIdentifiers</key><string>{APP_ID}</string>\n<key>RunAtLoad</key><true/>\n<key>ProcessType</key><string>Interactive</string>\n</dict></plist>\n")
}
/// Starts Ghost without its window at every sign-in. macOS reads the file when the person signs in.
pub fn set_login_item(on: bool) -> Result<(), String> {
    if !is_installed() || crate::util::testing() { return Ok(()) }
    // Ghost 2 asked macOS to open the app itself, which would now open the window too.
    if let Some(c) = objc2::runtime::AnyClass::get(c"SMAppService") {
        unsafe {
            let main: Option<Retained<AnyObject>> = msg_send![c, mainAppService];
            if let Some(m) = main { let _: Bool = msg_send![&*m, unregisterAndReturnError: null_mut::<*mut NSError>()]; }
        }
    }
    let file = home().join("Library/LaunchAgents").join(format!("{APP_ID}.plist"));
    if !on { return match std::fs::remove_file(&file) { Err(x) if x.kind() != std::io::ErrorKind::NotFound => Err(e(x)), _ => Ok(()) } }
    let want = agent(&self_path().map_err(e)?.to_string_lossy());
    if std::fs::read_to_string(&file).is_ok_and(|have| have == want) { return Ok(()) }
    crate::util::write_atomic(&file, want.as_bytes()).map_err(e)
}

pub fn cards() -> Vec<Card> {
    let (mut out, mut macs, mut first) = (vec![], HashMap::new(), null_mut());
    unsafe {
        if libc::getifaddrs(&mut first) != 0 { return out }
        let all = || std::iter::successors(first.as_ref(), |a| a.ifa_next.as_ref()).filter(|a| !a.ifa_addr.is_null());
        for a in all().filter(|a| i32::from((*a.ifa_addr).sa_family) == libc::AF_LINK) {
            let l = a.ifa_addr.cast::<libc::sockaddr_dl>();
            if (*l).sdl_alen != 6 { continue }
            let mac = (&raw const (*l).sdl_data).cast::<u8>().add((*l).sdl_nlen as usize).cast::<[u8; 6]>().read_unaligned();
            macs.insert(CStr::from_ptr(a.ifa_name).to_owned(), mac);
        }
        for a in all().filter(|a| i32::from((*a.ifa_addr).sa_family) == libc::AF_INET && a.ifa_flags & libc::IFF_UP as u32 != 0) {
            let v4 = |s: *mut libc::sockaddr| s.cast::<libc::sockaddr_in>().as_ref().map(|s| u32::from_be(s.sin_addr.s_addr).into());
            let (Some(ip), Some(mask)) = (v4(a.ifa_addr), v4(a.ifa_netmask)) else { continue };
            let name = CStr::from_ptr(a.ifa_name);
            out.push(Card { name: name.to_string_lossy().into(), ip, mask, mac: macs.get(name).copied() });
        }
        libc::freeifaddrs(first);
    }
    out
}

// ---------- how this computer is doing ----------
unsafe extern "C" {
    fn mach_host_self() -> u32;
    fn host_statistics64(host: u32, flavor: i32, out: *mut i32, count: *mut u32) -> i32;
}
fn host_numbers<T>(flavor: i32) -> Option<T> {
    use std::sync::OnceLock;
    static HOST: OnceLock<u32> = OnceLock::new();
    let mut v = std::mem::MaybeUninit::<T>::zeroed();
    let mut n = (size_of::<T>() / 4) as u32;
    unsafe { (host_statistics64(*HOST.get_or_init(|| mach_host_self()), flavor, v.as_mut_ptr().cast(), &mut n) == 0).then(|| v.assume_init()) }
}
pub fn cpu_times() -> Option<(u64, u64)> {
    let t: [u32; 4] = host_numbers(3)?;      // in use, by the system, idle, in use by low priority
    Some((t[2].into(), t.iter().map(|n| u64::from(*n)).sum()))
}
pub fn memory() -> (u64, u64) {
    let total = sysctl::<u64>(c"hw.memsize").unwrap_or(0);
    let page = unsafe { libc::sysconf(libc::_SC_PAGESIZE) } as u64;
    // As Activity Monitor counts it: what programs hold, what can't be moved, and what is compressed.
    let used = host_numbers::<libc::vm_statistics64>(4).map_or(0, |v| (u64::from(v.internal_page_count).saturating_sub(v.purgeable_count.into()) + u64::from(v.wire_count) + u64::from(v.compressor_page_count)) * page);
    (used.min(total), total)
}
pub fn disk_space() -> Option<(u64, u64)> {
    let path = std::ffi::CString::new(home().as_os_str().as_bytes()).ok()?;
    let mut s = std::mem::MaybeUninit::<libc::statfs>::uninit();
    if unsafe { libc::statfs(path.as_ptr(), s.as_mut_ptr()) } != 0 { return None }
    let s = unsafe { s.assume_init() };
    Some((s.f_bavail * u64::from(s.f_bsize), s.f_blocks * u64::from(s.f_bsize)))
}
pub fn uptime() -> u64 { sysctl::<libc::timeval>(c"kern.boottime").map_or(0, |t| (crate::util::now_ms() / 1000).saturating_sub(t.tv_sec as u64)) }
pub fn local(ms: u64) -> Local {
    let t = (ms / 1000) as libc::time_t;
    let mut o = std::mem::MaybeUninit::<libc::tm>::zeroed();
    let o = unsafe { libc::localtime_r(&t, o.as_mut_ptr()); o.assume_init() };
    Local { year: o.tm_year + 1900, month: o.tm_mon as u32 + 1, day: o.tm_mday as u32, hour: o.tm_hour as u32, minute: o.tm_min as u32 }
}

// ---------- what macOS allows ----------
#[link(name = "ApplicationServices", kind = "framework")]
unsafe extern "C" { fn AXIsProcessTrusted() -> u8; }
/// Where the permission to control the Mac is. macOS has renamed that page twice.
fn control_page(os: &str) -> (&'static str, &'static str) {
    let mut n = os.split('.').map(|p| p.parse::<u32>().unwrap_or(0));
    match (n.next().unwrap_or(0), n.next().unwrap_or(0)) {
        (27, 3..) | (28.., _) => ("System & App Protection Override", "click +, pick Ghost and choose Override System Protections"),
        (27, _) => ("Device Control and Data Access", "switch Ghost on"),
        _ => ("Accessibility", "switch Ghost on"),
    }
}
/// Why Ghost can't work here yet, in words that say what to do.
pub fn trouble() -> Option<String> {
    let (control, screen) = (unsafe { AXIsProcessTrusted() } != 0, CGPreflightScreenCaptureAccess());
    let (page, how) = control_page(&os_version());
    let again = "If Ghost is already there, remove it with − and add it again. Then quit and reopen Ghost.";
    match (control, screen) {
        (true, true) => None,
        (false, true) => Some(format!("macOS doesn’t let Ghost use the mouse and keyboard yet. In System Settings › Privacy & Security › {page}, {how}. {again}")),
        (true, false) => Some(format!("macOS doesn’t let Ghost see the screen yet. In System Settings › Privacy & Security › Screen & System Audio Recording, switch Ghost on. {again}")),
        (false, false) => Some(format!("Ghost needs two permissions in System Settings › Privacy & Security. Under Screen & System Audio Recording, switch Ghost on. Under {page}, {how}. {again}")),
    }
}

// ---------- screens ----------
static NAMES: Mutex<Vec<(u32, String)>> = Mutex::new(vec![]);
/// Each screen in the pixels Ghost counts in, and the same screen in macOS's own points.
static LAYOUT: Mutex<Vec<(Screen, CGRect)>> = Mutex::new(vec![]);
/// Goes up whenever a screen comes, goes or changes its size.
static CHANGES: AtomicU64 = AtomicU64::new(0);
const MOST: (f64, f64) = (3840.0, 2160.0);       // a larger screen is made smaller by the graphics chip

fn learn_names(mtm: MainThreadMarker) {
    let names = NSScreen::screens(mtm).iter().filter_map(|s| {
        let id: Retained<NSNumber> = s.deviceDescription().objectForKey(ns_string!("NSScreenNumber"))?.downcast().ok()?;
        Some((id.unsignedIntValue(), s.localizedName().to_string()))
    }).collect();
    *NAMES.get() = names;
}
/// Puts screens given in points (with how many pixels a point has) next to each other in pixels, without overlap.
fn lay_out(list: Vec<(u32, CGRect, f64)>, main: u32, names: &[(u32, String)]) -> Vec<(Screen, CGRect)> {
    let most = list.iter().map(|s| s.2).fold(1.0, f64::max);
    list.into_iter().map(|(id, r, scale)| {
        let (w, h) = (r.size.width * scale, r.size.height * scale);
        let (mw, mh) = if w >= h { MOST } else { (MOST.1, MOST.0) };
        let less = (mw / w).min(mh / h).min(1.0);
        let label = names.iter().find(|n| n.0 == id).map(|n| n.1.clone()).unwrap_or_default();
        (Screen { id: id.to_string(), label, primary: id == main, x: (r.origin.x * most).round() as i32, y: (r.origin.y * most).round() as i32, width: (w * less).round() as u32, height: (h * less).round() as u32 }, r)
    }).collect()
}
fn to_points(all: &[(Screen, CGRect)], x: i32, y: i32) -> CGPoint {
    let on = |s: &Screen| x >= s.x && y >= s.y && x < s.x + s.width as i32 && y < s.y + s.height as i32;
    let Some((s, r)) = all.iter().find(|(s, _)| on(s)) else { return CGPoint { x: x.into(), y: y.into() } };
    CGPoint { x: r.origin.x + f64::from(x - s.x) * r.size.width / f64::from(s.width), y: r.origin.y + f64::from(y - s.y) * r.size.height / f64::from(s.height) }
}
pub fn screens() -> Vec<Screen> {
    if let Some(m) = MainThreadMarker::new() { learn_names(m) }
    let (mut ids, mut n) = ([0u32; 16], 0);
    if unsafe { CGGetActiveDisplayList(16, ids.as_mut_ptr(), &mut n) } != CGError::Success { log!("macOS didn't list its screens"); return vec![] }
    let list = ids[..n as usize].iter().map(|id| {
        let mode = CGDisplayCopyDisplayMode(*id);
        let (points, pixels) = (CGDisplayMode::width(mode.as_deref()), CGDisplayMode::pixel_width(mode.as_deref()));
        (*id, CGDisplayBounds(*id), if points > 0 && pixels > 0 { pixels as f64 / points as f64 } else { 1.0 })
    }).filter(|(_, r, _)| r.size.width >= 1.0 && r.size.height >= 1.0).collect();
    let all = lay_out(list, CGMainDisplayID(), &NAMES.get());
    let out = all.iter().map(|(s, _)| s.clone()).collect();
    *LAYOUT.get() = all;
    out
}
pub fn modes(_: &Screen) -> Option<Vec<Mode>> { None }
pub fn set_mode(_: &str, _: Mode) -> Result<(), String> { Err("Only on Windows.".into()) }
pub fn reset_mode(_: &str) -> Result<(), String> { Ok(()) }

/// Something of macOS's that may go to another thread: it counts its owners safely.
struct Moved<T>(T);
unsafe impl<T> Send for Moved<T> {}

type Pixels = Moved<CFRetained<CVPixelBuffer>>;
#[derive(Default)]
struct Seen { next: Option<Pixels>, over: Option<String> }
/// What a stream hands over: pictures wait here, sound goes to its encoder.
struct Wires { seen: Arc<(Mutex<Seen>, Condvar)>, sound: Option<Mutex<Pack>> }
impl Wires {
    fn end(&self, why: String) { self.seen.0.get().over.get_or_insert(why); self.seen.1.notify_all(); }
}
define_class!(
    #[unsafe(super(NSObject))]
    #[name = "GhostStream"]
    #[ivars = Wires]
    struct Watcher;
    unsafe impl NSObjectProtocol for Watcher {}
    unsafe impl SCStreamOutput for Watcher {
        #[unsafe(method(stream:didOutputSampleBuffer:ofType:))]
        fn output(&self, _: &SCStream, b: &CMSampleBuffer, kind: SCStreamOutputType) {
            let me = self.ivars();
            if kind == SCStreamOutputType::Audio {
                if let Some(p) = &me.sound && let Some(s) = samples(b) && let Err(e) = p.get().add(&s) { me.end(e) }
            } else if kind == SCStreamOutputType::Screen && me.sound.is_none() && whole(b) && let Some(p) = unsafe { b.image_buffer() } {
                me.seen.0.get().next = Some(Moved(p));
                me.seen.1.notify_all();
            }
        }
    }
    unsafe impl SCStreamDelegate for Watcher {
        #[unsafe(method(stream:didStopWithError:))]
        fn stopped(&self, _: &SCStream, e: &NSError) { self.ivars().end(e.localizedDescription().to_string()) }
    }
);
/// macOS also sends notes that nothing changed; only a finished picture counts.
fn whole(b: &CMSampleBuffer) -> bool {
    let Some(list) = (unsafe { b.sample_attachments_array(false) }) else { return false };
    let list: &NSArray<NSDictionary<NSString, AnyObject>> = unsafe { &*CFRetained::as_ptr(&list).as_ptr().cast() };
    let status = list.firstObject().and_then(|d| d.objectForKey(unsafe { SCStreamFrameInfoStatus })).and_then(|n| n.downcast::<NSNumber>().ok());
    status.is_some_and(|n| n.integerValue() == SCFrameStatus::Complete.0)
}

struct Stream { stream: Retained<SCStream>, seen: Arc<(Mutex<Seen>, Condvar)>, _watcher: Retained<Watcher>, _queue: DispatchRetained<DispatchQueue> }
impl Drop for Stream { fn drop(&mut self) { unsafe { self.stream.stopCaptureWithCompletionHandler(None) } } }

fn content() -> Result<Moved<Retained<SCShareableContent>>, String> {
    if !CGPreflightScreenCaptureAccess() { return Err("macOS hasn't allowed Ghost to record the screen".into()) }
    let (tx, rx) = channel();
    let done = RcBlock::new(move |c: *mut SCShareableContent, err: *mut NSError| {
        let _ = tx.send(unsafe { Retained::retain(c) }.map(Moved).ok_or_else(|| unsafe { err.as_ref() }.map_or("no answer".into(), |e| e.localizedDescription().to_string())));
    });
    unsafe { SCShareableContent::getShareableContentExcludingDesktopWindows_onScreenWindowsOnly_completionHandler(false, true, &done) };
    rx.recv_timeout(ANSWER).map_err(|_| "macOS didn't say which screens there are")?
}
/// Starts showing one screen (`sound`: only listening).
fn stream(id: Option<u32>, size: (u32, u32), sound: Option<Pack>) -> Result<Stream, String> {
    let content = content()?.0;
    let main = CGMainDisplayID();
    let displays = unsafe { content.displays() };
    let display = displays.iter().find(|d| unsafe { d.displayID() } == id.unwrap_or(main)).or_else(|| if id.is_none() { displays.firstObject() } else { None }).ok_or("this screen isn't there anymore")?;
    unsafe {
        let filter = SCContentFilter::initWithDisplay_excludingWindows(SCContentFilter::alloc(), &display, &NSArray::new());
        let c = SCStreamConfiguration::new();
        c.setWidth(size.0 as usize);
        c.setHeight(size.1 as usize);
        c.setScalesToFit(true);
        c.setPixelFormat(kCVPixelFormatType_32BGRA);
        c.setColorSpaceName(kCGColorSpaceSRGB);
        c.setShowsCursor(sound.is_none());
        c.setMinimumFrameInterval(if sound.is_none() { CMTime::new(1, 60) } else { CMTime::new(1, 1) });
        c.setQueueDepth(5);
        if sound.is_some() {
            c.setCapturesAudio(true);
            c.setSampleRate(48_000);
            c.setChannelCount(2);
            c.setExcludesCurrentProcessAudio(true);
        }
        let kinds: &[SCStreamOutputType] = if sound.is_some() { &[SCStreamOutputType::Screen, SCStreamOutputType::Audio] } else { &[SCStreamOutputType::Screen] };
        let seen: Arc<(Mutex<Seen>, Condvar)> = Arc::default();
        let watcher = Watcher::alloc().set_ivars(Wires { seen: seen.clone(), sound: sound.map(Mutex::new) });
        let watcher: Retained<Watcher> = msg_send![super(watcher), init];
        let stream = SCStream::initWithFilter_configuration_delegate(SCStream::alloc(), &filter, &c, Some(ProtocolObject::from_ref(&*watcher)));
        let queue = DispatchQueue::new("com.ghost.desktop.stream", None);
        for k in kinds { stream.addStreamOutput_type_sampleHandlerQueue_error(ProtocolObject::from_ref(&*watcher), *k, Some(&queue)).map_err(|e| e.localizedDescription().to_string())? }
        let me = Stream { stream, seen, _watcher: watcher, _queue: queue };
        let (tx, rx) = channel();
        let done = RcBlock::new(move |err: *mut NSError| { let _ = tx.send(err.as_ref().map(|e| e.localizedDescription().to_string())); });
        me.stream.startCaptureWithCompletionHandler(Some(&done));
        match rx.recv_timeout(ANSWER) { Ok(None) => Ok(me), Ok(Some(e)) => Err(e), Err(_) => Err("macOS didn't start showing the screen".into()) }
    }
}

/// The picture being read stays locked until the next one is there. No copy is made.
struct Mac { s: Stream, now: Pixels, changes: u64 }
fn locked(p: Pixels) -> Result<Pixels, String> {
    if unsafe { CVPixelBufferLockBaseAddress(&p.0, CVPixelBufferLockFlags::ReadOnly) } != 0 || CVPixelBufferGetBaseAddress(&p.0).is_null() { return Err("macOS didn't hand over the picture".into()) }
    Ok(p)
}
impl Mac { fn let_go(&self) { unsafe { CVPixelBufferUnlockBaseAddress(&self.now.0, CVPixelBufferLockFlags::ReadOnly) }; } }
fn next(s: &Stream, wait: Duration) -> Result<Option<Pixels>, String> {
    let end = Instant::now() + wait;
    let mut g = s.seen.0.get();
    loop {
        if let Some(e) = &g.over { return Err(e.clone()) }
        if let Some(p) = g.next.take() { drop(g); return locked(p).map(Some) }
        let left = end.saturating_duration_since(Instant::now());
        if left.is_zero() { return Ok(None) }
        g = s.seen.1.wait_timeout(g, left).unwrap_or_else(|e| e.into_inner()).0;
    }
}
pub fn capture(s: &Screen) -> Result<Box<dyn Capture>, String> {
    let changes = CHANGES.load(SeqCst);
    let id = s.id.parse().map_err(|_| "this screen isn't there anymore")?;
    let s = stream(Some(id), (s.width, s.height), None)?;
    let now = next(&s, ANSWER)?.ok_or("macOS shows no picture")?;
    Ok(Box::new(Mac { s, now, changes }))
}
impl Capture for Mac {
    fn look(&mut self, wait: Duration) -> Result<Got, String> {
        if CHANGES.load(SeqCst) != self.changes { return Err("the screen changed".into()) }
        let Some(p) = next(&self.s, wait)? else { return Ok(Got::Same) };
        self.let_go();
        self.now = p;
        Ok(Got::New)
    }
    fn view(&self) -> View<'_> {
        let p = &self.now.0;
        let (stride, width, height) = (CVPixelBufferGetBytesPerRow(p), CVPixelBufferGetWidth(p), CVPixelBufferGetHeight(p));
        View { data: unsafe { std::slice::from_raw_parts(CVPixelBufferGetBaseAddress(p).cast::<u8>(), stride * height) }, stride, width: width as u32, height: height as u32 }
    }
}
impl Drop for Mac { fn drop(&mut self) { self.let_go() } }

// ---------- sound ----------
const FRAME: usize = 960;       // 20 ms at 48,000 a second
/// Packs stereo sound into Opus packets of 20 ms.
struct Pack { enc: opus::Encoder, have: Vec<f32>, samples: u64, clock: Instant, out: tokio::sync::mpsc::Sender<Sound> }
impl Pack {
    fn new(out: tokio::sync::mpsc::Sender<Sound>, clock: Instant) -> Result<Self, String> {
        let mut enc = opus::Encoder::new(48_000, opus::Channels::Stereo, opus::Application::Audio).map_err(e)?;
        let _ = enc.set_bitrate(opus::Bitrate::Bits(128_000));
        Ok(Pack { enc, have: vec![], samples: 0, clock, out })
    }
    fn add(&mut self, s: &[f32]) -> Result<(), String> {
        // After a silence in which macOS sent nothing, the clock has moved on.
        let now = self.clock.elapsed().as_micros() as u64 * 48 / 1000;
        if now > self.samples + 9_600 { self.samples = now; self.have.clear() }
        self.have.extend_from_slice(s);
        let (mut used, mut packet) = (0, [0u8; 1500]);
        while self.have.len() - used >= FRAME * 2 {
            let n = self.enc.encode_float(&self.have[used..used + FRAME * 2], &mut packet).map_err(e)?;
            used += FRAME * 2;
            let _ = self.out.try_send(Sound { at: Instant::now(), samples: self.samples, opus: packet[..n].to_vec() });
            self.samples += FRAME as u64;
        }
        self.have.drain(..used);
        Ok(())
    }
}
/// The samples as left, right, left, right... macOS keeps each side apart.
fn samples(b: &CMSampleBuffer) -> Option<Vec<f32>> {
    #[repr(C)]
    struct One { channels: u32, bytes: u32, data: *const f32 }
    #[repr(C)]
    struct List { n: u32, each: [One; 8] }
    let mut l = std::mem::MaybeUninit::<List>::zeroed();
    let mut keep = null_mut();
    let r = unsafe { b.audio_buffer_list_with_retained_block_buffer(null_mut(), l.as_mut_ptr().cast(), size_of::<List>(), None, None, 1, &mut keep) };
    let _keep = NonNull::new(keep).map(|p| unsafe { CFRetained::from_raw(p) });      // the samples live in it
    if r != 0 { return None }
    let l = unsafe { l.assume_init() };
    let side = |i: usize| { let o = &l.each[i]; if o.data.is_null() { &[][..] } else { unsafe { std::slice::from_raw_parts(o.data, o.bytes as usize / 4) } } };
    match (l.n, l.each[0].channels) {
        (2.., 1) => Some(side(0).iter().zip(side(1)).flat_map(|(l, r)| [*l, *r]).collect()),
        (1, 2) => Some(side(0).to_vec()),
        (1, 1) => Some(side(0).iter().flat_map(|m| [*m; 2]).collect()),
        _ => None,
    }
}
/// Listens until what it returns is dropped. Needs no permission besides the one for the screen.
pub fn listen(out: tokio::sync::mpsc::Sender<Sound>) -> Result<Sender<()>, String> {
    let (tx, stop): (Sender<()>, Receiver<()>) = channel();
    std::thread::Builder::new().name("sound".into()).spawn(move || {
        let (clock, mut said) = (Instant::now(), false);
        let over = |wait| !matches!(stop.recv_timeout(wait), Err(RecvTimeoutError::Timeout));
        loop {
            let r = Pack::new(out.clone(), clock).and_then(|p| stream(None, (2, 2), Some(p)));
            let why = match r {
                Ok(s) => loop { if over(Duration::from_millis(200)) { return } if let Some(e) = &s.seen.0.get().over { break e.clone() } },
                Err(e) => e,
            };
            if !std::mem::replace(&mut said, true) { log!("Sound: {why}; trying again") }
            if over(Duration::from_secs(2)) { return }
        }
    }).map_err(e)?;
    Ok(tx)
}

// ---------- mouse and keyboard ----------
/// macOS's own numbers for the keys.
fn keycode(k: Key) -> Option<u16> {
    const LETTERS: [u16; 26] = [0, 11, 8, 2, 14, 3, 5, 4, 34, 38, 40, 37, 46, 45, 31, 35, 12, 15, 1, 17, 32, 9, 13, 7, 16, 6];
    const DIGITS: [u16; 10] = [29, 18, 19, 20, 21, 23, 22, 26, 28, 25];
    const PAD: [u16; 10] = [82, 83, 84, 85, 86, 87, 88, 89, 91, 92];
    const F: [u16; 20] = [122, 120, 99, 118, 96, 97, 98, 100, 101, 109, 103, 111, 105, 107, 113, 106, 64, 79, 80, 90];
    Some(match k {
        "Escape" => 53, "Backquote" => 50, "Minus" => 27, "Equal" => 24, "Backspace" => 51, "Tab" => 48, "BracketLeft" => 33, "BracketRight" => 30, "Backslash" => 42, "CapsLock" => 57, "Semicolon" => 41, "Quote" => 39,
        "Enter" => 36, "Comma" => 43, "Period" => 47, "Slash" => 44, "Space" => 49, "IntlBackslash" => 10, "ContextMenu" => 110,
        "ShiftLeft" => 56, "ShiftRight" => 60, "ControlLeft" => 59, "ControlRight" => 62, "AltLeft" => 58, "AltRight" => 61, "MetaLeft" => 55, "MetaRight" => 54,
        "ArrowLeft" => 123, "ArrowRight" => 124, "ArrowDown" => 125, "ArrowUp" => 126, "Insert" => 114, "Delete" => 117, "Home" => 115, "End" => 119, "PageUp" => 116, "PageDown" => 121,
        // A PC keyboard's keys in the place where Macs have F13 to F15.
        "PrintScreen" => 105, "ScrollLock" => 107, "Pause" => 113, "NumLock" => 71,
        "NumpadDecimal" => 65, "NumpadMultiply" => 67, "NumpadAdd" => 69, "NumpadDivide" => 75, "NumpadEnter" => 76, "NumpadSubtract" => 78,
        _ => {
            if let Some(l) = k.strip_prefix("Key") { LETTERS[(l.bytes().next()? - b'A') as usize] }
            else if let Some(d) = k.strip_prefix("Digit") { DIGITS[d.parse::<usize>().ok()?] }
            else if let Some(d) = k.strip_prefix("Numpad") { PAD[d.parse::<usize>().ok()?] }
            else { *F.get(k.strip_prefix('F')?.parse::<usize>().ok()?.checked_sub(1)?)? }
        }
    })
}
/// The keys for sound and music aren't ordinary keys on a Mac.
fn media(k: Key) -> Option<isize> { Some(match k { "AudioVolumeUp" => 0, "AudioVolumeDown" => 1, "AudioVolumeMute" => 7, "MediaPlayPause" => 16, "MediaTrackNext" => 17, "MediaTrackPrevious" => 18, _ => return None }) }
const MODIFIERS: u64 = 0x001e_0000 | 0xffff;       // ⇧ ⌃ ⌥ ⌘, and which side they are on
fn flag(r: Role) -> u64 { match r { Role::Shift => 0x2_0000, Role::Control => 0x4_0000, Role::Alt => 0x8_0000, Role::Meta => 0x10_0000 } }
/// What macOS adds for keys that sit apart: "fn", and the arrows count as a number pad.
fn extra(code: u16) -> u64 { match code { 123..=126 => 0xa0_0000, 114..=117 | 119 | 121 | 96..=101 | 103 | 105..=107 | 109 | 111 | 113 | 118 | 120 | 122 | 64 | 79 | 80 | 90 => 0x80_0000, 65 | 67 | 69 | 71 | 75 | 76 | 78 | 82..=89 | 91 | 92 => 0x20_0000, _ => 0 } }

/// Which press in a row this is: macOS wants to be told.
#[derive(Default)]
struct Clicks { last: Option<(Button, Instant, CGPoint)>, n: i64 }
impl Clicks {
    fn press(&mut self, b: Button, at: CGPoint, now: Instant, within: Duration) -> i64 {
        let again = self.last.is_some_and(|(lb, t, p)| lb == b && now - t < within && (p.x - at.x).abs() <= 5.0 && (p.y - at.y).abs() <= 5.0);
        self.n = if again { self.n + 1 } else { 1 };
        self.last = Some((b, now, at));
        self.n
    }
}
#[derive(Default)]
struct MacHands { at: Option<CGPoint>, held: Vec<Button>, keys: HashSet<Key>, clicks: Clicks }
pub fn hands() -> Result<Box<dyn Hands>, String> { Ok(Box::new(MacHands::default())) }
fn source() -> Option<CFRetained<CGEventSource>> { CGEventSource::new(CGEventSourceStateID::HIDSystemState) }
fn post(ev: Option<&CGEvent>) { CGEvent::post(CGEventTapLocation::HIDEventTap, ev) }
fn number(b: Button) -> CGMouseButton { match b { Button::Left => CGMouseButton::Left, Button::Right => CGMouseButton::Right, Button::Middle => CGMouseButton::Center } }
impl MacHands {
    fn modifiers(&self) -> u64 { self.keys.iter().filter_map(|k| role(k)).fold(0, |f, r| f | flag(r)) }
    // Where the pointer really is: someone may have moved the Mac's own mouse.
    fn place(&self) -> CGPoint { self.at.unwrap_or_else(|| CGEvent::location(CGEvent::new(None).as_deref())) }
    fn mouse(&self, kind: CGEventType, b: Button, at: CGPoint, clicks: i64) {
        let ev = CGEvent::new_mouse_event(source().as_deref(), kind, at, number(b));
        let ev = ev.as_deref();
        CGEvent::set_integer_value_field(ev, CGEventField::MouseEventClickState, clicks);
        CGEvent::set_flags(ev, CGEventFlags(CGEvent::flags(ev).0 & !MODIFIERS | self.modifiers()));
        post(ev);
    }
}
impl Hands for MacHands {
    fn mac(&self) -> bool { true }
    fn move_to(&mut self, x: i32, y: i32) {
        let to = to_points(&LAYOUT.get(), x, y);
        self.at = Some(to);
        match self.held.first() {
            None => self.mouse(CGEventType::MouseMoved, Button::Left, to, 0),
            Some(b) => self.mouse(match b { Button::Left => CGEventType::LeftMouseDragged, Button::Right => CGEventType::RightMouseDragged, Button::Middle => CGEventType::OtherMouseDragged }, *b, to, self.clicks.n),
        }
    }
    fn button(&mut self, b: Button, down: bool) {
        let at = self.place();
        self.held.retain(|h| *h != b);
        if down {
            self.held.push(b);
            self.clicks.press(b, at, Instant::now(), Duration::from_secs_f64(NSEvent::doubleClickInterval().clamp(0.2, 2.0)));
        }
        let kind = match (b, down) {
            (Button::Left, true) => CGEventType::LeftMouseDown, (Button::Left, false) => CGEventType::LeftMouseUp, (Button::Right, true) => CGEventType::RightMouseDown, (Button::Right, false) => CGEventType::RightMouseUp,
            (Button::Middle, true) => CGEventType::OtherMouseDown, (Button::Middle, false) => CGEventType::OtherMouseUp,
        };
        self.mouse(kind, b, at, self.clicks.n);
        if !down && self.held.is_empty() { self.at = None }
    }
    /// Pixels here, not notches: Macs scroll smoothly.
    fn scroll(&mut self, dx: i32, dy: i32) {
        let ev = CGEvent::new_scroll_wheel_event2(source().as_deref(), CGScrollEventUnit::Pixel, 2, -dy, -dx, 0);
        CGEvent::set_flags(ev.as_deref(), CGEventFlags(self.modifiers()));
        post(ev.as_deref());
    }
    fn key(&mut self, k: Key, down: bool) -> bool {
        if let Some(n) = media(k) {
            let how = if down { 0xa } else { 0xb };
            let ev = NSEvent::otherEventWithType_location_modifierFlags_timestamp_windowNumber_context_subtype_data1_data2(NSEventType::SystemDefined, NSPoint::new(0.0, 0.0), NSEventModifierFlags(how << 8), 0.0, 0, None, 8, n << 16 | (how as isize) << 8, -1);
            post(ev.and_then(|e| e.CGEvent()).as_deref());
            return true;
        }
        let Some(code) = keycode(k) else { return false };
        let again = down && !self.keys.insert(k);
        if !down { self.keys.remove(k); }
        let ev = CGEvent::new_keyboard_event(source().as_deref(), code, down);
        let ev = ev.as_deref();
        CGEvent::set_flags(ev, CGEventFlags(CGEvent::flags(ev).0 & !MODIFIERS | self.modifiers() | extra(code)));
        if again { CGEvent::set_integer_value_field(ev, CGEventField::KeyboardEventAutorepeat, 1) }
        post(ev);
        true
    }
    fn text(&mut self, t: &str) {
        for (i, c) in t.chars().enumerate() {
            let mut b = [0u16; 2];
            let u = c.encode_utf16(&mut b);
            for down in [true, false] {
                let ev = CGEvent::new_keyboard_event(source().as_deref(), 0, down);
                CGEvent::set_flags(ev.as_deref(), CGEventFlags(0));
                unsafe { CGEvent::keyboard_set_unicode_string(ev.as_deref(), u.len() as _, u.as_ptr()) };
                post(ev.as_deref());
            }
            // Programs take letters one by one; a long text must not outrun them.
            if i % 20 == 19 { std::thread::sleep(Duration::from_millis(4)) }
        }
    }
}
pub fn clipboard_stamp() -> Option<u32> { Some(NSPasteboard::generalPasteboard().changeCount() as u32) }

// ---------- the desktop ----------
fn quietly(program: &str, args: &[&std::ffi::OsStr]) {
    match Command::new(program).args(args).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn() {
        Ok(mut c) => { std::thread::spawn(move || { let _ = c.wait(); }); }
        Err(e) => log!("{program}: {e}"),
    }
}
/// ⌃⌘Q, the Mac's own shortcut for it.
pub fn lock_screen() {
    let mut h = MacHands::default();
    for (k, down) in [("ControlLeft", true), ("MetaLeft", true), ("KeyQ", true), ("KeyQ", false), ("MetaLeft", false), ("ControlLeft", false)] { h.key(k, down); std::thread::sleep(Duration::from_millis(15)) }
}
pub fn open_url(url: &str) { if url.starts_with("https://") { quietly("/usr/bin/open", &[url.as_ref()]) } }
pub fn open_folder(p: &Path) { quietly("/usr/bin/open", &[p.as_os_str()]) }
/// macOS asks for files only on the main thread.
pub fn pick_files(device: &str) -> Option<Vec<PathBuf>> {
    let (tx, rx) = channel();
    let ask = format!("Send files to {device}");
    DispatchQueue::main().exec_async(move || {
        let Some(m) = MainThreadMarker::new() else { return };
        NSApplication::sharedApplication(m).activate();
        let p = NSOpenPanel::openPanel(m);
        p.setCanChooseFiles(true);
        p.setAllowsMultipleSelection(true);
        p.setMessage(Some(&NSString::from_str(&ask)));
        p.setLevel(NSFloatingWindowLevel);
        let ok = p.runModal() == NSModalResponseOK;
        let _ = tx.send(if ok { p.URLs().iter().filter_map(|u| u.path()).map(|s| PathBuf::from(s.to_string())).collect() } else { vec![] });
    });
    Some(rx.recv().unwrap_or_default())
}

/// The files that notifications are about, by the notification's name.
static ABOUT: Mutex<Vec<(String, PathBuf)>> = Mutex::new(vec![]);
/// `show`: a file to show when the message is clicked; otherwise Ghost's window opens.
pub fn notify(title: &str, body: &str, show: Option<&Path>) {
    // Without an app around it macOS ends the program that tries.
    if crate::util::testing() || NSBundle::mainBundle().bundleIdentifier().is_none() { return }
    let id = crate::util::hex(&crate::util::random::<8>());
    if let Some(p) = show { let mut a = ABOUT.get(); a.push((id.clone(), p.into())); if a.len() > 50 { a.remove(0); } }
    let (title, body) = (title.to_string(), body.to_string());
    let go = RcBlock::new(move |yes: Bool, _: *mut NSError| {
        if !yes.as_bool() { return }
        let c = UNMutableNotificationContent::new();
        c.setTitle(&NSString::from_str(&title));
        c.setBody(&NSString::from_str(&body));
        let r = UNNotificationRequest::requestWithIdentifier_content_trigger(&NSString::from_str(&id), &c, None);
        UNUserNotificationCenter::currentNotificationCenter().addNotificationRequest_withCompletionHandler(&r, None);
    });
    UNUserNotificationCenter::currentNotificationCenter().requestAuthorizationWithOptions_completionHandler(UNAuthorizationOptions::Alert | UNAuthorizationOptions::Sound, &go);
}

#[link(name = "IOKit", kind = "framework")]
unsafe extern "C" {
    fn IOPMAssertionCreateWithName(kind: &CFString, level: u32, name: &CFString, id: *mut u32) -> i32;
    fn IOPMAssertionRelease(id: u32) -> i32;
    fn IOPMAssertionDeclareUserActivity(name: &CFString, kind: u32, id: *mut u32) -> i32;
}
static AWAKE: Mutex<[Option<u32>; 2]> = Mutex::new([None; 2]);
pub fn keep_awake(system: bool, screen: bool) {
    let mut held = AWAKE.get();
    let why = CFString::from_str("Ghost is sharing this Mac");
    // A screen that went dark by itself lights up for whoever connects.
    if screen && held[1].is_none() { let mut id = 0; unsafe { IOPMAssertionDeclareUserActivity(&why, 0, &mut id) }; }
    for (want, have, kind) in [(system, 0, "PreventUserIdleSystemSleep"), (screen, 1, "PreventUserIdleDisplaySleep")] {
        if want == held[have].is_some() { continue }
        if let Some(id) = held[have].take() { unsafe { IOPMAssertionRelease(id) }; continue }
        let mut id = 0;
        if unsafe { IOPMAssertionCreateWithName(&CFString::from_str(kind), 255, &why, &mut id) } == 0 { held[have] = Some(id) } else { log!("Keeping this Mac awake failed") }
    }
}

pub const CATCHES_KEYS: bool = false;
pub fn catch_keys(_: Option<&eframe::egui::Context>) {}
pub fn caught_keys() -> Vec<(&'static str, bool)> { vec![] }
pub const HAS_SPEAKER: bool = true;
/// One key in the Mac's keychain locks everything Ghost remembers.
fn cipher(make: bool) -> Option<aes_gcm::Aes256Gcm> {
    use aes_gcm::KeyInit;
    use security_framework::passwords::{get_generic_password, set_generic_password};
    const WHO: &str = "Remembered PINs";
    if crate::util::testing() { return aes_gcm::Aes256Gcm::new_from_slice(&[7; 32]).ok() }      // tests leave the keychain alone
    let key = match get_generic_password("Ghost", WHO) {
        Ok(k) if k.len() == 32 => k,
        // Only when there is none yet: a refused question must not throw the old key away.
        Err(e) if make && e.code() == -25300 => { let k = crate::util::random::<32>().to_vec(); set_generic_password("Ghost", WHO, &k).map_err(|e| log!("Keychain: {e}")).ok()?; k }
        _ => return None,
    };
    aes_gcm::Aes256Gcm::new_from_slice(&key).ok()
}
pub fn protect(secret: &[u8]) -> Option<Vec<u8>> {
    use aes_gcm::aead::Aead;
    let n = crate::util::random::<12>();
    let mut out = n.to_vec();
    out.extend(cipher(true)?.encrypt(&n.into(), secret).ok()?);
    Some(out)
}
pub fn unprotect(kept: &[u8]) -> Option<Vec<u8>> {
    use aes_gcm::aead::Aead;
    let (n, rest) = kept.split_first_chunk::<12>()?;
    cipher(false)?.decrypt(&(*n).into(), rest).ok()
}
pub fn reduced_motion() -> bool { NSWorkspace::sharedWorkspace().accessibilityDisplayShouldReduceMotion() }

// ---------- the icon in the menu bar, and what macOS tells programs ----------
const PICKS: [Pick; 7] = [Pick::Open, Pick::Pause, Pick::Resume, Pick::Update, Pick::Disconnect, Pick::Release, Pick::Quit];
struct Desk { hub: Arc<Hub>, icon: RefCell<Option<Retained<NSStatusItem>>>, shown: RefCell<Option<Tray>> }
define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "GhostDesk"]
    #[ivars = Desk]
    struct Keeper;
    unsafe impl NSObjectProtocol for Keeper {}
    impl Keeper {
        #[unsafe(method(pick:))]
        fn pick(&self, item: &NSMenuItem) { if let Some(p) = PICKS.get(item.tag() as usize) { self.ivars().hub.picked(*p) } }
        #[unsafe(method(sleeps:))]
        fn sleeps(&self, _: &NSNotification) { self.ivars().hub.power(Power::Sleep) }
        #[unsafe(method(wakes:))]
        fn wakes(&self, _: &NSNotification) { self.ivars().hub.power(Power::Awake) }
        #[unsafe(method(ends:))]
        fn ends(&self, _: &NSNotification) { self.ivars().hub.power(Power::Shutdown) }
        #[unsafe(method(locks:))]
        fn locks(&self, _: &NSNotification) { self.ivars().hub.power(Power::Locked) }
        #[unsafe(method(unlocks:))]
        fn unlocks(&self, _: &NSNotification) { self.ivars().hub.power(Power::Unlocked) }
        #[unsafe(method(screens:))]
        fn screens(&self, _: &NSNotification) {
            learn_names(self.mtm());
            CHANGES.fetch_add(1, SeqCst);
            let h = self.ivars().hub.clone();
            std::thread::spawn(move || h.displays_changed());
        }
    }
    unsafe impl NSApplicationDelegate for Keeper {
        // Ghost was opened again while it already runs.
        #[unsafe(method(applicationShouldHandleReopen:hasVisibleWindows:))]
        fn reopened(&self, _: &NSApplication, _: bool) -> bool { self.ivars().hub.picked(Pick::Open); false }
        #[unsafe(method(applicationShouldTerminate:))]
        fn asked_to_quit(&self, _: &NSApplication) -> NSApplicationTerminateReply { self.ivars().hub.quit(); NSApplicationTerminateReply::TerminateLater }
    }
    unsafe impl UNUserNotificationCenterDelegate for Keeper {
        #[unsafe(method(userNotificationCenter:willPresentNotification:withCompletionHandler:))]
        fn present(&self, _: &UNUserNotificationCenter, _: &UNNotification, done: &block2::DynBlock<dyn Fn(UNNotificationPresentationOptions)>) { done.call((UNNotificationPresentationOptions::Banner | UNNotificationPresentationOptions::List,)) }
        #[unsafe(method(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:))]
        fn clicked(&self, _: &UNUserNotificationCenter, r: &UNNotificationResponse, done: &block2::DynBlock<dyn Fn()>) {
            let id = r.notification().request().identifier().to_string();
            match ABOUT.get().iter().find(|a| a.0 == id) { Some((_, p)) => quietly("/usr/bin/open", &["-R".as_ref(), p.as_os_str()]), None => self.ivars().hub.picked(Pick::Open) }
            done.call(());
        }
    }
);
fn picture(look: Look) -> Option<Retained<NSImage>> {
    let (w, h, px) = tray_picture(look);
    let mut png = vec![];
    image::write_buffer_with_format(&mut std::io::Cursor::new(&mut png), &px, w, h, image::ExtendedColorType::Rgba8, image::ImageFormat::Png).ok()?;
    let i = NSImage::initWithData(NSImage::alloc(), &NSData::with_bytes(&png))?;
    i.setSize(NSSize::new(18.0, 18.0));
    Some(i)
}
impl Keeper {
    fn show(&self) {
        let d = self.ivars();
        let t = d.hub.tray();
        let mtm = self.mtm();
        if crate::util::testing() || d.shown.borrow().as_ref() == Some(&t) { return }
        let mut icon = d.icon.borrow_mut();
        let icon = icon.get_or_insert_with(|| NSStatusBar::systemStatusBar().statusItemWithLength(NSVariableStatusItemLength));
        let m = NSMenu::new(mtm);
        let add = |label: &str, tag: Option<isize>| unsafe {
            let i = NSMenuItem::initWithTitle_action_keyEquivalent(NSMenuItem::alloc(mtm), &NSString::from_str(label), tag.map(|_| sel!(pick:)), ns_string!(""));
            if let Some(n) = tag { i.setTag(n); i.setTarget(Some(self)) }
            m.addItem(&i);
        };
        add(&t.title, None);
        m.addItem(&NSMenuItem::separatorItem(mtm));
        for i in t.menu() { match i { None => m.addItem(&NSMenuItem::separatorItem(mtm)), Some((label, p)) => add(&label, PICKS.iter().position(|x| *x == p).map(|n| n as isize)) } }
        icon.setMenu(Some(&m));
        if let Some(b) = icon.button(mtm) {
            b.setImage(picture(t.look).as_deref());
            b.setToolTip(Some(&NSString::from_str(&format!("Ghost: {}", t.title))));
        }
        *d.shown.borrow_mut() = Some(t);
    }
}
thread_local! { static KEEPER: RefCell<Option<Retained<Keeper>>> = const { RefCell::new(None) } }
fn on_main(f: impl FnOnce(&Keeper) + Send + 'static) { DispatchQueue::main().exec_async(move || KEEPER.with(|k| if let Some(k) = k.borrow().as_ref() { f(k) })) }

pub fn main_loop(hub: &Arc<Hub>) {
    let m = MainThreadMarker::new().expect("the main thread");
    let app = NSApplication::sharedApplication(m);
    app.setActivationPolicy(NSApplicationActivationPolicy::Accessory);      // no icon in the Dock; the window has its own
    // Without this, macOS slows down programs whose windows nobody sees.
    let awake = NSProcessInfo::processInfo().beginActivityWithOptions_reason(NSActivityOptions::UserInitiatedAllowingIdleSystemSleep, ns_string!("Ghost answers your devices"));
    let k = Keeper::alloc(m).set_ivars(Desk { hub: hub.clone(), icon: RefCell::default(), shown: RefCell::default() });
    let k: Retained<Keeper> = unsafe { msg_send![super(k), init] };
    app.setDelegate(Some(ProtocolObject::from_ref(&*k)));
    if NSBundle::mainBundle().bundleIdentifier().is_some() { UNUserNotificationCenter::currentNotificationCenter().setDelegate(Some(ProtocolObject::from_ref(&*k))) }
    unsafe {
        let ws = NSWorkspace::sharedWorkspace().notificationCenter();
        for (what, name) in [(sel!(sleeps:), NSWorkspaceWillSleepNotification), (sel!(wakes:), NSWorkspaceDidWakeNotification), (sel!(ends:), NSWorkspaceWillPowerOffNotification)] { ws.addObserver_selector_name_object(&k, what, Some(name), None) }
        NSNotificationCenter::defaultCenter().addObserver_selector_name_object(&k, sel!(screens:), Some(NSApplicationDidChangeScreenParametersNotification), None);
        let all = NSDistributedNotificationCenter::defaultCenter();
        for (what, name) in [(sel!(locks:), ns_string!("com.apple.screenIsLocked")), (sel!(unlocks:), ns_string!("com.apple.screenIsUnlocked"))] { all.addObserver_selector_name_object_suspensionBehavior(&k, what, Some(name), None, NSNotificationSuspensionBehavior::DeliverImmediately) }
    }
    learn_names(m);
    k.show();
    KEEPER.with(|x| *x.borrow_mut() = Some(k));
    let h = hub.clone();
    std::thread::spawn(move || { let mut rx = h.watch(); while h.wait_changed(&mut rx) { on_main(Keeper::show) } });
    let h = hub.clone();
    std::thread::spawn(move || watch_permissions(&h));
    app.run();
    drop(awake);
}
/// Asks once, then looks every two seconds: macOS tells a running program about a new permission late or not at all.
fn watch_permissions(hub: &Hub) {
    let mut last = trouble();
    if last.is_some() {
        log!("macOS allows: mouse and keyboard {}, screen {}", if unsafe { AXIsProcessTrusted() } != 0 { "yes" } else { "no" }, if CGPreflightScreenCaptureAccess() { "yes" } else { "no" });
        CGRequestScreenCaptureAccess();
        // Puts Ghost on macOS's list. Newer versions may not show a question of their own.
        let ask = NSDictionary::from_slices(&[ns_string!("AXTrustedCheckOptionPrompt")], &[&*NSNumber::new_bool(true)]);
        unsafe { AXIsProcessTrustedWithOptions(Retained::as_ptr(&ask).cast()) };
    }
    loop {
        std::thread::sleep(Duration::from_secs(2));
        let now = trouble();
        if now != last { log!("{}", now.as_deref().unwrap_or("macOS allows everything Ghost needs")); hub.set_trouble(now.clone()); last = now }
    }
}
#[link(name = "ApplicationServices", kind = "framework")]
unsafe extern "C" { fn AXIsProcessTrustedWithOptions(options: *const c_void) -> u8; }
pub fn goodbye() { on_main(|k| if let Some(i) = k.ivars().icon.borrow_mut().take() { NSStatusBar::systemStatusBar().removeStatusItem(&i) }) }

#[cfg(test)]
mod tests {
    use super::*;
    use crate::host::keymap::CODES;
    fn rect(x: f64, y: f64, w: f64, h: f64) -> CGRect { NSRect::new(NSPoint::new(x, y), NSSize::new(w, h)) }
    #[test]
    fn sharp_and_ordinary_screens_lie_side_by_side() {
        let all = lay_out(vec![(1, rect(0.0, 0.0, 1470.0, 956.0), 2.0), (2, rect(1470.0, -200.0, 3440.0, 1440.0), 1.0)], 1, &[(2, "Wide".into())]);
        let (a, b) = (&all[0].0, &all[1].0);
        assert_eq!((a.width, a.height, a.primary, b.x, b.width, b.label.as_str()), (2940, 1912, true, 2940, 3440, "Wide"));
        let p = to_points(&all, 2940 + 3439, -400 + 720);
        assert_eq!((p.x, p.y), (1470.0 + 3439.0, 520.0));
        assert_eq!(to_points(&all, 1470, 956).x, 735.0);
        let big = lay_out(vec![(1, rect(0.0, 0.0, 2560.0, 1440.0), 2.0)], 1, &[]);
        assert_eq!((big[0].0.width, big[0].0.height), (3840, 2160), "never more than can be sent");
        assert_eq!(to_points(&big, 1920, 1080).x, 1280.0);
    }
    #[test]
    fn clicks_are_counted_as_macos_wants_them() {
        let (mut c, t, at, half) = (Clicks::default(), Instant::now(), CGPoint { x: 10.0, y: 10.0 }, Duration::from_millis(500));
        let ms = Duration::from_millis;
        assert_eq!([c.press(Button::Left, at, t, half), c.press(Button::Left, at, t + ms(200), half), c.press(Button::Left, at, t + ms(400), half)], [1, 2, 3]);
        assert_eq!(c.press(Button::Left, at, t + ms(1000), half), 1, "too late");
        assert_eq!(c.press(Button::Right, at, t + ms(1100), half), 1, "another button");
        assert_eq!(c.press(Button::Right, CGPoint { x: 40.0, y: 10.0 }, t + ms(1200), half), 1, "another place");
    }
    #[test]
    fn keys_have_their_numbers() {
        let none: Vec<_> = CODES.iter().filter(|k| keycode(k).is_none() && media(k).is_none()).collect();
        assert_eq!(none, [&"MediaStop", &"F21", &"F22", &"F23", &"F24"]);
        let mut all: Vec<_> = CODES.iter().filter_map(|k| keycode(k)).collect();
        all.sort();
        all.dedup();
        assert_eq!(all.len(), CODES.iter().filter(|k| keycode(k).is_some()).count() - 3, "only F13 to F15 have a second name");
        assert_eq!((keycode("KeyA"), keycode("KeyV"), keycode("Digit6"), keycode("F1"), keycode("F20"), keycode("Numpad8")), (Some(0), Some(9), Some(22), Some(122), Some(90), Some(91)));
    }
    #[test]
    fn the_right_page_of_the_settings_is_named() {
        assert_eq!(control_page("26.1").0, "Accessibility");
        assert_eq!(control_page("27.2").0, "Device Control and Data Access");
        assert_eq!(control_page("27.3.1").0, "System & App Protection Override");
        assert!(is_app("/Applications/Ghost.app/Contents/MacOS/Ghost") && !is_app("/Volumes/Ghost/Ghost.app/Contents/MacOS/Ghost") && !is_app("/usr/local/bin/ghost"));
        assert!(agent("/Applications/A & B.app/Contents/MacOS/Ghost").contains("A &amp; B.app"));
    }
    #[test]
    fn this_mac_says_how_it_is() {
        assert!(!os_version().is_empty() && !hostname().is_empty() && uptime() > 0);
        assert!(cards().iter().any(|c| c.ip.is_loopback()));
        assert!(cpu_times().unwrap().1 > 0);
    }
}
