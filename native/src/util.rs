//! Small things every part of Ghost uses: the log, folders, times and safe files.
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

pub const VERSION: &str = env!("CARGO_PKG_VERSION");

/// A lock that keeps working even if another thread stopped while holding it.
pub trait Locked<T> {
    fn get(&self) -> MutexGuard<'_, T>;
}
impl<T> Locked<T> for Mutex<T> {
    fn get(&self) -> MutexGuard<'_, T> {
        self.lock().unwrap_or_else(|e| e.into_inner())
    }
}

pub fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// 2026-12-24T17:45:00.123Z, for the log.
pub fn iso(ms: u64) -> String {
    let (days, rest) = ((ms / 86_400_000) as i64, ms % 86_400_000);
    let (y, m, d) = civil(days);
    let s = rest / 1000;
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.{:03}Z", s / 3600, s / 60 % 60, s % 60, rest % 1000)
}

/// Days since 1970 → year, month, day (Howard Hinnant's calendar arithmetic).
pub fn civil(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (yoe + era * 400 + i64::from(m <= 2), m, d)
}

// ---------- folders ----------
/// The folder the automatic tests use instead of the real ones. Never set on a normal computer.
pub fn test_dir() -> Option<PathBuf> {
    if !testing() { return None }
    std::env::var_os("GHOST_TEST_DIR").filter(|v| !v.is_empty()).map(PathBuf::from)
}
pub fn testing() -> bool {
    std::env::var("GHOST_UPDATE_TEST").as_deref() == Ok("1")
}
/// Where programs keep their settings: %APPDATA% on Windows, ~/.config on Linux.
pub fn app_data() -> PathBuf {
    if let Some(d) = test_dir() { return d.join("appData") }
    crate::platform::app_data()
}
/// Ghost's own folder: settings, logs and downloads of updates.
pub fn data_dir() -> PathBuf {
    match test_dir() {
        Some(d) => d.join("userData"),
        // The unit tests keep their settings and log out of the real Ghost folder.
        None if cfg!(test) => std::env::temp_dir().join(format!("ghost-unit-tests-{}", std::process::id())),
        None => app_data().join("Ghost"),
    }
}
pub fn received_dir() -> PathBuf {
    test_dir().map(|d| d.join("downloads")).unwrap_or_else(crate::platform::downloads).join("Ghost")
}

/// How large each of Ghost's windows was when it closed.
#[derive(Clone, Copy, Default, serde::Serialize, serde::Deserialize)]
pub struct Place { pub w: f32, pub h: f32, pub max: bool }
fn places() -> PathBuf { data_dir().join("windows.json") }
pub fn place_of(window: &str) -> Option<Place> {
    let all: serde_json::Value = serde_json::from_slice(&fs::read(places()).ok()?).ok()?;
    serde_json::from_value::<Place>(all.get(window)?.clone()).ok().filter(|p| (300.0..20_000.0).contains(&p.w) && (300.0..20_000.0).contains(&p.h))
}
pub fn keep_place(window: &str, p: Place) {
    let mut all = fs::read(places()).ok().and_then(|b| serde_json::from_slice::<serde_json::Value>(&b).ok()).filter(serde_json::Value::is_object).unwrap_or_else(|| serde_json::json!({}));
    all[window] = serde_json::json!(p);
    let _ = write_atomic(&places(), all.to_string().as_bytes());
}

/// Writes a file so that a power cut leaves either the old one or the new one, never half.
pub fn write_atomic(target: &Path, bytes: &[u8]) -> io::Result<()> {
    if let Some(dir) = target.parent() { fs::create_dir_all(dir)? }
    let mut name = target.file_name().unwrap_or_default().to_os_string();
    name.push(format!(".{}.tmp", std::process::id()));
    let tmp = target.with_file_name(name);
    let done = (|| {
        let mut o = fs::OpenOptions::new();
        o.write(true).create(true).truncate(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut o, 0o600);
        let mut f = o.open(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()?;
        drop(f);
        fs::rename(&tmp, target)
    })();
    if done.is_err() { let _ = fs::remove_file(&tmp); }
    done
}

// ---------- log ----------
// A small log file for when something goes wrong. It holds no PINs, keys or typed text, and
// is replaced once it reaches 2 MB (one older file is kept).
const MAX_LOG: u64 = 2 * 1024 * 1024;
static LOG: OnceLock<(Mutex<()>, &'static str)> = OnceLock::new();

/// `part` names the process in the log ("", "window" or "viewer").
pub fn start_log(part: &'static str) {
    let _ = LOG.set((Mutex::new(()), part));
}
pub fn log(msg: impl AsRef<str>) {
    let (lock, part) = LOG.get_or_init(|| (Mutex::new(()), ""));
    let _one = lock.get();
    let tag = if part.is_empty() { String::new() } else { format!("[{part}] ") };
    let line = format!("{} {tag}{}", iso(now_ms()), msg.as_ref().replace(['\r', '\n'], " "));
    let _ = writeln!(io::stdout(), "{line}");
    let dir = data_dir().join("logs");
    let file = dir.join("ghost.log");
    let _ = (|| -> io::Result<()> {
        fs::create_dir_all(&dir)?;
        if fs::metadata(&file).map(|m| m.len()).unwrap_or(0) > MAX_LOG { fs::rename(&file, dir.join("ghost.old.log"))? }
        writeln!(fs::OpenOptions::new().create(true).append(true).open(&file)?, "{line}")
    })();
}
#[macro_export]
macro_rules! log { ($($t:tt)*) => { $crate::util::log(format!($($t)*)) } }

/// A crash is written down before the thread stops.
pub fn log_panics() {
    std::panic::set_hook(Box::new(|info| {
        let place = info.location().map(|l| format!("{}:{}", l.file(), l.line())).unwrap_or_default();
        let what = info.payload().downcast_ref::<&str>().map(|s| s.to_string()).or_else(|| info.payload().downcast_ref::<String>().cloned()).unwrap_or_default();
        log(format!("Uncaught: {what} ({place})"));
    }));
}

/// Text from another device: no control characters or angle brackets, trimmed and cut to length.
pub fn clean_text(v: &str, max: usize) -> String {
    let s: String = v.chars().filter(|c| *c >= ' ' && !matches!(c, '<' | '>')).collect();
    s.trim().chars().take(max).collect()
}

pub fn random<const N: usize>() -> [u8; N] {
    let mut b = [0u8; N];
    getrandom::fill(&mut b).expect("this computer has no source of random numbers");
    b
}
pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}
/// Compares two secrets without giving away where they differ.
pub fn same_secret(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn times_and_text() {
        assert_eq!(iso(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(iso(1_798_163_100_123), "2026-12-25T01:45:00.123Z");
        assert_eq!(clean_text("  <b>Jo\u{7}hn\n</b> ", 40), "bJohn/b");
        assert!(same_secret(b"abc", b"abc") && !same_secret(b"abc", b"abd") && !same_secret(b"a", b"ab"));
    }
    #[test]
    fn a_saved_file_is_whole() {
        let dir = std::env::temp_dir().join(format!("ghost-util-{}", hex(&random::<6>())));
        let f = dir.join("a").join("s.json");
        write_atomic(&f, b"one").unwrap();
        write_atomic(&f, b"two").unwrap();
        assert_eq!(fs::read(&f).unwrap(), b"two");
        assert_eq!(fs::read_dir(f.parent().unwrap()).unwrap().count(), 1, "no temporary file is left");
        fs::remove_dir_all(dir).unwrap();
    }
}
