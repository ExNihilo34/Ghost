//! Ghost 2 kept its computers inside its built-in browser. This brings them over, once.
//!
//! The browser's storage is a small database (LevelDB). It is copied first and only the copy is
//! read, so nothing there can change.
use super::book::{Computer, Prefs};
use crate::log;
use crate::util::clean_text;
use rusty_leveldb::{DB, LdbIterator, Options};
use serde_json::Value;
use std::path::Path;

/// → the computers, newest use first in time, and the viewer's settings.
pub fn import(app_data: &Path) -> (Vec<Computer>, Option<Prefs>) {
    let from = app_data.join("Ghost").join("Local Storage").join("leveldb");
    if !from.is_dir() { return (vec![], None) }
    let copy = crate::util::data_dir().join(format!("import-{}", crate::util::hex(&crate::util::random::<6>())));
    let got = (|| -> Result<_, String> {
        std::fs::create_dir_all(&copy).map_err(|e| e.to_string())?;
        for f in std::fs::read_dir(&from).map_err(|e| e.to_string())?.flatten() {
            if f.file_name() != "LOCK" && f.metadata().is_ok_and(|m| m.is_file() && m.len() < 64 << 20) { std::fs::copy(f.path(), copy.join(f.file_name())).map_err(|e| e.to_string())?; }
        }
        read(&copy)
    })();
    let _ = std::fs::remove_dir_all(&copy);
    got.unwrap_or_else(|e| { log!("The computers from Ghost 2 couldn't be read: {e}"); (vec![], None) })
}
fn read(dir: &Path) -> Result<(Vec<Computer>, Option<Prefs>), String> {
    let mut db = DB::open(dir, Options { create_if_missing: false, ..Default::default() }).map_err(|e| e.to_string())?;
    let mut it = db.new_iter().map_err(|e| e.to_string())?;
    let (mut list, mut prefs): (Vec<Computer>, _) = (vec![], None);
    while let Some((k, v)) = it.next() {
        // Only what Ghost's own window kept, not pages opened from other computers.
        let Some(k) = k.strip_prefix(b"_http://127.0.0.1:") else { continue };
        let what = |name: &[u8]| k.ends_with(name) && k[..k.len() - name.len()].ends_with(&[0, 1]);
        if what(b"ghost.computers") && let Some(v) = value(&v) { for c in v.as_array().into_iter().flatten().filter_map(computer) { if !list.iter().any(|x| x.addr == c.addr) { list.push(c) } } }
        else if what(b"ghost.settings") && let Some(v) = value(&v) { prefs = Some(settings(&v)) }
    }
    Ok((list, prefs))
}
// One byte says how the text is written: 0 is UTF-16, 1 is one byte a letter.
fn value(v: &[u8]) -> Option<Value> {
    let (kind, v) = v.split_first()?;
    let s = match kind { 0 => String::from_utf16(&v.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect::<Vec<_>>()).ok()?, 1 => v.iter().map(|b| *b as char).collect(), _ => return None };
    serde_json::from_str(&s).ok()
}
fn computer(v: &Value) -> Option<Computer> {
    let t = |k: &str| v[k].as_str().unwrap_or("");
    let addr = super::book::parse_address(t("addr"))?.into_iter().next()?;
    let id: String = t("id").chars().filter(char::is_ascii_alphanumeric).take(32).collect();
    let mut c = Computer {
        id: if id.is_empty() { crate::util::hex(&crate::util::random::<8>()) } else { id }, name: clean_text(t("name"), 60), addr, pin: String::new(), last_used: v["lastUsed"].as_f64().unwrap_or(0.0).max(0.0) as u64,
        platform: if ["win32", "darwin", "linux"].contains(&t("platform")) { t("platform").into() } else { String::new() },
        macs: v["macs"].as_array().into_iter().flatten().filter_map(Value::as_str).filter(|m| crate::host::net::parse_mac(m).is_some()).take(4).map(String::from).collect(), auto_fit: v["autoFit"] == true, seen: String::new(),
    };
    if !t("pin").is_empty() { c.keep_pin(Some(t("pin"))) }
    Some(c)
}
fn settings(v: &Value) -> Prefs {
    let d = Prefs::default();
    let on = |k: &str, or: bool| v[k].as_bool().unwrap_or(or);
    let q = v["quality"].as_str().filter(|q| ["auto", "sharp", "smooth", "saver"].contains(q)).map_or(d.quality, String::from);
    Prefs { quality: q, sound: on("sound", d.sound), actual_size: v["scale"] == "actual", clipboard: on("clipboardSync", d.clipboard), my_shortcuts: on("macShortcuts", d.my_shortcuts), start_with: v["startWith"].as_str().unwrap_or("").into() }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn computers_come_over_with_their_pin() {
        let root = std::env::temp_dir().join(format!("ghost-old-{}", crate::util::hex(&crate::util::random::<6>())));
        let dir = root.join("Ghost/Local Storage/leveldb");
        std::fs::create_dir_all(&dir).unwrap();
        {
            let mut db = DB::open(&dir, Options::default()).unwrap();
            let list = r#"[{"id":"ab12","name":"Büro","addr":"http://10.0.0.7:3000","pin":"synthetic-9","lastUsed":1766000000000,"platform":"darwin","macs":["aa:bb:cc:dd:ee:ff","x"],"autoFit":true},{"addr":"::"},7]"#;
            let wide: Vec<u8> = std::iter::once(0).chain(list.encode_utf16().flat_map(u16::to_le_bytes)).collect();
            db.put(b"_http://127.0.0.1:3000\x00\x01ghost.computers", &wide).unwrap();
            db.put(b"_http://127.0.0.1:3000\x00\x01ghost.settings", b"\x01{\"quality\":\"sharp\",\"sound\":false,\"scale\":\"actual\"}").unwrap();
            db.put(b"_http://10.9.9.9:3000\x00\x01ghost.computers", b"\x01[{\"addr\":\"http://1.1.1.1:3000\"}]").unwrap();
            db.flush().unwrap();
        }
        let (list, prefs) = import(&root);
        assert_eq!(list.len(), 1, "{list:?}");
        let c = &list[0];
        assert_eq!((c.id.as_str(), c.name.as_str(), c.platform.as_str(), c.macs.len(), c.auto_fit), ("ab12", "Büro", "darwin", 1, true));
        assert_eq!(c.open_pin().as_deref(), Some("synthetic-9"));
        let p = prefs.unwrap();
        assert_eq!((p.quality.as_str(), p.sound, p.actual_size, p.clipboard), ("sharp", false, true, true));
        assert_eq!(import(Path::new("/nowhere")).0.len(), 0);
        let _ = std::fs::remove_dir_all(root);
    }
}
