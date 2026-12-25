//! Settings saved on this computer, the PIN (stored only as a salted hash), and a one-time move
//! of settings from NeonJump, Ghost's former name.
use crate::log;
use crate::util::{app_data, clean_text, data_dir, now_ms, random, same_secret, write_atomic};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::fs;
use std::path::{Path, PathBuf};

pub const MAX_NAME: usize = 40;
pub const MIN_PIN: usize = 6;

/// A device that was here, for "Last connected". Kept on this computer only.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Visit {
    pub name: String,
    pub kind: String,
    pub address: String,
    pub at: u64,
    pub until: u64,
}

pub fn pretty_hostname(host: &str) -> String {
    let h = host.trim();
    if h.is_empty() { return "My PC".into() }
    // "STUDY" reads better as "Study"; leave names like "DESKTOP-4F2A" alone.
    if h.len() > 2 && h.bytes().all(|b| b.is_ascii_uppercase()) { return format!("{}{}", &h[..1], h[1..].to_lowercase()) }
    h.to_string()
}

pub fn pin_problem(pin: &str) -> Option<&'static str> {
    let p = pin.trim();
    let n = p.chars().count();
    if n < MIN_PIN { return Some("Use at least 6 characters.") }
    if n > 64 { return Some("Use 64 characters or fewer.") }
    let first = p.chars().next();
    if p.chars().all(|c| Some(c) == first) { return Some("Avoid repeating one character.") }
    if "01234567890123456789".contains(p) || "98765432109876543210".contains(p) { return Some("Avoid simple sequences like 123456.") }
    None
}

fn derive(pin: &str, salt: &[u8], log_n: u8, r: u32, p: u32, len: usize) -> Option<Vec<u8>> {
    let mut key = vec![0; len];
    scrypt::scrypt(pin.as_bytes(), salt, &scrypt::Params::new(log_n, r, p).ok()?, &mut key).ok()?;
    Some(key)
}
pub fn hash_pin(pin: &str) -> String {
    let salt: [u8; 16] = random();
    let key = derive(pin, &salt, 14, 8, 1, 32).expect("fixed numbers");
    format!("scrypt$16384$8$1${}${}", STANDARD.encode(salt), STANDARD.encode(key))
}
pub fn check_pin(pin: &str, stored: &str) -> bool {
    let parts: Vec<&str> = stored.split('$').collect();
    let ["scrypt", n, r, p, salt, key] = parts[..] else { return false };
    let (Ok(n), Ok(r), Ok(p), Ok(salt), Ok(key)) = (n.parse::<u64>(), r.parse::<u32>(), p.parse::<u32>(), STANDARD.decode(salt), STANDARD.decode(key)) else { return false };
    // Only sizes Ghost could have written itself: a damaged file must not eat all memory.
    if !n.is_power_of_two() || n > 1 << 17 || r > 16 || p > 4 || key.len() < 16 { return false }
    derive(pin, &salt, n.trailing_zeros() as u8, r, p, key.len()).is_some_and(|k| same_secret(&k, &key))
}

/// The switches a person can change, with what they start as.
const SWITCHES: [(&str, bool); 7] = [
    ("autoShare", true),
    ("startAtLogin", cfg!(windows)),
    ("keepAwake", true),
    ("shareSound", cfg!(any(windows, target_os = "macos"))),
    ("clipboardSync", true),
    ("notifyOnConnect", true),
    ("autoUpdate", true),
];

pub struct Store {
    dir: PathBuf,
    hostname: String,
    /// Everything in the file, also what this version doesn't know (a newer Ghost may have written it).
    all: Map<String, Value>,
}

#[derive(Debug, Default, PartialEq)]
pub struct Loaded {
    pub first_run: bool,
    pub moved_pin: bool,
}

impl Store {
    pub fn new(hostname: &str) -> Self { Self::at(data_dir(), hostname) }
    pub fn at(dir: PathBuf, hostname: &str) -> Self {
        let mut all = Map::new();
        all.insert("machineName".into(), json!(pretty_hostname(hostname)));
        all.insert("pinHash".into(), json!(""));
        for (k, v) in SWITCHES { all.insert(k.into(), json!(v)); }
        for (k, v) in [("lastVersion", json!("")), ("recent", json!([])), ("migratedFromNeonJump", json!(false))] { all.insert(k.into(), v); }
        Store { dir, hostname: hostname.into(), all }
    }
    fn file(&self) -> PathBuf { self.dir.join("settings.json") }
    fn spare(&self) -> PathBuf { self.dir.join("settings.json.bak") }

    /// True when the settings are safely on disk.
    fn persist(&self) -> bool {
        let text = serde_json::to_string_pretty(&self.all).unwrap_or_default();
        if let Err(e) = write_atomic(&self.file(), text.as_bytes()) { log!("Could not save settings: {e}"); return false }
        if let Err(e) = write_atomic(&self.spare(), text.as_bytes()) { log!("Could not save the spare settings: {e}") }
        true
    }

    // The settings in a file, or None when it is missing or damaged (a power cut can do that).
    fn read(file: &Path) -> Option<Map<String, Value>> {
        let mut tries = 0;
        let text = loop {
            match fs::read_to_string(file) {
                Ok(t) => break t,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => return None,
                // A virus scanner or a backup can hold a file for a moment.
                Err(e) if tries < 10 && e.kind() != std::io::ErrorKind::InvalidData => { if tries == 0 { log!("Settings can't be read yet: {e}") } tries += 1; std::thread::sleep(std::time::Duration::from_millis(100)) }
                Err(e) => { log!("Settings can't be read: {e}"); return None }
            }
        };
        match serde_json::from_str(text.trim_start_matches('\u{feff}')) {
            Ok(Value::Object(o)) => Some(o),
            _ => { log!("{} is damaged", file.file_name().unwrap_or_default().to_string_lossy()); None }
        }
    }

    pub fn load(&mut self) -> Loaded { self.load_from(&app_data()) }
    pub fn load_from(&mut self, app_data: &Path) -> Loaded {
        let mut disk = Self::read(&self.file());
        if disk.is_none() {
            disk = Self::read(&self.spare());
            if disk.is_some() { log!("Settings were restored from the spare copy") }
        }
        let first_run = disk.is_none();
        // Neither can be read: start afresh, but never write over what may still be rescued.
        if first_run { for f in [self.file(), self.spare()] { if f.exists() {
            let to = f.with_file_name(format!("{}.unreadable", f.file_name().unwrap_or_default().to_string_lossy()));
            match fs::rename(&f, &to) { Ok(()) => log!("Settings couldn't be read; the old file was set aside"), Err(e) => log!("Settings couldn't be read or set aside: {e}") }
        } } }
        for (k, v) in disk.into_iter().flatten() { self.all.insert(k, v); }
        // Never keep a plain-text PIN from an older build.
        if let Some(old) = self.all.remove("pin") {
            let pin = old.as_str().unwrap_or("").trim().to_string();
            if pin.chars().count() >= MIN_PIN && !self.has_pin() { self.all.insert("pinHash".into(), json!(hash_pin(&pin))); }
            self.persist();
        }
        Loaded { first_run, moved_pin: self.move_from_neonjump(app_data) }
    }

    // NeonJump kept its settings (including the PIN, in plain text) in another folder.
    fn move_from_neonjump(&mut self, app_data: &Path) -> bool {
        if self.is("migratedFromNeonJump") { return false }
        let mut moved_pin = false;
        for dir in ["neonjump-desktop", "NeonJump", "neonjump"] {
            let file = app_data.join(dir).join("settings.json");
            let Some(mut old) = Self::read(&file) else { continue };
            let default_id: String = self.hostname.to_lowercase().chars().map(|c| if c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' { c } else { '-' }).take(32).collect();
            let id = clean_text(old.get("machineId").and_then(Value::as_str).unwrap_or(""), 40);
            if !id.is_empty() && id != default_id { self.all.insert("machineName".into(), json!(id)); }
            let pin = match old.get("pin") { Some(Value::String(s)) => s.trim().to_string(), Some(Value::Number(n)) => n.to_string(), _ => String::new() };
            if pin.chars().count() >= MIN_PIN { self.all.insert("pinHash".into(), json!(hash_pin(&pin))); moved_pin = true; }
            for (from, to) in [("autoHost", "autoShare"), ("startWithWindows", "startAtLogin")] {
                if let Some(Value::Bool(b)) = old.get(from) { self.all.insert(to.into(), json!(b)); }
            }
            // Don't leave the old PIN lying around in plain text, once it is safe here.
            self.all.insert("migratedFromNeonJump".into(), json!(true));
            if self.persist() {
                old.remove("pin");
                old.insert("movedToGhost".into(), json!(true));
                if let Err(e) = write_atomic(&file, serde_json::to_string_pretty(&old).unwrap_or_default().as_bytes()) { log!("Could not tidy NeonJump settings: {e}") }
            }
            log!("Moved settings from NeonJump; PIN: {moved_pin}");
            return moved_pin;
        }
        self.all.insert("migratedFromNeonJump".into(), json!(true));
        self.persist();
        false
    }

    pub fn is(&self, key: &str) -> bool { self.all.get(key).and_then(Value::as_bool).unwrap_or(false) }
    pub fn text(&self, key: &str) -> &str { self.all.get(key).and_then(Value::as_str).unwrap_or("") }
    pub fn name(&self) -> String {
        let n = clean_text(self.text("machineName"), MAX_NAME);
        if n.is_empty() { pretty_hostname(&self.hostname) } else { n }
    }
    pub fn switches(&self) -> Map<String, Value> {
        SWITCHES.iter().map(|(k, _)| (k.to_string(), json!(self.is(k)))).collect()
    }
    pub fn recent(&self) -> Vec<Visit> {
        self.all.get("recent").and_then(Value::as_array).into_iter().flatten().filter_map(|v| serde_json::from_value(v.clone()).ok()).take(5).collect()
    }
    /// Changes the name or switches; anything else in the patch is ignored. False when it couldn't be saved.
    pub fn save(&mut self, patch: &Value) -> bool {
        if let Some(n) = patch.get("machineName").and_then(Value::as_str) {
            let n = clean_text(n, MAX_NAME);
            self.all.insert("machineName".into(), json!(if n.is_empty() { pretty_hostname(&self.hostname) } else { n }));
        }
        for (k, _) in SWITCHES {
            if let Some(b) = patch.get(k).and_then(Value::as_bool) { self.all.insert(k.into(), json!(b)); }
        }
        self.persist()
    }
    /// Things Ghost remembers for itself, such as which version ran last.
    pub fn note(&mut self, key: &str, value: Value) {
        self.all.insert(key.into(), value);
        self.persist();
    }
    /// Writes down that a device connected (or, a moment ago, left). Newest first.
    pub fn remember(&mut self, mut visit: Visit, left: bool) {
        if left { visit.until = now_ms() }
        let mut list = vec![visit.clone()];
        list.extend(self.recent().into_iter().filter(|r| r.at != visit.at && !(r.name == visit.name && r.address == visit.address)));
        list.truncate(5);
        self.note("recent", json!(list));
    }
    pub fn has_pin(&self) -> bool { !self.text("pinHash").is_empty() }
    pub fn pin_hash(&self) -> String { self.text("pinHash").to_string() }
    /// `hash` comes from hash_pin, which takes a while and so runs outside any lock.
    pub fn set_pin_hash(&mut self, hash: String) -> Result<(), String> {
        self.all.insert("pinHash".into(), json!(hash));
        if self.persist() { Ok(()) } else { Err("The PIN works for now but couldn’t be saved. Check that the disk isn’t full.".into()) }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::util::hex;

    fn dir() -> PathBuf {
        let d = std::env::temp_dir().join(format!("ghost-settings-{}", hex(&random::<6>())));
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn a_pin_made_by_ghost_2_still_works() {
        // Written by Ghost 2.0.0 (Node's scrypt) for the PIN 739154.
        let old = include_str!("../../tests/pin-from-2.0.0.txt").trim();
        assert!(check_pin("739154", old));
        assert!(!check_pin("739155", old));
        let new = hash_pin("correct horse");
        assert!(check_pin("correct horse", &new) && !check_pin("correct hors", &new));
        for bad in ["", "scrypt$1$2", "scrypt$99999999999$8$1$AAAA$AAAA", "scrypt$16384$8$1$!$!"] { assert!(!check_pin("739154", bad)) }
    }

    #[test]
    fn easy_pins_are_refused() {
        for bad in ["", "12345", "111111", "123456", "987654", &"x1".repeat(40)] { assert!(pin_problem(bad).is_some(), "{bad}") }
        for good in ["739154", "correct horse", "ąęśćżź"] { assert_eq!(pin_problem(good), None, "{good}") }
    }

    #[test]
    fn settings_survive_damage_and_keep_what_they_dont_know() {
        let d = dir();
        let mut s = Store::at(d.join("Ghost"), "STUDY");
        assert_eq!(s.load_from(&d), Loaded { first_run: true, moved_pin: false });
        assert_eq!(s.name(), "Study");
        s.note("fromTheFuture", json!({"a": 1}));
        s.save(&json!({"machineName": " <Desk> ", "keepAwake": false, "pinHash": "sneaky"}));
        assert!(!s.has_pin(), "only a new PIN changes the PIN");
        fs::write(s.file(), "{ half").unwrap();
        let mut again = Store::at(d.join("Ghost"), "STUDY");
        assert!(!again.load_from(&d).first_run);
        assert_eq!((again.name().as_str(), again.is("keepAwake")), ("Desk", false));
        assert_eq!(again.all["fromTheFuture"], json!({"a": 1}));
        // Both damaged: Ghost starts afresh, and what was there is still there.
        for f in [s.file(), s.spare()] { fs::write(f, "{ half").unwrap() }
        let mut fresh = Store::at(d.join("Ghost"), "STUDY");
        assert!(fresh.load_from(&d).first_run && fresh.persist());
        for f in ["settings.json.unreadable", "settings.json.bak.unreadable"] { assert_eq!(fs::read_to_string(d.join("Ghost").join(f)).unwrap(), "{ half") }
        fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn neonjump_settings_move_over_and_lose_their_plain_pin() {
        let d = dir();
        let old = d.join("NeonJump").join("settings.json");
        fs::create_dir_all(old.parent().unwrap()).unwrap();
        fs::write(&old, r#"{"machineId":"Workshop","pin":"482913","autoHost":false,"other":1}"#).unwrap();
        let mut s = Store::at(d.join("Ghost"), "pc");
        assert_eq!(s.load_from(&d), Loaded { first_run: true, moved_pin: true });
        assert!(check_pin("482913", &s.pin_hash()));
        assert_eq!((s.name().as_str(), s.is("autoShare")), ("Workshop", false));
        let left = fs::read_to_string(&old).unwrap();
        assert!(!left.contains("482913") && left.contains("other"));
        fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn the_last_devices_are_kept_once_each() {
        let d = dir();
        let mut s = Store::at(d.clone(), "pc");
        for i in 0..7u64 { s.remember(Visit { name: format!("D{}", i % 6), address: "10.0.0.2".into(), at: i + 1, ..Default::default() }, false) }
        let r = s.recent();
        assert_eq!(r.len(), 5);
        assert_eq!((r[0].name.as_str(), r[0].at), ("D0", 7));
        assert_eq!(r.iter().filter(|v| v.name == "D0").count(), 1);
        fs::remove_dir_all(d).unwrap();
    }
}
