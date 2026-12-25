//! `ghost --try-mac <folder>`: tries everything Ghost needs from macOS and writes down what happened,
//! in <folder>/result.json. With GHOST_TRY_ADDRESS and GHOST_TRY_PIN it also controls the (test) Ghost
//! that runs there (its process number in GHOST_TRY_PID). Every click and key it sends is caught before
//! any program sees it. With GHOST_TRY_WINDOWS=<program> it only takes pictures of that program's windows.
use super::imp::*;
use super::Got;
use crate::host::input::{Button, Hands};
use crate::util::Locked;
use crate::viewer::link::{Link, News, Order, Start};
use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use objc2_core_foundation::*;
use objc2_core_graphics::*;
use objc2_foundation::{NSArray, NSDictionary, NSNumber, NSString, ns_string};
use serde_json::{Value, json};
use std::ffi::c_void;
use std::path::Path;
use std::ptr::{NonNull, null_mut};
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// What reached macOS: kind, clicks in a row, modifier keys, key number, text, place.
#[derive(Clone, Debug, PartialEq)]
struct Did { kind: u32, clicks: i64, flags: u64, key: i64, text: String, at: (f64, f64), when: Instant }
static DID: Mutex<Vec<Did>> = Mutex::new(vec![]);
unsafe extern "C-unwind" fn on_event(_: CGEventTapProxy, kind: CGEventType, ev: NonNull<CGEvent>, _: *mut c_void) -> *mut CGEvent {
    let e = Some(unsafe { ev.as_ref() });
    // Only what this check and the Ghost it controls send. What a person does goes on as always.
    let from = CGEvent::integer_value_field(e, CGEventField::EventSourceUnixProcessID);
    if from != i64::from(std::process::id()) && std::env::var("GHOST_TRY_PID").ok().and_then(|p| p.parse().ok()) != Some(from) { return ev.as_ptr() }
    let (mut n, mut b) = (0, [0u16; 8]);
    if kind == CGEventType::KeyDown { unsafe { CGEvent::keyboard_get_unicode_string(e, 8, &mut n, b.as_mut_ptr()) } }
    let at = CGEvent::location(e);
    DID.get().push(Did { kind: kind.0, clicks: CGEvent::integer_value_field(e, CGEventField::MouseEventClickState), flags: CGEvent::flags(e).0, key: CGEvent::integer_value_field(e, CGEventField::KeyboardEventKeycode), text: String::from_utf16_lossy(&b[..n as usize]), at: (at.x, at.y), when: Instant::now() });
    if matches!(kind, CGEventType::MouseMoved) { ev.as_ptr() } else { null_mut() }
}
fn catch() -> bool {
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let tap = unsafe { CGEvent::tap_create(CGEventTapLocation::SessionEventTap, CGEventTapPlacement::HeadInsertEventTap, CGEventTapOptions::Default, !0 >> 32, Some(on_event), null_mut()) };
        let _ = tx.send(tap.is_some());
        let Some(tap) = tap else { return };
        let source = CFMachPort::new_run_loop_source(None, Some(&tap), 0);
        if let Some(l) = CFRunLoop::current() { l.add_source(source.as_deref(), unsafe { kCFRunLoopCommonModes }) }
        CFRunLoop::run();
    });
    rx.recv_timeout(Duration::from_secs(5)).unwrap_or(false)
}
fn settle() -> Vec<Did> { std::thread::sleep(Duration::from_millis(250)); std::mem::take(&mut DID.get()) }
/// Moves something in a circle for a while.
fn circle(secs: f32, mut go: impl FnMut(f64, f64)) {
    let start = Instant::now();
    while start.elapsed().as_secs_f32() < secs {
        let t = start.elapsed().as_secs_f64() * 4.0;
        go(0.5 + 0.05 * t.cos(), 0.5 + 0.05 * t.sin());
        std::thread::sleep(Duration::from_millis(8));
    }
}

fn picture(folder: &Path) -> Result<Value, String> {
    let s = screens().into_iter().find(|s| s.primary).ok_or("no main screen")?;
    let began = Instant::now();
    let mut c = capture(&s)?;
    let first = began.elapsed().as_millis();
    let v = c.view();
    let (w, h, stride) = (v.width, v.height, v.stride);
    let mut rgb = Vec::with_capacity((w * h * 3) as usize);
    for row in v.data.chunks(stride) { for p in row[..w as usize * 4].as_chunks::<4>().0 { rgb.extend([p[2], p[1], p[0]]) } }
    let bright = rgb.iter().map(|b| u64::from(*b)).sum::<u64>() / rgb.len() as u64;
    // The same screen as macOS's own screenshot shows it. What is on it stays on this computer.
    let file = folder.join("screen.png");
    let shot = std::process::Command::new("/usr/sbin/screencapture").args(["-x", "-m", "-t", "png"]).arg(&file).status();
    let theirs = image::open(&file).map(|i| i.resize_exact(64, 40, image::imageops::FilterType::Triangle).to_rgb8().into_raw());
    let _ = std::fs::remove_file(&file);
    let ours = image::RgbImage::from_raw(w, h, rgb).map(|i| image::imageops::resize(&i, 64, 40, image::imageops::FilterType::Triangle).into_raw()).unwrap_or_default();
    let differs = theirs.map(|t| t.iter().zip(&ours).map(|(a, b)| f32::from(a.abs_diff(*b))).sum::<f32>() / t.len() as f32).map_or_else(|e| json!(format!("{e} ({shot:?})")), |d| json!(d));
    let mover = { let s = s.clone(); std::thread::spawn(move || { let mut m = hands().expect("hands"); circle(2.0, |x, y| m.move_to(s.x + (x * f64::from(s.width)) as i32, s.y + (y * f64::from(s.height)) as i32)) }) };
    let (mut new, mut copy) = (0, Duration::ZERO);
    let start = Instant::now();
    while start.elapsed().as_secs_f32() < 2.0 {
        if c.look(Duration::from_millis(100))? == Got::New {
            new += 1;
            // Reading it all shows whether macOS's own memory is fast enough for the encoder.
            let t = Instant::now();
            std::hint::black_box(c.view().data.iter().step_by(64).fold(0u64, |a, b| a + u64::from(*b)));
            copy += t.elapsed();
        }
    }
    let _ = mover.join();
    Ok(json!({"size": [w, h], "stride": stride, "firstPictureMs": first, "brightness": bright, "differsFromScreenshot": differs, "picturesASecond": new / 2, "readMs": copy.as_secs_f32() * 1000.0 / new.max(1) as f32}))
}

fn input() -> Value {
    let s = screens().into_iter().find(|s| s.primary);
    let Some(s) = s else { return json!("no main screen") };
    let mut h = hands().expect("hands");
    let _ = settle();
    let mut out = json!({});
    h.move_to(s.x + s.width as i32 / 2, s.y + s.height as i32 / 2);
    let at = CGDisplayBounds(CGMainDisplayID());
    let m = settle();
    out["move"] = json!(m.iter().any(|d| d.kind == 5 && (d.at.0 - at.size.width / 2.0).abs() < 1.5 && (d.at.1 - at.size.height / 2.0).abs() < 1.5));
    let click = |h: &mut dyn Hands, b: Button| for d in [true, false] { h.button(b, d); std::thread::sleep(Duration::from_millis(30)) };
    for _ in 0..3 { click(&mut *h, Button::Left) }
    let m = settle();
    out["threeClicks"] = json!(m.iter().map(|d| (d.kind, d.clicks)).collect::<Vec<_>>() == [(1, 1), (2, 1), (1, 2), (2, 2), (1, 3), (2, 3)]);
    click(&mut *h, Button::Right);
    out["rightClick"] = json!(settle().iter().map(|d| (d.kind, d.clicks)).collect::<Vec<_>>() == [(3, 1), (4, 1)]);
    h.button(Button::Left, true);
    h.move_to(s.x + s.width as i32 / 2 + 40, s.y + s.height as i32 / 2);
    h.button(Button::Left, false);
    out["drag"] = json!(settle().iter().map(|d| d.kind).collect::<Vec<_>>() == [1, 6, 2]);
    h.scroll(0, 120);
    out["scroll"] = json!(settle().iter().map(|d| d.kind).collect::<Vec<_>>() == [22]);
    for (k, d) in [("MetaLeft", true), ("ShiftLeft", true), ("KeyZ", true), ("KeyZ", false), ("ShiftLeft", false), ("MetaLeft", false)] { h.key(k, d); }
    let m = settle();
    let mods = |d: &Did| d.flags & 0x1e_0000;
    out["shortcut"] = json!(m.iter().map(|d| (d.kind, d.key, mods(d))).collect::<Vec<_>>() == [(12, 55, 0x10_0000), (12, 56, 0x12_0000), (10, 6, 0x12_0000), (11, 6, 0x12_0000), (12, 56, 0x10_0000), (12, 55, 0)]);
    h.key("ArrowLeft", true);
    h.key("ArrowLeft", false);
    out["arrow"] = json!(settle().iter().map(|d| (d.kind, d.key, d.flags & 0xa0_0000)).collect::<Vec<_>>() == [(10, 123, 0xa0_0000), (11, 123, 0xa0_0000)]);
    h.text("Héllo 😀 ß");
    out["text"] = json!(settle().iter().filter(|d| d.kind == 10).map(|d| d.text.as_str()).collect::<String>() == "Héllo 😀 ß");
    if out.as_object().is_some_and(|o| o.values().any(|v| v == false)) { out["last"] = json!(format!("{m:?}")) }
    out
}

fn sound() -> Value {
    let (tx, mut rx) = tokio::sync::mpsc::channel(500);
    let Ok(_listening) = listen(tx) else { return json!("no") };
    std::thread::sleep(Duration::from_millis(1500));
    let _ = std::process::Command::new("/usr/bin/afplay").args(["-v", "0.3", "/System/Library/Sounds/Glass.aiff"]).status();
    std::thread::sleep(Duration::from_millis(300));
    let Ok(mut dec) = opus::Decoder::new(48_000, opus::Channels::Stereo) else { return json!("no decoder") };
    let (mut n, mut peak, mut pcm) = (0, 0f32, vec![0f32; 5760 * 2]);
    while let Ok(s) = rx.try_recv() { n += 1; if let Ok(k) = dec.decode_float(&s.opus, &mut pcm, false) { peak = pcm[..k * 2].iter().fold(peak, |a, b| a.max(b.abs())) } }
    json!({"packets": n, "loudest": peak})
}

/// Signs in to the test copy as another device would, looks and controls.
fn session(addr: String, pin: String) -> Value {
    let link = Link::start(Start { addr, pin, device: "Self-check".into(), quality: "auto".into(), sound: true }, || {});
    let (mut out, began) = (json!({}), Instant::now());
    let mut live = false;
    while !live && began.elapsed() < Duration::from_secs(20) {
        match link.news.recv_timeout(Duration::from_millis(200)) {
            Ok(News::Live { .. }) => live = true,
            Ok(News::Welcome(v)) => out["platform"] = v["platform"].clone(),
            Ok(News::NeedPin(t)) => { out["refused"] = json!(t); return out }
            Ok(News::Failed { text, .. }) | Ok(News::Kicked { text, .. }) => { out["failed"] = json!(text); return out }
            _ => {}
        }
    }
    out["liveAfterMs"] = json!(began.elapsed().as_millis());
    if !live { return out }
    let frames = || link.shown.frames.load(std::sync::atomic::Ordering::SeqCst);
    let _ = settle();
    let before = frames();
    circle(3.0, |x, y| link.order(Order::Move(x as f32, y as f32)));
    out["picturesASecond"] = json!((frames() - before) / 3);
    let arrived = settle().iter().filter(|d| d.kind == 5).count();
    out["movesArrived"] = json!(arrived);
    if let Some(i) = link.shown.image.get().take() { out["pictureSize"] = json!(i.resolution()); }
    let sent = Instant::now();
    for t in ["mousedown", "mouseup"] { link.say(json!({"type": t, "button": 0, "x": 0.5, "y": 0.5})) }
    let m = settle();
    out["click"] = json!(m.iter().filter(|d| d.kind != 5).map(|d| (d.kind, d.clicks)).collect::<Vec<_>>() == [(1, 1), (2, 1)]);
    out["clickArrivedMs"] = json!(m.iter().find(|d| d.kind == 1).map(|d| (d.when - sent).as_secs_f32() * 1000.0));
    link.say(json!({"type": "text", "text": "né 😀"}));
    out["text"] = json!(settle().iter().filter(|d| d.kind == 10).map(|d| d.text.as_str()).collect::<String>() == "né 😀");
    link.say(json!({"type": "combo", "keys": ["MetaLeft", "KeyA"]}));
    out["shortcut"] = json!(settle().iter().any(|d| d.kind == 10 && d.key == 0 && d.flags & 0x10_0000 != 0));
    while let Ok(n) = link.news.try_recv() {
        match n { News::Figures { delay, kbps, .. } => out["figures"] = json!({"delayMs": delay, "kbps": kbps}), News::Said(v) if v["type"] == "displays" => out["displays"] = v["displays"].clone(), _ => {} }
    }
    out
}

#[link(name = "CoreGraphics", kind = "framework")]
unsafe extern "C" { fn CGWindowListCopyWindowInfo(what: u32, window: u32) -> *mut NSArray<NSDictionary<NSString, AnyObject>>; }
/// A picture of each window with this title or program name, and of nothing else on the screen.
fn windows(folder: &Path, name: &str) -> Value {
    let all = unsafe { Retained::from_raw(CGWindowListCopyWindowInfo(1 | 16, 0)) };      // on screen, without the desktop
    let mut out = vec![];
    for w in all.iter().flat_map(|a| a.iter()) {
        let text = |k| w.objectForKey(k).and_then(|v| v.downcast::<NSString>().ok()).map(|s| s.to_string()).unwrap_or_default();
        let number = |k| w.objectForKey(k).and_then(|v| v.downcast::<NSNumber>().ok()).map_or(-1, |n| n.integerValue());
        let (owner, title, id) = (text(ns_string!("kCGWindowOwnerName")), text(ns_string!("kCGWindowName")), number(ns_string!("kCGWindowNumber")));
        if owner != name || id < 0 { continue }
        let file = folder.join(format!("window-{id}.png"));
        let ok = std::process::Command::new("/usr/sbin/screencapture").args(["-x", "-o", "-t", "png", &format!("-l{id}")]).arg(&file).status().is_ok_and(|s| s.success());
        out.push(json!({"title": title, "layer": number(ns_string!("kCGWindowLayer")), "picture": ok.then(|| file.display().to_string())}));
    }
    json!(out)
}

pub fn run(folder: &str) {
    let folder = Path::new(folder);
    let _ = std::fs::create_dir_all(folder);
    if let Ok(name) = std::env::var("GHOST_TRY_WINDOWS") {
        let _ = std::fs::write(folder.join("windows.json"), windows(folder, &name).to_string());
        return;
    }
    let mut out = json!({"version": crate::util::VERSION, "macOS": os_version(), "trouble": trouble(), "screens": screens().iter().map(|s| json!({"id": s.id, "main": s.primary, "at": [s.x, s.y], "size": [s.width, s.height]})).collect::<Vec<_>>()});
    let write = |v: &Value| { let _ = std::fs::write(folder.join("result.json"), serde_json::to_string_pretty(v).unwrap_or_default()); };
    write(&out);
    if out["trouble"].is_null() {
        out["picture"] = picture(folder).unwrap_or_else(|e| json!(e));
        write(&out);
        out["sound"] = sound();
        write(&out);
        if catch() {
            out["input"] = input();
            write(&out);
            if let (Ok(a), Ok(p)) = (std::env::var("GHOST_TRY_ADDRESS"), std::env::var("GHOST_TRY_PIN")) { out["session"] = session(a, p) }
        } else { out["input"] = json!("macOS doesn't let this check catch its own clicks, so none were sent") }
    }
    out["done"] = json!(true);
    write(&out);
    println!("{}", serde_json::to_string_pretty(&out).unwrap_or_default());
}
