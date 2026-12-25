//! Linux (X11): the screen through shared memory, mouse and keyboard through XTEST.
use super::{Capture, Got, Local, Screen, View, draw_pointer, tray_picture};
use crate::host::displaymode::Mode;
use crate::host::input::{Button, Hands};
use crate::host::keymap::Key;
use crate::host::net::Card;
use crate::host::session::Sound;
use crate::host::{Hub, Look, Pick, Power, Tray};
use crate::log;
use crate::util::Locked;
use std::any::Any;
use std::collections::HashMap;
use std::os::fd::AsRawFd;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use x11rb::connection::Connection;
use x11rb::protocol::{damage::{self, ConnectionExt as _}, randr::{self, ConnectionExt as _}, shm::ConnectionExt as _, xfixes::ConnectionExt as _, xproto::{self, ConnectionExt as _}, xtest::ConnectionExt as _, Event};
use x11rb::rust_connection::RustConnection;

pub const NAME: &str = "linux";
pub const HAS_SOUND: bool = false;

pub fn prepare() {}
/// After a visit: gives the memory for its pictures back to the system. glibc keeps it otherwise.
pub fn tidy() { unsafe { libc::malloc_trim(0); } }
pub fn goodbye() {}
pub fn let_others_focus() {}
pub fn hurry_thread() {}
pub fn quiet_udp(_: &socket2::Socket) {}
fn home() -> PathBuf { std::env::home_dir().unwrap_or_else(|| "/tmp".into()) }
pub fn app_data() -> PathBuf { std::env::var_os("XDG_CONFIG_HOME").map(PathBuf::from).filter(|p| p.is_absolute()).unwrap_or_else(|| home().join(".config")) }
pub fn downloads() -> PathBuf {
    let dirs = std::fs::read_to_string(app_data().join("user-dirs.dirs")).unwrap_or_default();
    let set = dirs.lines().find_map(|l| l.trim().strip_prefix("XDG_DOWNLOAD_DIR=")).map(|v| v.trim_matches('"').replace("$HOME", &home().to_string_lossy()));
    set.map(PathBuf::from).filter(|p| p.is_absolute()).unwrap_or_else(|| home().join("Downloads"))
}
pub fn hostname() -> String { std::fs::read_to_string("/proc/sys/kernel/hostname").unwrap_or_default().trim().split('.').next().unwrap_or("").to_string() }
pub fn os_version() -> String { std::fs::read_to_string("/proc/sys/kernel/osrelease").unwrap_or_default().trim().to_string() }
/// An AppImage runs from a temporary place; its own file is the one to start again.
pub fn self_path() -> std::io::Result<PathBuf> { match std::env::var_os("APPIMAGE") { Some(p) => Ok(p.into()), None => std::env::current_exe() } }
pub fn is_installed() -> bool { !cfg!(debug_assertions) }
pub fn set_login_item(_: bool) -> Result<(), String> { Ok(()) }

pub fn cards() -> Vec<Card> {
    let mut macs = HashMap::new();
    if_addrs::get_if_addrs().unwrap_or_default().into_iter().filter_map(|i| {
        let if_addrs::IfAddr::V4(a) = i.addr else { return None };
        let mac = *macs.entry(i.name.clone()).or_insert_with(|| crate::host::net::parse_mac(&std::fs::read_to_string(format!("/sys/class/net/{}/address", i.name)).unwrap_or_default()));
        Some(Card { name: i.name, ip: a.ip, mask: a.netmask, mac })
    }).collect()
}

// ---------- how this computer is doing ----------
pub fn cpu_times() -> Option<(u64, u64)> {
    let s = std::fs::read_to_string("/proc/stat").ok()?;
    let n: Vec<u64> = s.lines().next()?.split_whitespace().skip(1).filter_map(|v| v.parse().ok()).collect();
    Some((*n.get(3)?, n.iter().take(8).sum()))
}
pub fn memory() -> (u64, u64) {
    let s = std::fs::read_to_string("/proc/meminfo").unwrap_or_default();
    let kb = |k: &str| s.lines().find_map(|l| l.strip_prefix(k)?.trim_start_matches(':').split_whitespace().next()?.parse::<u64>().ok()).unwrap_or(0) * 1024;
    let total = kb("MemTotal");
    (total.saturating_sub(kb("MemAvailable")), total)
}
pub fn disk_space() -> Option<(u64, u64)> {
    let path = std::ffi::CString::new(home().to_string_lossy().as_bytes()).ok()?;
    let mut s = std::mem::MaybeUninit::<libc::statvfs>::uninit();
    if unsafe { libc::statvfs(path.as_ptr(), s.as_mut_ptr()) } != 0 { return None }
    let s = unsafe { s.assume_init() };
    Some((s.f_bavail as u64 * s.f_frsize as u64, s.f_blocks as u64 * s.f_frsize as u64))
}
pub fn uptime() -> u64 { std::fs::read_to_string("/proc/uptime").ok().and_then(|s| s.split('.').next()?.parse().ok()).unwrap_or(0) }
pub fn local(ms: u64) -> Local {
    let t = (ms / 1000) as libc::time_t;
    let mut o = std::mem::MaybeUninit::<libc::tm>::zeroed();
    let o = unsafe { libc::localtime_r(&t, o.as_mut_ptr()); o.assume_init() };
    Local { year: o.tm_year + 1900, month: o.tm_mon as u32 + 1, day: o.tm_mday as u32, hour: o.tm_hour as u32, minute: o.tm_min as u32 }
}

// ---------- X11 ----------
type X = RustConnection;
fn e(e: impl std::fmt::Display) -> String { e.to_string() }
fn connect() -> Result<(X, xproto::Screen), String> {
    let (c, n) = x11rb::connect(None).map_err(|x| format!("there is no X11 screen here ({x})"))?;
    let s = c.setup().roots[n].clone();
    Ok((c, s))
}
pub fn screens() -> Vec<Screen> {
    let read = || -> Result<Vec<Screen>, String> {
        let (c, root) = connect()?;
        let _ = c.randr_query_version(1, 5).map_err(e)?.reply().map_err(e)?;
        let m = c.randr_get_monitors(root.root, true).map_err(e)?.reply().map_err(e)?;
        let mut out = vec![];
        for m in m.monitors {
            let name = c.get_atom_name(m.name).map_err(e)?.reply().map(|r| String::from_utf8_lossy(&r.name).into_owned()).unwrap_or_default();
            out.push(Screen { id: name.clone(), label: name, primary: m.primary, x: m.x.into(), y: m.y.into(), width: m.width.into(), height: m.height.into() });
        }
        if out.is_empty() { out.push(Screen { id: "screen".into(), label: String::new(), primary: true, x: 0, y: 0, width: root.width_in_pixels.into(), height: root.height_in_pixels.into() }) }
        if !out.iter().any(|s| s.primary) { out[0].primary = true }
        Ok(out)
    };
    read().unwrap_or_else(|e| { log!("Screens: {e}"); vec![] })
}
pub fn modes(_: &Screen) -> Option<Vec<Mode>> { None }
pub fn set_mode(_: &str, _: Mode) -> Result<(), String> { Err("Only on Windows.".into()) }
pub fn reset_mode(_: &str) -> Result<(), String> { Ok(()) }

struct Shm { c: X, root: u32, screen: Screen, seg: u32, mem: *mut u8, len: usize, damaged: bool, drawn: Option<(i32, i32, u32)>, pointer: (Vec<u32>, usize, i32, i32, u32), first: bool }
pub fn capture(s: &Screen) -> Result<Box<dyn Capture>, String> {
    let (c, root) = connect()?;
    c.shm_query_version().map_err(e)?.reply().map_err(|_| "this X server has no shared memory")?;
    c.xfixes_query_version(5, 0).map_err(e)?.reply().map_err(e)?;
    c.damage_query_version(1, 1).map_err(e)?.reply().map_err(|_| "this X server can't tell what changed")?;
    c.randr_select_input(root.root, randr::NotifyMask::SCREEN_CHANGE).map_err(e)?;
    let d = c.generate_id().map_err(e)?;
    c.damage_create(d, root.root, damage::ReportLevel::NON_EMPTY).map_err(e)?.check().map_err(e)?;
    c.xfixes_select_cursor_input(root.root, x11rb::protocol::xfixes::CursorNotifyMask::DISPLAY_CURSOR).map_err(e)?;
    let len = s.width as usize * s.height as usize * 4;
    let (seg, mem) = unsafe {
        let id = libc::shmget(libc::IPC_PRIVATE, len, libc::IPC_CREAT | 0o600);
        if id < 0 { return Err("there is no shared memory left".into()) }
        let mem = libc::shmat(id, std::ptr::null(), 0);
        let seg = c.generate_id().map_err(e)?;
        let ok = mem as isize != -1 && c.shm_attach(seg, id as u32, false).map_err(e)?.check().is_ok();
        libc::shmctl(id, libc::IPC_RMID, std::ptr::null_mut());      // gone once both sides let go
        if !ok { return Err("the X server can't use shared memory".into()) }
        (seg, mem.cast::<u8>())
    };
    let mut me = Shm { c, root: root.root, screen: s.clone(), seg, mem, len, damaged: true, drawn: None, pointer: (vec![], 0, 0, 0, 0), first: true };
    DAMAGE.with(|x| x.set(d));
    me.shape()?;
    Ok(Box::new(me))
}
thread_local! { static DAMAGE: std::cell::Cell<u32> = const { std::cell::Cell::new(0) } }
impl Shm {
    fn shape(&mut self) -> Result<(), String> {
        let i = self.c.xfixes_get_cursor_image().map_err(e)?.reply().map_err(e)?;
        self.pointer = (i.cursor_image, i.width as usize, i.xhot.into(), i.yhot.into(), i.cursor_serial);
        Ok(())
    }
    fn events(&mut self) -> Result<(), String> {
        while let Some(ev) = self.c.poll_for_event().map_err(e)? {
            match ev {
                Event::DamageNotify(_) => self.damaged = true,
                Event::XfixesCursorNotify(_) => self.shape()?,
                Event::RandrScreenChangeNotify(_) => return Err("the screen changed".into()),
                _ => {}
            }
        }
        Ok(())
    }
}
impl Capture for Shm {
    fn look(&mut self, wait: Duration) -> Result<Got, String> {
        let end = Instant::now() + wait;
        loop {
            self.events()?;
            let p = self.c.query_pointer(self.root).map_err(e)?.reply().map_err(e)?;
            let at = Some((p.root_x as i32 - self.screen.x, p.root_y as i32 - self.screen.y, self.pointer.4));
            if self.damaged || at != self.drawn {
                self.damaged = false;
                self.c.damage_subtract(DAMAGE.with(|d| d.get()), x11rb::NONE, x11rb::NONE).map_err(e)?;
                let s = &self.screen;
                let r = self.c.shm_get_image(self.root, s.x as i16, s.y as i16, s.width as u16, s.height as u16, !0, xproto::ImageFormat::Z_PIXMAP.into(), self.seg, 0).map_err(e)?.reply().map_err(e)?;
                if self.first { self.first = false; if r.depth < 24 || r.size as usize != self.len { return Err("this screen's colours can't be read".into()) } }
                self.drawn = at;
                let (px, w, hx, hy, _) = &self.pointer;
                let to = unsafe { std::slice::from_raw_parts_mut(self.mem, self.len) };
                draw_pointer(to, s.width as usize * 4, (s.width, s.height), (p.root_x as i32 - s.x - hx, p.root_y as i32 - s.y - hy), px, *w);
                return Ok(Got::New);
            }
            let left = end.saturating_duration_since(Instant::now());
            if left.is_zero() { return Ok(Got::Same) }
            // Woken by a change on the screen; the pointer is looked at every few milliseconds.
            let mut fd = libc::pollfd { fd: self.c.stream().as_raw_fd(), events: libc::POLLIN, revents: 0 };
            unsafe { libc::poll(&mut fd, 1, left.as_millis().clamp(1, 8) as i32) };
        }
    }
    fn view(&self) -> View<'_> { View { data: unsafe { std::slice::from_raw_parts(self.mem, self.len) }, stride: self.screen.width as usize * 4, width: self.screen.width, height: self.screen.height } }
}
impl Drop for Shm { fn drop(&mut self) { let _ = self.c.shm_detach(self.seg); let _ = self.c.flush(); unsafe { libc::shmdt(self.mem.cast()) }; } }

// ---------- mouse and keyboard ----------
/// Linux's own numbers for the keys (evdev); X11 counts 8 further.
fn keycode(k: Key) -> Option<u8> {
    let n: u8 = match k {
        "Escape" => 1, "Minus" => 12, "Equal" => 13, "Backspace" => 14, "Tab" => 15, "BracketLeft" => 26, "BracketRight" => 27, "Enter" => 28, "ControlLeft" => 29, "Semicolon" => 39, "Quote" => 40, "Backquote" => 41,
        "ShiftLeft" => 42, "Backslash" => 43, "Comma" => 51, "Period" => 52, "Slash" => 53, "ShiftRight" => 54, "NumpadMultiply" => 55, "AltLeft" => 56, "Space" => 57, "CapsLock" => 58, "NumLock" => 69, "ScrollLock" => 70,
        "Numpad7" => 71, "Numpad8" => 72, "Numpad9" => 73, "NumpadSubtract" => 74, "Numpad4" => 75, "Numpad5" => 76, "Numpad6" => 77, "NumpadAdd" => 78, "Numpad1" => 79, "Numpad2" => 80, "Numpad3" => 81, "Numpad0" => 82, "NumpadDecimal" => 83,
        "IntlBackslash" => 86, "F11" => 87, "F12" => 88, "NumpadEnter" => 96, "ControlRight" => 97, "NumpadDivide" => 98, "PrintScreen" => 99, "AltRight" => 100, "Home" => 102, "ArrowUp" => 103, "PageUp" => 104, "ArrowLeft" => 105,
        "ArrowRight" => 106, "End" => 107, "ArrowDown" => 108, "PageDown" => 109, "Insert" => 110, "Delete" => 111, "AudioVolumeMute" => 113, "AudioVolumeDown" => 114, "AudioVolumeUp" => 115, "Pause" => 119, "MetaLeft" => 125, "MetaRight" => 126,
        "ContextMenu" => 127, "MediaTrackNext" => 163, "MediaPlayPause" => 164, "MediaTrackPrevious" => 165, "MediaStop" => 166,
        _ => {
            if let Some(d) = k.strip_prefix("Digit") { match d.parse::<u8>().ok()? { 0 => 11, n => n + 1 } }
            else if let Some(l) = k.strip_prefix("Key") {
                let c = l.bytes().next()?;
                let row = |s: &str, from: u8| s.bytes().position(|b| b == c).map(|i| from + i as u8);
                row("QWERTYUIOP", 16).or(row("ASDFGHJKL", 30)).or(row("ZXCVBNM", 44))?
            } else { match k.strip_prefix('F')?.parse::<u8>().ok()? { n @ 1..=10 => 58 + n, n @ 13..=24 => 170 + n, _ => return None } }
        }
    };
    Some(n + 8)
}
struct XHands { c: X, root: u32, map: Vec<u32>, per: usize, first: u8, spare: Vec<u8>, next: usize, shift: u8 }
pub fn hands() -> Result<Box<dyn Hands>, String> {
    let (c, root) = connect()?;
    c.xtest_get_version(2, 2).map_err(e)?.reply().map_err(|_| "this X server doesn't let programs press keys")?;
    let (first, last) = (c.setup().min_keycode, c.setup().max_keycode);
    let r = c.get_keyboard_mapping(first, last - first + 1).map_err(e)?.reply().map_err(e)?;
    let per = r.keysyms_per_keycode as usize;
    let spare = r.keysyms.chunks(per).enumerate().filter(|(_, k)| k.iter().all(|s| *s == 0)).map(|(i, _)| first + i as u8).filter(|k| *k > 100).collect();
    Ok(Box::new(XHands { c, root: root.root, map: r.keysyms, per, first, spare, next: 0, shift: 42 + 8 }))
}
impl XHands {
    fn fake(&self, kind: u8, detail: u8, x: i16, y: i16) { let _ = self.c.xtest_fake_input(kind, detail, 0, self.root, x, y, 0); }
    fn stroke(&self, code: u8, shift: bool) {
        if shift { self.fake(xproto::KEY_PRESS_EVENT, self.shift, 0, 0) }
        self.fake(xproto::KEY_PRESS_EVENT, code, 0, 0);
        self.fake(xproto::KEY_RELEASE_EVENT, code, 0, 0);
        if shift { self.fake(xproto::KEY_RELEASE_EVENT, self.shift, 0, 0) }
    }
    // Which key makes this character, and whether Shift is needed.
    fn find(&self, sym: u32) -> Option<(u8, bool)> {
        self.map.chunks(self.per).enumerate().find_map(|(i, k)| match k { [a, ..] if *a == sym => Some((self.first + i as u8, false)), [_, b, ..] if *b == sym => Some((self.first + i as u8, true)), _ => None })
    }
}
impl Hands for XHands {
    fn move_to(&mut self, x: i32, y: i32) { self.fake(xproto::MOTION_NOTIFY_EVENT, 0, x as i16, y as i16); let _ = self.c.flush(); }
    fn button(&mut self, b: Button, down: bool) {
        self.fake(if down { xproto::BUTTON_PRESS_EVENT } else { xproto::BUTTON_RELEASE_EVENT }, match b { Button::Left => 1, Button::Middle => 2, Button::Right => 3 }, 0, 0);
        let _ = self.c.flush();
    }
    fn scroll(&mut self, dx: i32, dy: i32) {
        for (n, back, on) in [(dy, 4, 5), (dx, 6, 7)] {
            let b = if n < 0 { back } else { on };
            for _ in 0..n.abs() { self.fake(xproto::BUTTON_PRESS_EVENT, b, 0, 0); self.fake(xproto::BUTTON_RELEASE_EVENT, b, 0, 0) }
        }
        let _ = self.c.flush();
    }
    fn key(&mut self, k: Key, down: bool) -> bool {
        let Some(code) = keycode(k) else { return false };
        self.fake(if down { xproto::KEY_PRESS_EVENT } else { xproto::KEY_RELEASE_EVENT }, code, 0, 0);
        let _ = self.c.flush();
        true
    }
    // Characters the keyboard doesn't have are put on unused keys for a moment.
    fn text(&mut self, text: &str) {
        let all: Vec<char> = text.chars().collect();
        for part in all.chunks(self.spare.len().clamp(1, 12)) {
            let mut keys = vec![];
            let mut fresh: Vec<(u32, u8)> = vec![];
            for c in part {
                let cp = *c as u32;
                let sym = if (0x20..0x7f).contains(&cp) || (0xa0..0x100).contains(&cp) { cp } else { 0x0100_0000 | cp };
                if let Some(k) = self.find(sym) { keys.push(k); continue }
                if self.spare.is_empty() { continue }
                let code = fresh.iter().find(|f| f.0 == sym).map(|f| f.1).unwrap_or_else(|| {
                    let code = self.spare[self.next % self.spare.len()];
                    self.next += 1;
                    let _ = self.c.change_keyboard_mapping(1, code, 2, &[sym, sym]);
                    let i = (code - self.first) as usize * self.per;
                    self.map[i..i + self.per].fill(0);
                    fresh.push((sym, code));
                    code
                });
                keys.push((code, false));
            }
            if !fresh.is_empty() {
                let _ = self.c.get_input_focus().map(|r| r.reply());
                std::thread::sleep(Duration::from_millis(40));        // programs hear about the new keys first
            }
            for (code, shift) in keys { self.stroke(code, shift) }
            let _ = self.c.flush();
            if !fresh.is_empty() { std::thread::sleep(Duration::from_millis(40)) }
        }
    }
}
pub fn clipboard_stamp() -> Option<u32> { None }
pub fn listen(_: tokio::sync::mpsc::Sender<Sound>) -> Result<Box<dyn Any + Send>, String> { Err("not on Linux yet".into()) }

// ---------- the desktop ----------
fn quietly(program: &str, args: &[&str]) {
    match Command::new(program).args(args).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn() {
        Ok(mut c) => { std::thread::spawn(move || { let _ = c.wait(); }); }
        Err(e) => log!("{program}: {e}"),
    }
}
pub fn lock_screen() { quietly("loginctl", &["lock-session"]) }
pub fn open_url(url: &str) { if url.starts_with("https://") { quietly("xdg-open", &[url]) } }
pub fn open_folder(p: &Path) { quietly("xdg-open", &[&p.to_string_lossy()]) }
pub fn pick_files(device: &str) -> Option<Vec<PathBuf>> { Some(rfd::FileDialog::new().set_title(format!("Send files to {device}")).set_directory(home()).pick_files().unwrap_or_default()) }
/// `show`: a file to show when the message is clicked; otherwise Ghost's window opens.
pub fn notify(title: &str, body: &str, show: Option<&Path>) {
    let (title, body, folder) = (title.to_string(), body.to_string(), show.and_then(Path::parent).map(Path::to_path_buf));
    std::thread::spawn(move || {
        let sent = notify_rust::Notification::new().appname("Ghost").summary(&title).body(&body).icon("ghost").action("default", "Open").show();
        if let Ok(h) = sent { h.wait_for_action(|a| if a == "default" { match &folder { Some(d) => open_folder(d), None => { let _ = super::start_self(&[]); } } }) }
    });
}

static AWAKE: Mutex<Option<zbus::zvariant::OwnedFd>> = Mutex::new(None);
pub fn keep_awake(system: bool, screen: bool) {
    std::thread::spawn(move || {
        let mut held = AWAKE.get();
        if !system && !screen { *held = None; return }
        if held.is_some() { return }
        let ask = || -> zbus::Result<zbus::zvariant::OwnedFd> {
            let c = zbus::blocking::Connection::system()?;
            c.call_method(Some("org.freedesktop.login1"), "/org/freedesktop/login1", Some("org.freedesktop.login1.Manager"), "Inhibit", &("idle:sleep", "Ghost", "Sharing this computer", "block"))?.body().deserialize()
        };
        *held = ask().ok();
    });
}

/// Linux has no one keeper for secrets: the file they are in is readable by this account only.
/// Only Windows lets a program have the keys it keeps for itself.
pub const CATCHES_KEYS: bool = false;
pub fn catch_keys(_: Option<&eframe::egui::Context>) {}
pub fn caught_keys() -> Vec<(&'static str, bool)> { vec![] }
/// Playing the other computer's sound here isn't built for Linux yet.
pub const HAS_SPEAKER: bool = false;
pub fn speaker() -> Option<std::sync::mpsc::Sender<Vec<f32>>> { None }
pub fn protect(secret: &[u8]) -> Option<Vec<u8>> { Some(secret.to_vec()) }
pub fn unprotect(kept: &[u8]) -> Option<Vec<u8>> { Some(kept.to_vec()) }
pub fn reduced_motion() -> bool {
    Command::new("gsettings").args(["get", "org.gnome.desktop.interface", "enable-animations"]).output().is_ok_and(|o| o.stdout.starts_with(b"false"))
}

struct Icon { hub: Arc<Hub>, t: Tray }
impl ksni::Tray for Icon {
    fn id(&self) -> String { "ghost".into() }
    fn title(&self) -> String { format!("Ghost: {}", self.t.title) }
    fn tool_tip(&self) -> ksni::ToolTip { ksni::ToolTip { title: self.title(), ..Default::default() } }
    fn activate(&mut self, _: i32, _: i32, _: Option<String>) { self.hub.picked(Pick::Open) }
    fn icon_pixmap(&self) -> Vec<ksni::Icon> {
        let look: Look = self.t.look;
        let (w, h, mut px) = tray_picture(look);
        for p in px.chunks_exact_mut(4) { p.rotate_right(1) }      // alpha first
        vec![ksni::Icon { width: w as i32, height: h as i32, data: px }]
    }
    fn menu(&self) -> Vec<ksni::MenuItem<Self>> {
        let mut m = vec![ksni::menu::StandardItem { label: self.t.title.clone(), enabled: false, ..Default::default() }.into(), ksni::MenuItem::Separator];
        m.extend(self.t.menu().into_iter().map(|i| match i {
            None => ksni::MenuItem::Separator,
            Some((label, pick)) => ksni::menu::StandardItem { label, activate: Box::new(move |me: &mut Self, _| me.hub.picked(pick)), ..Default::default() }.into(),
        }));
        m
    }
}
pub fn main_loop(hub: &Arc<Hub>) {
    use ksni::blocking::TrayMethods;
    let h = hub.clone();
    std::thread::spawn(move || if watch_sleep(&h).is_err() { log!("This system doesn't say when it goes to sleep") });
    let h = hub.clone();
    std::thread::spawn(move || if let Err(e) = watch_screens(&h) { log!("Screen changes can't be noticed here: {e}") });
    let icon = if crate::util::testing() { None } else { Icon { hub: hub.clone(), t: hub.tray() }.spawn().map_err(|e| log!("No icon by the clock: {e}")).ok() };
    let mut rx = hub.watch();
    let mut shown = None;
    while hub.wait_changed(&mut rx) {
        let t = hub.tray();
        if shown.as_ref() != Some(&t) && let Some(i) = &icon { i.update(|i: &mut Icon| i.t = t.clone()); }
        shown = Some(t);
    }
}
fn watch_sleep(hub: &Arc<Hub>) -> zbus::Result<()> {
    let c = zbus::blocking::Connection::system()?;
    let p = zbus::blocking::Proxy::new(&c, "org.freedesktop.login1", "/org/freedesktop/login1", "org.freedesktop.login1.Manager")?;
    for m in p.receive_signal("PrepareForSleep")? { hub.power(if m.body().deserialize::<bool>()? { Power::Sleep } else { Power::Awake }) }
    Ok(())
}
fn watch_screens(hub: &Arc<Hub>) -> Result<(), String> {
    let (c, root) = connect()?;
    c.randr_select_input(root.root, randr::NotifyMask::SCREEN_CHANGE).map_err(e)?;
    c.flush().map_err(e)?;
    loop { if let Event::RandrScreenChangeNotify(_) = c.wait_for_event().map_err(e)? { hub.displays_changed() } }
}
