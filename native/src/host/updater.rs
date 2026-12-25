//! Keeps Ghost up to date.
//!
//! Every few hours Ghost asks GitHub whether a newer release exists. On Windows it downloads the new
//! installer in the background, checks that the file is exactly the one GitHub published (SHA-256),
//! and installs it quietly when nobody is connected (or straight away with "Update now"). The
//! installer restarts Ghost, and connected devices reconnect. On Linux, Ghost tells you an update is
//! ready and opens the download page.
use super::Hub;
use crate::log;
use crate::platform;
use crate::util::{self, Locked, VERSION, data_dir, hex, now_ms, testing};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::Digest;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, Weak};
use std::time::{Duration, Instant};

const API: &str = "https://api.github.com/repos/ExNihilo34/Ghost";
const FIRST_CHECK: Duration = Duration::from_secs(2 * 60);
const CHECK_EVERY: Duration = Duration::from_secs(6 * 60 * 60);
const LOOK: Duration = Duration::from_secs(60);                  // how often to see if it's a good moment to install
const QUIET_FIRST: Duration = Duration::from_secs(3 * 60);       // nobody connected for this long first
const INSTALLER_DONE: Duration = Duration::from_secs(5);         // still running this long after the installer ended: it didn't work

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Update {
    /// idle, checking, up-to-date, downloading, ready, installing, manual, error or dev
    pub phase: String,
    pub latest: Option<String>,
    pub skipped: Option<String>,
    pub page: String,
    pub progress: f32,
    pub error: String,
    #[serde(rename = "checkedAt")]
    pub checked_at: u64,
}

pub fn version(v: &str) -> Option<[u32; 3]> {
    let v = v.trim();
    let n: Vec<u32> = v.strip_prefix('v').unwrap_or(v).split('.').map(|p| if p.bytes().all(|b| b.is_ascii_digit()) { p.parse().ok() } else { None }).collect::<Option<_>>()?;
    n.try_into().ok()
}
pub fn is_newer(a: &str, b: &str) -> bool { matches!((version(a), version(b)), (Some(x), Some(y)) if x > y) }

/// The installer in a release: its number, name, size and fingerprint.
fn installer<'a>(release: &'a Value, version: &str) -> Option<&'a Value> {
    let name = format!("Ghost-Setup-{version}.exe");
    release["assets"].as_array()?.iter().find(|a| a["name"] == name.as_str())
}

/// `s` is always the last lock: while holding it, never ask the hub for anything.
pub struct Updater { hub: Weak<Hub>, api: String, windows: bool, runs: bool, s: Mutex<S> }
#[derive(Default)]
struct S { state: Update, file: Option<PathBuf>, failed: Option<String>, quiet_since: Option<Instant>, checking: bool }

fn agent() -> ureq::Agent {
    ureq::Agent::config_builder().http_status_as_error(false).max_redirects(5).timeout_connect(Some(Duration::from_secs(20))).timeout_recv_response(Some(Duration::from_secs(30))).build().into()
}

const CHANGES: &str = include_str!("../../../CHANGELOG.md");
/// What changed since `from`, one sentence for each version: the newest first, but a new
/// generation (x.0.0) before all others. At most five, and how many more there are.
pub fn news(from: &str) -> (Vec<String>, usize) {
    let mut all: Vec<(bool, String)> = CHANGES.split("\n## ").skip(1).filter_map(|part| {
        let (head, rest) = part.split_once('\n')?;
        let v = head.split(' ').next()?;
        if !is_newer(v, from) || is_newer(v, VERSION) { return None }
        let line = rest.lines().find(|l| !l.trim().is_empty() && !l.starts_with(['#', '-']))?;
        let first = line.split_once(". ").map_or(line.trim_end_matches('.'), |x| x.0);
        Some((v.ends_with(".0.0"), format!("{first}.")))
    }).collect();
    all.sort_by_key(|x| !x.0);
    let more = all.len().saturating_sub(5);
    (all.into_iter().take(5).map(|x| x.1).collect(), more)
}

/// Left by the installer when a new version didn't start and it went back to this one.
fn failed_update() -> Option<String> {
    let v = std::fs::read_to_string(data_dir().join("update-failed.txt")).ok()?.trim().to_string();
    version(&v).map(|_| v)
}

/// `works`: the parts that make this computer reachable are up. After a quiet update the installer
/// waits for the started-ok file; without it, it puts the previous Ghost back.
pub fn set_up(hub: &Arc<Hub>, works: bool) {
    if works && let Err(e) = std::fs::write(data_dir().join("started-ok"), format!("{VERSION}\n")) { log!("Could not write the started-ok file: {e}") }
    let failed = failed_update();
    let mut store = hub.store.get();
    if let Some(f) = failed.filter(|f| f != VERSION && store.text("failedUpdateTold") != f) {
        log!("Ghost {f} did not start after its update; went back to {VERSION}");
        platform::notify(&format!("Ghost {f} didn’t start"), &format!("So Ghost went back to {VERSION}, which works. It will skip {f} and wait for the next version."), None);
        store.note("failedUpdateTold", json!(f));
    }
    let before = store.text("lastVersion").to_string();
    if before != VERSION { store.note("lastVersion", json!(VERSION)) }
    // Until "Got it" is pressed, the window says what changed. Several quiet updates add up.
    if is_newer(VERSION, &before) && store.text("newsSince").is_empty() { store.note("newsSince", json!(before)) }
    drop(store);
    if !before.is_empty() && before != VERSION {
        log!("Updated from Ghost {before} to {VERSION}");
        platform::notify(&format!("Ghost updated to {VERSION}"), "Everything is as you left it.", None);
    }

    let test = testing();
    let api = if test { std::env::var("GHOST_UPDATE_API").unwrap_or_else(|_| API.into()) } else { API.into() };
    let windows = if test && let Ok(p) = std::env::var("GHOST_UPDATE_PLATFORM") { p == "win32" } else { cfg!(windows) };
    let up = Arc::new(Updater { hub: Arc::downgrade(hub), api, windows, runs: test || platform::is_installed(), s: Mutex::new(S { state: Update { phase: "idle".into(), ..Default::default() }, quiet_since: Some(Instant::now()), ..Default::default() }) });
    let _ = hub.updater.set(up.clone());
    std::thread::Builder::new().name("updates".into()).spawn(move || {
        let mut next = Instant::now() + FIRST_CHECK;
        loop {
            std::thread::sleep(LOOK.min(next.saturating_duration_since(Instant::now()).max(Duration::from_secs(1))));
            if Instant::now() >= next { up.check(false); next = Instant::now() + CHECK_EVERY }
            up.maybe_install();
        }
    }).expect("a thread");
}

impl Updater {
    pub fn state(&self) -> Update { self.s.get().state.clone() }
    fn set(&self, f: impl FnOnce(&mut Update)) {
        f(&mut self.s.get().state);
        if let Some(h) = self.hub.upgrade() { h.changed() }
    }

    fn get(&self, url: &str, accept: &str) -> Result<ureq::http::Response<ureq::Body>, String> {
        agent().get(url).header("User-Agent", format!("Ghost/{VERSION}")).header("X-GitHub-Api-Version", "2022-11-28").header("Accept", accept).call().map_err(|e| format!("GitHub can’t be reached ({e})."))
    }
    fn latest(&self) -> Result<Option<Value>, String> {
        let mut r = self.get(&format!("{}/releases/latest", self.api), "application/vnd.github+json")?;
        match r.status().as_u16() {
            200 => r.body_mut().read_to_vec().map_err(|e| e.to_string()).and_then(|b| serde_json::from_slice(&b).map_err(|e| e.to_string())).map(Some).map_err(|e| format!("GitHub gave an answer Ghost didn’t understand ({e}).")),
            404 => Ok(None),
            403 | 429 => Err("GitHub asked Ghost to slow down. It tries again later.".into()),
            n => Err(format!("GitHub answered {n}.")),
        }
    }

    fn download(&self, asset: &Value, to: &Path) -> Result<(), String> {
        let digest = asset["digest"].as_str().unwrap_or("").to_lowercase();
        let want = digest.strip_prefix("sha256:").filter(|d| d.len() == 64).ok_or("GitHub didn’t publish a fingerprint for this download, so Ghost won’t install it.")?;
        let size = asset["size"].as_u64().unwrap_or(0);
        let mut r = self.get(&format!("{}/releases/assets/{}", self.api, asset["id"]), "application/octet-stream")?;
        if r.status() != 200 { return Err(format!("Download failed ({}).", r.status().as_u16())) }
        let part = to.with_extension("part");
        let done = (|| {
            let disk = |e: std::io::Error| if e.kind() == std::io::ErrorKind::StorageFull { "The disk is full, so the update couldn’t be downloaded.".to_string() } else { e.to_string() };
            let mut f = std::fs::File::create(&part).map_err(disk)?;
            let mut from = r.body_mut().with_config().limit(1 << 30).reader();
            let (mut hash, mut got, mut told, mut buf) = (sha2::Sha256::new(), 0u64, Instant::now(), vec![0u8; 256 * 1024]);
            loop {
                let n = from.read(&mut buf).map_err(|_| "The download was cut short. Ghost tries again later.")?;
                if n == 0 { break }
                hash.update(&buf[..n]);
                f.write_all(&buf[..n]).map_err(disk)?;
                got += n as u64;
                if size > 0 && told.elapsed() > Duration::from_millis(400) { told = Instant::now(); self.set(|s| s.progress = got as f32 / size as f32) }
            }
            f.sync_all().map_err(disk)?;
            if hex(&hash.finalize()) != want { return Err("The download was damaged (its fingerprint didn’t match). Ghost tries again later.".into()) }
            if size > 0 && got != size { return Err("The download was cut short. Ghost tries again later.".into()) }
            std::fs::rename(&part, to).map_err(disk)
        })();
        if done.is_err() { let _ = std::fs::remove_file(&part); }
        done
    }

    /// Slow: never call it from a task or the window's thread.
    pub fn check(&self, manual: bool) {
        {
            let mut s = self.s.get();
            if s.checking || s.state.phase == "installing" { return }
            s.checking = true;
        }
        if !self.runs { self.set(|s| { s.phase = "dev".into(); s.checked_at = now_ms(); s.error.clear() }) }
        else {
            self.set(|s| { s.phase = "checking".into(); s.error.clear() });
            if let Err(e) = self.find(manual) {
                log!("Update check didn't work: {e}");
                let ready = self.s.get().file.is_some();
                self.set(|s| { s.phase = if ready { "ready" } else { "error" }.into(); s.error = e; s.checked_at = now_ms() });
            }
        }
        self.s.get().checking = false;
        self.maybe_install();
    }
    fn find(&self, manual: bool) -> Result<(), String> {
        let Some(rel) = self.latest()? else { self.set(|s| { s.phase = "up-to-date".into(); s.latest = None; s.checked_at = now_ms(); s.error = if manual { "No release was found.".into() } else { String::new() } }); return Ok(()) };
        let latest = rel["tag_name"].as_str().unwrap_or("").trim_start_matches('v').to_string();
        let page = rel["html_url"].as_str().filter(|u| u.starts_with("https://github.com/")).unwrap_or("https://github.com/ExNihilo34/Ghost/releases/latest").to_string();
        self.set(|s| { s.page = page; s.checked_at = now_ms(); s.skipped = None });
        if rel["draft"] == true || rel["prerelease"] == true || !is_newer(&latest, VERSION) { self.set(|s| { s.phase = "up-to-date".into(); s.latest = None }); return Ok(()) }
        // This exact version already failed to start on this PC: wait for the next one.
        if failed_update().as_deref() == Some(&latest) { self.set(|s| { s.phase = "up-to-date".into(); s.latest = None; s.skipped = Some(latest) }); return Ok(()) }
        let Some(asset) = installer(&rel, &latest).filter(|_| self.windows) else { self.set(|s| { s.phase = "manual".into(); s.latest = Some(latest) }); return Ok(()) };
        let dir = data_dir().join("updates");
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let to = dir.join(format!("Ghost-Setup-{latest}.exe"));
        if self.s.get().file.as_ref() != Some(&to) || !to.exists() {
            for f in std::fs::read_dir(&dir).into_iter().flatten().flatten() { let _ = std::fs::remove_file(f.path()); }
            self.set(|s| { s.phase = "downloading".into(); s.latest = Some(latest.clone()); s.progress = 0.0 });
            log!("Update: downloading Ghost {latest}");
            self.s.get().file = None;
            self.download(asset, &to)?;
            log!("Update: Ghost {latest} downloaded and checked");
            self.s.get().file = Some(to);
        }
        let hub = self.hub.upgrade();
        if hub.is_some_and(|h| !h.store.get().is("autoUpdate")) { platform::notify(&format!("Ghost {latest} is ready"), "Open Ghost and click Update now.", None) }
        self.set(|s| { s.phase = "ready".into(); s.latest = Some(latest); s.progress = 1.0 });
        Ok(())
    }

    /// Installs by itself only when nobody has been connected for a few minutes.
    fn maybe_install(&self) {
        let Some(hub) = self.hub.upgrade() else { return };
        // Asked before the lock is taken: the window and the tray hold the hub's lock while they ask
        // for this updater's state, and two locks taken in opposite order can wait forever.
        let busy = hub.busy();
        let quiet = {
            let mut s = self.s.get();
            if busy { s.quiet_since = None; return }
            s.quiet_since.get_or_insert_with(Instant::now).elapsed()
        };
        let due = { let s = self.s.get(); s.state.phase == "ready" && s.state.latest != s.failed };
        if due && quiet >= QUIET_FIRST && hub.store.get().is("autoUpdate") { self.install("automatic, nobody connected"); }
    }

    pub fn install(&self, why: &str) -> bool {
        let Some(hub) = self.hub.upgrade() else { return false };
        let (file, latest) = {
            let mut s = self.s.get();
            if s.state.phase == "installing" { return true }
            let Some(f) = s.file.clone().filter(|f| self.windows && f.exists()) else { return false };
            s.state.phase = "installing".into();
            (f, s.state.latest.clone())
        };
        log!("Update: installing Ghost {} ({why})", latest.as_deref().unwrap_or("?"));
        hub.kick(None, "updating", "Ghost is updating on that computer. It reconnects by itself in about a minute.");
        hub.input.release_all();
        hub.changed();
        // /S = quiet install. The installer closes Ghost, swaps the files and starts the new Ghost.
        let mut cmd = std::process::Command::new(&file);
        cmd.args(["/S", "--update"]).current_dir(file.parent().unwrap_or(Path::new("."))).stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null());
        let child = cmd.spawn();
        let weak = self.hub.clone();
        std::thread::spawn(move || {
            let why = match child { Ok(mut c) => match c.wait() { Ok(st) => format!("the installer stopped with code {}", st.code().unwrap_or(-1)), Err(e) => e.to_string() }, Err(e) => e.to_string() };
            // A working installer closes this Ghost long before it ends itself.
            std::thread::sleep(INSTALLER_DONE);
            let Some(hub) = weak.upgrade() else { return };
            let Some(up) = hub.updater.get() else { return };
            log!("Update: {why}");
            { let mut s = up.s.get(); s.failed = s.state.latest.clone(); }      // not again by itself, or it would try every minute
            up.set(|s| { s.phase = "ready".into(); s.error = format!("The update didn’t install ({why}). Try Update now again, or restart the PC.") });
        });
        true
    }
}

/// What a person can do from the window. `check` takes a while, so it runs on its own thread.
pub fn act(hub: &Arc<Hub>, action: &str) {
    let Some(up) = hub.updater.get().cloned() else { return };
    match action {
        "check" => { std::thread::spawn(move || up.check(true)); }
        "install" => { up.install("asked for"); }
        "page" => platform::open_url(&up.state().page),
        _ => util::log("Unknown update action"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn the_news_say_what_changed_since() {
        let (list, more) = news("2.0.0");
        assert!(list.len() == 5 && more > 0 && list[0].starts_with("Ghost for Windows and Linux is now one small native program"), "{list:?}");
        assert!(list.iter().all(|l| l.ends_with('.') && l.len() < 140 && !l.contains('#')), "{list:?}");
        assert_eq!(news(VERSION), (vec![], 0));
        assert!(CHANGES.contains(&format!("\n## {VERSION} (")), "the changelog knows this version");
    }
    #[test]
    fn versions_compare_as_numbers() {
        assert!(is_newer("1.10.0", "1.9.9") && is_newer("v3.0.0", "2.0.0"));
        assert!(!is_newer("2.0.0", "2.0.0") && !is_newer("1.0", "0.9.0") && !is_newer("2.0.0-beta", "1.0.0") && !is_newer("", "1.0.0"));
        assert_eq!(version("+1.2.3"), None);
    }
    #[test]
    fn only_the_exact_installer_is_picked() {
        let r = json!({"assets": [{"name": "Ghost-Setup-3.0.0.exe.txt"}, {"name": "Ghost-Setup-3.0.1.exe"}, {"name": "Ghost-Setup-3.0.0.exe", "id": 7}]});
        assert_eq!(installer(&r, "3.0.0").unwrap()["id"], 7);
        assert!(installer(&r, "3.1.0").is_none() && installer(&json!({}), "3.0.0").is_none());
    }

    // A pretend GitHub that hands out one file.
    fn github(body: &'static [u8], digest: String, size: usize) -> (Updater, Value) {
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let api = format!("http://{}", l.local_addr().unwrap());
        std::thread::spawn(move || for s in l.incoming() {
            let mut s = s.unwrap();
            let mut b = [0; 2048];
            let _ = s.read(&mut b);
            let _ = write!(s, "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len());
            let _ = s.write_all(body);
        });
        (Updater { hub: Weak::new(), api, windows: true, runs: true, s: Mutex::default() }, json!({"id": 1, "digest": digest, "size": size}))
    }
    #[test]
    fn a_download_must_match_its_fingerprint() {
        let good = format!("sha256:{}", hex(&sha2::Sha256::digest(b"installer")));
        let to = std::env::temp_dir().join(format!("ghost-up-{}.exe", hex(&util::random::<6>())));
        let (u, a) = github(b"installer", good.clone(), 9);
        u.download(&a, &to).unwrap();
        assert_eq!(std::fs::read(&to).unwrap(), b"installer");
        std::fs::remove_file(&to).unwrap();
        for (body, digest, size, why) in [(&b"changed!!"[..], good.clone(), 9, "damaged"), (b"installer", good, 10, "cut short"), (b"installer", String::new(), 9, "fingerprint")] {
            let (u, a) = github(body, digest, size);
            let e = u.download(&a, &to).unwrap_err();
            assert!(e.contains(why), "{e}");
            assert!(!to.exists() && !to.with_extension("part").exists());
        }
    }
}
