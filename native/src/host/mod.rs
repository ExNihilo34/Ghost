//! Ghost on the computer being controlled. Works without any window: the web page for your
//! devices, the PIN check, the live link, the tray icon and updates all live here.
pub mod clip;
pub mod displaymode;
pub mod guard;
pub mod input;
pub mod keymap;
pub mod link;
pub mod net;
pub mod picture;
pub mod screens;
pub mod session;
pub mod settings;
pub mod tailscale;
pub mod transfers;
pub mod updater;
pub mod web;

use crate::log;
use crate::platform;
use crate::util::{self, Locked, VERSION, now_ms};
use guard::{Alarm, Guard};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use session::Tell;
use settings::{Store, Visit};
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering::SeqCst};
use std::sync::{Arc, Mutex, OnceLock, Weak};
use std::time::Duration;
use tokio::sync::{mpsc, watch};
use web::Out;

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Device { pub name: String, pub kind: String, pub browser: String, pub address: String }

/// The connected device.
struct Live { id: String, device: Device, since: u64, stats: Value, out: mpsc::UnboundedSender<Out>, tell: mpsc::UnboundedSender<Tell> }

#[derive(Default)]
struct State {
    want_sharing: bool,       // the owner wants this computer shared
    ready: bool,              // the page is up and the screen can be read
    server_error: Option<String>,
    trouble: Option<String>,  // mouse and keyboard can't be used here
    live: Option<Live>,
    locked: bool,             // the lock screen is showing
    away: Option<&'static str>,
    tailscale: tailscale::State,
    job: Option<tailscale::Job>,
}

pub struct Hub {
    pub port: u16,
    pub store: Mutex<Store>,
    pub guard: Arc<Guard>,
    pub input: input::Input,
    pub clip: clip::Clip,
    pub screens: screens::Screens,
    pub updater: OnceLock<Arc<updater::Updater>>,
    pub link: link::Link,
    state: Mutex<State>,
    health: Mutex<platform::Health>,
    changed: watch::Sender<u64>,
    sessions: AtomicU64,
    quitting: AtomicBool,
    runtime: tokio::runtime::Handle,
}

struct Desk(Arc<OnceLock<Weak<Hub>>>);
impl Desk { fn hub(&self) -> Option<Arc<Hub>> { self.0.get()?.upgrade() } }
impl input::World for Desk {
    fn point(&self, nx: f64, ny: f64) -> (i32, i32) { self.hub().map_or((0, 0), |h| h.screens.point(nx, ny)) }
    fn set_clipboard(&self, text: String) { if let Some(h) = self.hub() { h.clip.write(text) } }
    fn copied(&self) { if let Some(h) = self.hub() { h.clip.hurry() } }
}
struct NoHands;
impl input::Hands for NoHands {
    fn move_to(&mut self, _: i32, _: i32) {}
    fn button(&mut self, _: input::Button, _: bool) {}
    fn scroll(&mut self, _: i32, _: i32) {}
    fn key(&mut self, _: keymap::Key, _: bool) -> bool { true }
    fn text(&mut self, _: &str) {}
}

impl Hub {
    pub fn new(port: u16, store: Store, runtime: tokio::runtime::Handle) -> Arc<Self> {
        let me: Arc<OnceLock<Weak<Hub>>> = Arc::default();
        let (hands, trouble) = match platform::hands() {
            Ok(h) => (h, None),
            Err(e) => { log!("Mouse and keyboard control isn't available: {e}"); (Box::new(NoHands) as Box<dyn input::Hands>, Some(e)) }
        };
        #[cfg(target_os = "macos")]
        let trouble = trouble.or_else(platform::trouble);
        let alarm = Desk(me.clone());
        let guard = Guard::new(move |a, address| if let Some(h) = alarm.hub() { h.alarm(a, address) });
        let copied = Desk(me.clone());
        let hub = Arc::new(Hub {
            port, store: Mutex::new(store), guard: Arc::new(guard), input: input::Input::new(hands, Arc::new(Desk(me.clone()))),
            clip: clip::Clip::new(move |text| if let Some(h) = copied.hub() { h.tell_live(Tell::Clipboard(text)) }),
            screens: screens::Screens::new(), updater: OnceLock::new(), link: link::Link::default(), state: Mutex::new(State { trouble, ..Default::default() }),
            health: Mutex::default(), changed: watch::channel(0).0, sessions: AtomicU64::new(0), quitting: AtomicBool::new(false), runtime,
        });
        let _ = me.set(Arc::downgrade(&hub));
        hub
    }

    // ---------- what others see ----------
    /// Something changed that a window or the tray shows.
    pub fn changed(&self) { self.changed.send_modify(|n| *n += 1) }
    pub fn watch(&self) -> watch::Receiver<u64> { self.changed.subscribe() }
    /// Waits for the next change, for threads that aren't tasks.
    pub fn wait_changed(&self, rx: &mut watch::Receiver<u64>) -> bool { self.runtime.block_on(rx.changed()).is_ok() }

    /// What the computer list on your devices shows. Readable by any page, so nothing private goes in here.
    pub fn public_info(&self) -> Value {
        let s = self.state.get();
        json!({"app": "ghost", "version": VERSION, "name": self.store.get().name(), "platform": platform::NAME, "sharing": s.want_sharing && s.ready, "busy": s.live.is_some()})
    }
    /// What the connected device should know about this computer right now.
    pub fn host_state(&self) -> Value {
        let s = self.state.get();
        let mut v = json!({"type": "host-state", "locked": s.locked, "away": s.away, "input": s.trouble.is_none()});
        if let Some(t) = &s.trouble {
            let steps = if cfg!(target_os = "macos") { json!([t]) } else { json!(["Restart Ghost on that computer.", "If it stays like this, restart the computer."]) };
            v["guide"] = json!({"title": "Mouse and keyboard aren’t available", "steps": steps});
        }
        v
    }
    /// Something the system doesn't allow (yet), or allows now.
    #[cfg(target_os = "macos")]
    pub fn set_trouble(&self, t: Option<String>) {
        self.state.get().trouble = t;
        self.tell_live(Tell::HostState);
        self.changed();
    }
    pub fn health(&self) -> Value { self.health.get().read() }
    /// Everything the window shows.
    pub fn snapshot(&self) -> Value {
        let s = self.state.get();
        let store = self.store.get();
        json!({
            "version": VERSION, "platform": platform::NAME, "canShareSound": platform::HAS_SOUND, "port": self.port, "name": store.name(), "hasPin": store.has_pin(), "prefs": store.switches(),
            "update": self.updater.get().map(|u| u.state()), "serverError": s.server_error, "trouble": s.trouble, "wantSharing": s.want_sharing, "sharing": s.want_sharing && s.ready, "locked": s.locked, "recent": store.recent(),
            "session": s.live.as_ref().map(|l| json!({"device": l.device, "since": l.since, "stats": l.stats})), "addresses": net::addresses(&platform::cards(), self.port),
            "tailscale": s.tailscale, "job": s.job,
            "news": match store.text("newsSince") { "" => Value::Null, from => { let (list, more) = updater::news(from); if list.is_empty() { Value::Null } else { json!({"list": list, "more": more}) } } },
        })
    }
    pub fn tray(&self) -> Tray {
        let s = self.state.get();
        let device = s.live.as_ref().map(|l| l.device.name.clone());
        let has_pin = self.store.get().has_pin();
        let title = if s.server_error.is_some() || s.trouble.is_some() { "Ghost needs attention".into() }
            else if let Some(d) = &device { format!("{d} is connected") }
            else if s.want_sharing { if s.ready { if cfg!(target_os = "macos") { "Sharing this Mac" } else { "Sharing this PC" } } else { "Starting…" }.into() }
            else if has_pin { "Sharing paused".into() } else { "Set a PIN to start sharing".into() };
        let look = if device.is_some() { Look::Live } else if s.want_sharing && s.ready { Look::On } else { Look::Off };
        Tray { title, look, device, can_share: has_pin && s.server_error.is_none(), want_sharing: s.want_sharing, update: self.updater.get().map(|u| u.state()).filter(|u| u.phase == "ready").and_then(|u| u.latest) }
    }

    // ---------- the connected device ----------
    fn tell_live(&self, t: Tell) { if let Some(l) = &self.state.get().live { let _ = l.tell.send(t); } }
    pub fn tell(&self, id: &str, t: Tell) { if let Some(l) = self.state.get().live.as_ref().filter(|l| l.id == id) { let _ = l.tell.send(t); } }
    pub fn stats(&self, id: &str, f: impl FnOnce(&mut Value)) -> Value {
        let mut s = self.state.get();
        let Some(l) = s.live.as_mut().filter(|l| l.id == id) else { return json!({}) };
        f(&mut l.stats);
        let v = l.stats.clone();
        drop(s);
        self.changed();
        v
    }

    /// A device with the right PIN wants in. One at a time: the newest takes over.
    /// → its session's id, or None when sharing is paused.
    pub fn join(self: &Arc<Self>, device: Device, quality: String, sound: bool, out: &mpsc::UnboundedSender<Out>, pin_hash: &str) -> Option<String> {
        if !self.state.get().want_sharing || !self.state.get().ready { return None }
        self.kick(None, "replaced", &format!("{} took over this computer.", device.name));
        let id = format!("{:x}-{}", now_ms(), self.sessions.fetch_add(1, SeqCst) + 1);
        let (tell, tells) = mpsc::unbounded_channel();
        let since = now_ms();
        let update = self.updater.get().map(|u| u.state()).filter(|u| u.phase == "ready").and_then(|u| u.latest);
        let _ = out.send(Out::Json(json!({"type": "auth-ok", "sessionId": id, "name": self.store.get().name(), "version": VERSION, "platform": platform::NAME, "update": update, "macs": net::local_macs(&platform::cards())})));
        self.state.get().live = Some(Live { id: id.clone(), device: device.clone(), since, stats: json!({}), out: out.clone(), tell });
        self.runtime.spawn(session::run(self.clone(), session::Start { id: id.clone(), device: device.clone(), quality, sound, out: out.clone() }, tells));

        log!("Connected: {} {} from {}", device.name, device.browser, device.address);
        self.store.get().remember(Visit { name: device.name.clone(), kind: device.kind.clone(), address: device.address.clone(), at: since, until: 0 }, false);
        let (tell_owner, share_clip) = { let s = self.store.get(); (s.is("notifyOnConnect"), s.is("clipboardSync")) };
        if tell_owner { platform::notify(&format!("{} connected", device.name), &format!("{} can now see and control this {}. Open Ghost to disconnect it.", device.name, if cfg!(target_os = "macos") { "Mac" } else { "PC" }), None) }
        if share_clip { self.clip.start() }
        self.keep_awake();
        self.changed();
        // The PIN was changed while this device's one was being checked. (A change after this line ends the
        // session by itself, because it is already the live one.)
        if self.store.get().pin_hash() != pin_hash { self.kick(Some(&id), "host", "The PIN on that computer was changed.") }
        Some(id)
    }

    /// The device left, or was asked to.
    pub fn leave(self: &Arc<Self>, id: &str) {
        let gone = { let mut s = self.state.get(); if s.live.as_ref().is_some_and(|l| l.id == id) { s.live.take() } else { None } };
        let Some(l) = gone else { return };
        log!("Disconnected: {}", l.device.name);
        self.store.get().remember(Visit { name: l.device.name, kind: l.device.kind, address: l.device.address, at: l.since, until: 0 }, true);
        self.input.release_all();
        self.clip.stop();
        // A device that takes over keeps the screen as it is; Windows takes a second to change it.
        let me = self.clone();
        std::thread::spawn(move || { std::thread::sleep(Duration::from_millis(1500)); if me.state.get().live.is_none() { me.screens.restore(); platform::tidy() } });
        self.keep_awake();
        self.changed();
    }

    /// Ends the session (of this id, or whichever there is) and says why.
    pub fn kick(self: &Arc<Self>, id: Option<&str>, reason: &str, message: &str) {
        let live = self.state.get().live.as_ref().filter(|l| id.is_none_or(|i| i == l.id)).map(|l| (l.id.clone(), l.out.clone()));
        let Some((id, out)) = live else { return };
        let _ = out.send(Out::Json(json!({"type": "kicked", "reason": reason, "message": message})));
        let _ = out.send(Out::Close(1000, ""));
        self.leave(&id);
    }
    pub fn busy(&self) -> bool { self.state.get().live.is_some() }

    // ---------- what the owner can do ----------
    pub fn set_sharing(self: &Arc<Self>, on: bool) {
        if !on { self.kick(None, "paused", "Sharing was paused on that computer.") }
        let has_pin = self.store.get().has_pin();
        { let mut s = self.state.get(); s.want_sharing = on && has_pin && s.server_error.is_none(); }
        self.keep_awake();
        self.changed();
    }
    pub fn set_pin(self: &Arc<Self>, pin: &str) -> Result<(), String> {
        if let Some(p) = settings::pin_problem(pin) { return Err(p.into()) }
        let hash = settings::hash_pin(pin.trim());
        let saved = self.store.get().set_pin_hash(hash);
        log!("PIN changed");
        self.kick(None, "host", "The PIN on that computer was changed.");
        if !self.state.get().want_sharing && self.store.get().is("autoShare") { self.set_sharing(true) }
        self.changed();
        saved
    }
    pub fn save(self: &Arc<Self>, patch: &Value) -> bool {
        let before = { let s = self.store.get(); (s.name(), s.switches()) };
        let ok = self.store.get().save(patch);
        let after = { let s = self.store.get(); (s.name(), s.switches()) };
        let differs = |k: &str| before.1[k] != after.1[k];
        if differs("startAtLogin") { self.apply_login_item() }
        if differs("keepAwake") { self.keep_awake() }
        if before.0 != after.0 || differs("clipboardSync") { self.tell_live(Tell::Info) }
        if differs("clipboardSync") && self.busy() { if after.1["clipboardSync"] == true { self.clip.start() } else { self.clip.stop() } }
        self.changed();
        ok
    }
    pub fn apply_login_item(&self) {
        if util::testing() { return }
        if let Err(e) = platform::set_login_item(self.store.get().is("startAtLogin")) { log!("Login item: {e}") }
    }
    fn keep_awake(&self) {
        let (want, live) = { let s = self.state.get(); (s.want_sharing, s.live.is_some()) };
        // While someone is connected, keep the screen on too, so the picture never freezes.
        platform::keep_awake(want && self.store.get().is("keepAwake"), live);
    }
    /// A picture from the device goes on the clipboard and is pasted.
    pub fn paste_picture(&self, data: &[u8]) -> Result<(), String> {
        self.clip.write_picture(data)?;
        self.input.push(json!({"type": "paste"}));
        Ok(())
    }
    pub fn received(&self, name: &str, path: &Path, from: &str) {
        platform::notify(&format!("Received {name}"), &format!("Saved in Downloads › Ghost, from {from}."), Some(path));
    }
    fn alarm(&self, a: Alarm, address: &str) {
        match a {
            Alarm::Locked => {
                log!("Too many wrong PINs from {address}: locked out for 15 minutes");
                platform::notify("Someone typed 5 wrong PINs", &format!("The device at {address} is locked out for 15 minutes. If that wasn’t you, choose a longer PIN."), None);
            }
            Alarm::Paused => {
                log!("Many wrong PINs from several devices: pausing PIN checks for 5 minutes");
                platform::notify("Many wrong PINs", "Several devices are guessing the PIN. Ghost refuses everyone for 5 minutes. If that wasn’t you, choose a longer PIN.", None);
            }
        }
    }

    // ---------- the system says ----------
    pub fn power(&self, p: Power) {
        if matches!(p, Power::Locked | Power::Sleep | Power::Shutdown) { self.input.release_all() }
        {
            let mut s = self.state.get();
            match p {
                Power::Locked => s.locked = true,
                Power::Unlocked => s.locked = false,
                Power::Sleep => s.away = Some("sleep"),
                Power::Shutdown => s.away = Some("shutdown"),
                Power::Awake => s.away = None,
            }
        }
        match p { Power::Sleep => log!("This computer is going to sleep"), Power::Shutdown => log!("This computer is shutting down"), Power::Awake => log!("This computer woke up"), _ => {} }
        self.tell_live(Tell::HostState);
        self.changed();
    }
    pub fn displays_changed(&self) {
        self.screens.refresh();
        self.tell_live(Tell::Displays);
    }

    // ---------- Tailscale ----------
    pub async fn refresh_tailscale(self: &Arc<Self>) {
        let t = tailscale::state(self.port).await;
        self.state.get().tailscale = t;
        self.changed();
    }
    fn set_job(&self, j: Option<tailscale::Job>) { self.state.get().job = j; self.changed(); }
    pub async fn tailscale(self: &Arc<Self>, action: &str) {
        match action {
            "enable" => {
                let me = self.clone();
                let end = tailscale::enable(self.port, move |j| {
                    if let Some(u) = j.enable_url.as_deref().filter(|_| j.phase == "needs-approval") { platform::open_url(u) }
                    me.set_job(Some(j));
                }).await;
                self.set_job(end.err().map(|e| tailscale::Job { phase: "error".into(), error: Some(e), enable_url: None }));
            }
            "disable" => { let e = tailscale::disable(self.port).await.err(); self.set_job(e.map(|e| tailscale::Job { phase: "error".into(), error: Some(e), enable_url: None })) }
            _ => {}
        }
        self.refresh_tailscale().await;
    }

    pub fn wake(&self, mac: [u8; 6]) {
        self.runtime.spawn_blocking(move || match net::wake(mac, &platform::cards()) { Ok(_) => log!("Sent a wake-up packet to {}", net::show_mac(&mac)), Err(e) => log!("Wake-up failed: {e}") });
    }

    /// Closing Ghost: nothing stays pressed, and the screen gets its size back.
    pub fn quit(self: &Arc<Self>) {
        if self.quitting.swap(true, SeqCst) { return }
        let me = self.clone();
        std::thread::spawn(move || {
            me.kick(None, "host", "Ghost was closed on that computer.");
            me.link.close();
            me.input.release_all();
            me.input.settle(Duration::from_secs(1));
            me.screens.restore();
            platform::keep_awake(false, false);
            platform::goodbye();
            std::thread::sleep(Duration::from_millis(150));      // the last messages leave
            log!("Ghost closed");
            std::process::exit(0);
        });
        // Whatever hangs, closing doesn't.
        std::thread::spawn(|| { std::thread::sleep(Duration::from_secs(5)); std::process::exit(0) });
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
#[cfg_attr(target_os = "linux", allow(dead_code))]
pub enum Power { Locked, Unlocked, Sleep, Shutdown, Awake }
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Look { Off, On, Live }
/// What the icon by the clock shows.
#[derive(Clone, Debug, PartialEq)]
pub struct Tray { pub title: String, pub look: Look, pub device: Option<String>, pub can_share: bool, pub want_sharing: bool, pub update: Option<String> }
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Pick { Open, Pause, Resume, Update, Disconnect, Release, Quit }
impl Tray {
    /// The menu, top to bottom; None is a line between groups.
    pub fn menu(&self) -> Vec<Option<(String, Pick)>> {
        let mut m = vec![Some(("Open Ghost".to_string(), Pick::Open))];
        if self.can_share { m.push(Some(if self.want_sharing { ("Pause sharing".into(), Pick::Pause) } else { ("Resume sharing".into(), Pick::Resume) })) }
        if let Some(v) = &self.update { m.push(Some((format!("Update to Ghost {v} now"), Pick::Update))) }
        if let Some(d) = &self.device { m.push(Some((format!("Disconnect {d}"), Pick::Disconnect))) }
        m.push(Some(("Release stuck keys and mouse".into(), Pick::Release)));
        m.push(None);
        m.push(Some(("Quit Ghost".into(), Pick::Quit)));
        m
    }
}
impl Hub {
    pub fn picked(self: &Arc<Self>, p: Pick) {
        match p {
            Pick::Open => self.link.open_window(),
            Pick::Pause => self.set_sharing(false),
            Pick::Resume => self.set_sharing(true),
            Pick::Update => { if let Some(u) = self.updater.get() { u.install("asked for"); } }
            Pick::Disconnect => self.kick(None, "host", "That computer ended the session."),
            Pick::Release => self.input.release_all(),
            Pick::Quit => self.quit(),
        }
    }
}

/// Runs Ghost until it is told to quit. `hidden`: started by the computer itself, so no window.
pub fn run(hidden: bool) {
    let dir = util::data_dir();
    let _ = std::fs::create_dir_all(&dir);
    // One Ghost at a time. The lock goes away with the program, however it ends.
    let lock = std::fs::File::options().create(true).truncate(false).write(true).open(dir.join("ghost.lock"));
    let lock = match lock { Ok(f) => match f.try_lock() { Ok(()) => Some(f), Err(std::fs::TryLockError::WouldBlock) => return, Err(_) => None }, Err(_) => None };
    util::log_panics();
    let mut store = Store::new(&platform::hostname());
    let loaded = store.load();
    log!("Ghost {VERSION} starting ({} {}{}){}", platform::NAME, platform::os_version(), if hidden { ", hidden" } else { "" }, if loaded.first_run { ", first run" } else { "" });
    str0m::crypto::from_feature_flags().install_process_default();
    let rt = tokio::runtime::Builder::new_multi_thread().worker_threads(3).enable_all().build().expect("a runtime");
    let port = std::env::var("GHOST_PORT").ok().and_then(|p| p.parse().ok()).unwrap_or(3000);
    let hub = Hub::new(port, store, rt.handle().clone());

    match rt.block_on(web::start(hub.clone())) {
        Ok(()) => log!("Ghost server listening on port {port}"),
        Err(e) => {
            let text = if e.kind() == std::io::ErrorKind::AddrInUse { format!("Another program is using port {port}. If NeonJump (Ghost’s old name) is still running, quit it, then restart Ghost.") } else { format!("Ghost couldn’t start its connection server ({e}).") };
            log!("{text}");
            hub.state.get().server_error = Some(text);
        }
    }
    if let Err(e) = rt.block_on(link::start(hub.clone())) { log!("The window can't reach Ghost: {e}") }
    let can_see = hub.screens.refresh();
    if !can_see { log!("No screen was found") }
    {
        let store = hub.store.get();
        let mut s = hub.state.get();
        s.ready = s.server_error.is_none();
        s.want_sharing = store.is("autoShare") && store.has_pin() && s.server_error.is_none();
    }
    hub.keep_awake();
    hub.apply_login_item();
    let works = { let s = hub.state.get(); s.trouble.is_none() } && picture::Encoder::new((640, 360), 30, 1_000_000, false).map_err(|e| log!("{e}")).is_ok();
    updater::set_up(&hub, works);
    if loaded.moved_pin { platform::notify("NeonJump is now Ghost", "Your PC name and PIN were carried over. Everything works as before.", None) }

    let h = hub.clone();
    rt.spawn(async move { loop { h.refresh_tailscale().await; tokio::time::sleep(Duration::from_secs(60)).await } });
    #[cfg(unix)]
    {
        let h = hub.clone();
        rt.spawn(async move {
            use tokio::signal::unix::{SignalKind, signal};
            let (Ok(mut a), Ok(mut b)) = (signal(SignalKind::terminate()), signal(SignalKind::interrupt())) else { return };
            tokio::select! { _ = a.recv() => {}, _ = b.recv() => {} }
            h.quit();
        });
    }
    let attention = { let s = hub.state.get(); s.server_error.is_some() || s.trouble.is_some() } || !hub.store.get().has_pin();
    if attention && hidden { hub.link.open_window() }
    platform::main_loop(&hub);      // the tray icon, and what the system tells programs
    hub.quit();
    std::thread::park();
    drop(lock);
}
