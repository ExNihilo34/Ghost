//! The computers this one can control: where they are, their PIN if you want it remembered, and how
//! each is doing right now. Kept in computers.json next to Ghost's other settings.
use crate::log;
use crate::platform;
use crate::util::{Locked, clean_text, data_dir, hex, now_ms, random, write_atomic};
use base64::{Engine, engine::general_purpose::STANDARD as B64};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

pub const PORT: u16 = 3000;

#[derive(Clone, Default, Serialize, Deserialize, Debug, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct Computer {
    pub id: String, pub name: String, pub addr: String,
    /// The remembered PIN, locked with this Windows account's own key (base64). Empty: ask each time.
    pub pin: String,
    pub last_used: u64, pub platform: String, pub macs: Vec<String>, pub auto_fit: bool, pub seen: String,
}
impl Computer {
    pub fn title(&self) -> String { if self.name.is_empty() { pretty(&self.addr) } else { self.name.clone() } }
    pub fn open_pin(&self) -> Option<String> { String::from_utf8(platform::unprotect(&B64.decode(&self.pin).ok().filter(|p| !p.is_empty())?)?).ok() }
    pub fn keep_pin(&mut self, pin: Option<&str>) { self.pin = pin.and_then(|p| platform::protect(p.as_bytes())).map(|p| B64.encode(p)).unwrap_or_default() }
}
#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(default, rename_all = "camelCase")]
pub struct Prefs { pub quality: String, pub sound: bool, pub actual_size: bool, pub clipboard: bool, pub my_shortcuts: bool,
    /// The computer to connect to when the list opens.
    pub start_with: String }
impl Default for Prefs { fn default() -> Self { Self { quality: "auto".into(), sound: true, actual_size: false, clipboard: true, my_shortcuts: true, start_with: String::new() } } }

#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Book { pub computers: Vec<Computer>, pub prefs: Prefs, #[serde(skip)] at: PathBuf }
impl Book {
    pub fn open() -> Self {
        let at = data_dir().join("computers.json");
        let read = |p: &PathBuf| std::fs::read(p).ok().and_then(|b| serde_json::from_slice::<Book>(&b).ok());
        let mut b = match read(&at) {
            Some(b) => b,
            None => {
                // Never write over a list that can't be read.
                if at.exists() { let _ = std::fs::rename(&at, at.with_extension("unreadable.json")); log!("computers.json couldn't be read; it was set aside") }
                let mut b = Book::default();
                let (list, prefs) = super::old::import(&crate::util::app_data());
                if !list.is_empty() { log!("Brought {} computer(s) over from Ghost 2", list.len()) }
                b.computers = list;
                if let Some(p) = prefs { b.prefs = p }
                b
            }
        };
        b.computers.retain(|c| !c.addr.is_empty() && !c.id.is_empty());
        b.at = at;
        if !b.computers.is_empty() && !b.at.exists() { b.save() }
        b
    }
    #[cfg(test)]
    pub fn of(computers: Vec<Computer>) -> Self { Self { computers, ..Default::default() } }
    pub fn save(&self) {
        if self.at.as_os_str().is_empty() { return }
        if let Err(e) = write_atomic(&self.at, &serde_json::to_vec_pretty(self).unwrap_or_default()) { log!("The computers couldn't be saved: {e}") }
    }
    pub fn get(&mut self, id: &str) -> Option<&mut Computer> { self.computers.iter_mut().find(|c| c.id == id) }
    pub fn add(&mut self, addr: &str, name: &str) -> String {
        if let Some(c) = self.computers.iter_mut().find(|c| c.addr == addr) { if !name.is_empty() { c.name = name.into() } return c.id.clone() }
        let id = hex(&random::<8>());
        self.computers.push(Computer { id: id.clone(), name: clean_text(name, 60), addr: addr.into(), ..Default::default() });
        id
    }
    /// The one used last comes first.
    pub fn sorted(&self) -> Vec<Computer> { let mut l = self.computers.clone(); l.sort_by_key(|c| std::cmp::Reverse(c.last_used)); l }
}
pub fn picture_of(id: &str) -> PathBuf { data_dir().join("pictures").join(format!("{}.png", id.chars().filter(char::is_ascii_alphanumeric).take(32).collect::<String>())) }

/// What people type ("100.101.102.103", "study-pc", "study-pc:3000", a whole address) → where to look, in order.
pub fn parse_address(typed: &str) -> Option<Vec<String>> {
    let s: String = typed.split_whitespace().collect();
    let (scheme, rest) = match s.split_once("://") { Some((a, b)) => (Some(match a.to_lowercase().as_str() { "http" | "ws" => "http", "https" | "wss" => "https", _ => return None }), b), None => (None, s.as_str()) };
    let rest = rest.split(['/', '?', '#']).next()?.to_lowercase();
    let (host, port) = if let Some(r) = rest.strip_prefix('[') { let (h, p) = r.split_once(']')?; (format!("[{h}]"), p.strip_prefix(':').map(String::from)) }
        else { match rest.split_once(':') { Some((h, p)) => (h.to_string(), Some(p.to_string())), None => (rest.clone(), None) } };
    let port: Option<u16> = match port { Some(p) => Some(p.parse().ok().filter(|p| *p > 0)?), None => None };
    let plain = |c: char| c.is_ascii_alphanumeric() || c == '.' || c == '-';
    let six = host.starts_with('[') && host[1..host.len() - 1].parse::<std::net::Ipv6Addr>().is_ok();
    if host.is_empty() || host.len() > 253 || !(six || host.chars().all(plain)) { return None }
    let with = |sch: &str, p: u16| if (sch, p) == ("https", 443) || (sch, p) == ("http", 80) { format!("{sch}://{host}") } else { format!("{sch}://{host}:{p}") };
    Some(match (scheme, port) {
        (Some("https"), p) => vec![with("https", p.unwrap_or(443))],
        (Some(_), p) => vec![with("http", p.unwrap_or(PORT))],
        (None, Some(p)) => if [443, 8443, 10000].contains(&p) { vec![with("https", p), with("http", p)] } else { vec![with("http", p)] },
        (None, None) => if host.ends_with(".ts.net") { vec![with("https", 443), with("http", PORT)] } else { vec![with("http", PORT)] },
    })
}
pub fn pretty(addr: &str) -> String {
    let a = addr.strip_prefix("http://").or(addr.strip_prefix("https://")).unwrap_or(addr);
    if addr.starts_with("http://") { a.strip_suffix(":3000").unwrap_or(a).into() } else { a.into() }
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum State { Looking, Online, Busy, Paused, Outdated, Offline }
#[derive(Clone, Debug)]
pub struct Seen { pub state: State }
/// Is a Ghost answering at this address?
pub fn probe(addr: &str, wait: Duration) -> Seen {
    let agent: ureq::Agent = ureq::Agent::config_builder().timeout_global(Some(wait)).http_status_as_error(false).user_agent("Ghost").proxy(None).build().into();
    let none = |state| Seen { state };
    let Ok(mut r) = agent.get(format!("{addr}/api/info")).call() else { return none(State::Offline) };
    let v: Value = r.body_mut().with_config().limit(64 * 1024).read_to_vec().ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
    if v["app"] != "ghost" { return none(State::Outdated) }
    Seen { state: if v["busy"] == true { State::Busy } else if v["sharing"] == true { State::Online } else { State::Paused } }
}

/// Looks at every computer again and again while the list is on screen.
#[derive(Clone, Default)]
pub struct Watch(Arc<Mutex<HashMap<String, (Seen, Instant, bool)>>>);
impl Watch {
    pub fn state(&self, addr: &str) -> Option<Seen> { self.0.get().get(addr).filter(|s| s.0.state != State::Looking).map(|s| s.0.clone()) }
    pub fn set(&self, addr: &str, seen: Seen) { self.0.get().insert(addr.into(), (seen, Instant::now(), false)); }
    pub fn forget(&self) { for s in self.0.get().values_mut() { if let Some(t) = Instant::now().checked_sub(Duration::from_secs(60)) { s.1 = t } } }
    pub fn look(&self, list: &[Computer], wake: impl Fn() + Clone + Send + 'static) {
        let mut g = self.0.get();
        for c in list {
            let due = g.get(&c.addr).is_none_or(|s| !s.2 && s.1.elapsed() > Duration::from_secs(if s.0.state == State::Offline { 9 } else { 5 }));
            if !due { continue }
            let was = g.get(&c.addr).map(|s| s.0.clone()).unwrap_or(Seen { state: State::Looking });
            g.insert(c.addr.clone(), (was, Instant::now(), true));
            let (me, addr, wake) = (self.clone(), c.addr.clone(), wake.clone());
            std::thread::spawn(move || { let s = probe(&addr, Duration::from_millis(4500)); me.0.get().insert(addr, (s, Instant::now(), false)); wake() });
        }
    }
}
pub fn when(ts: u64) -> String {
    if ts == 0 { return "Not used yet".into() }
    match now_ms().saturating_sub(ts) / 60_000 { 0..2 => "Used just now".into(), m @ 2..60 => format!("Used {m} min ago"), m @ 60..1440 => format!("Used {} h ago", m / 60), m if m < 2880 => "Used yesterday".into(), m => format!("Used {} days ago", m / 1440) }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn addresses_as_people_type_them() {
        let one = |s: &str| parse_address(s).map(|v| v.join(" "));
        assert_eq!(one(" 100.101.102.103 ").unwrap(), "http://100.101.102.103:3000");
        assert_eq!(one("Study-PC").unwrap(), "http://study-pc:3000");
        assert_eq!(one("study-pc:3131").unwrap(), "http://study-pc:3131");
        assert_eq!(one("http://10.0.0.5:3000/?x=1").unwrap(), "http://10.0.0.5:3000");
        assert_eq!(one("https://pc.tail1.ts.net/").unwrap(), "https://pc.tail1.ts.net");
        assert_eq!(one("pc.tail1.ts.net").unwrap(), "https://pc.tail1.ts.net http://pc.tail1.ts.net:3000");
        assert_eq!(one("[fd7a::1]:3000").unwrap(), "http://[fd7a::1]:3000");
        for bad in ["", "ftp://x", "a b!c", "pc:0", "pc:99999", "pc:x", "[zz]"] { assert_eq!(one(bad), None, "{bad}") }
        assert_eq!(pretty("http://10.0.0.5:3000"), "10.0.0.5");
        assert_eq!(pretty("https://pc.ts.net"), "pc.ts.net");
    }
    #[test]
    fn a_remembered_pin_comes_back_and_can_be_forgotten() {
        let mut c = Computer::default();
        c.keep_pin(Some("synthetic-1"));
        assert_eq!(c.open_pin().as_deref(), Some("synthetic-1"));
        c.keep_pin(None);
        assert_eq!((c.pin.as_str(), c.open_pin()), ("", None));
    }
    #[test]
    fn the_same_address_is_one_computer() {
        let mut b = Book::default();
        let a = b.add("http://a:3000", "One");
        assert_eq!(b.add("http://a:3000", "Two"), a);
        assert_eq!((b.computers.len(), b.computers[0].name.as_str()), (1, "Two"));
    }
}
