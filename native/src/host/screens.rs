//! This computer's screens. Which one is being shown, where on it the pointer goes, and (on
//! Windows) changing its size to suit the connected device. A changed size is always put back.
use super::displaymode::{Mode, best_fit, menu_modes};
use crate::log;
use crate::platform::{self, Capture, Screen};
use crate::util::Locked;
use serde_json::{Value, json};
use std::collections::BTreeSet;
use std::sync::Mutex;

#[derive(Default)]
struct State { list: Vec<Screen>, active: String, changed: BTreeSet<String> }
#[derive(Default)]
pub struct Screens { s: Mutex<State> }

impl State {
    fn shown(&self) -> Option<&Screen> { self.list.iter().find(|d| d.id == self.active).or_else(|| self.list.iter().find(|d| d.primary)).or(self.list.first()) }
}

impl Screens {
    pub fn new() -> Self { Self::default() }
    /// Looks again which screens there are. False when there is none.
    pub fn refresh(&self) -> bool {
        let list = platform::screens();
        let mut s = self.s.get();
        s.list = list;
        // The shown screen was unplugged: fall back to the main one.
        if let Some(id) = s.shown().map(|d| d.id.clone()) { s.active = id }
        !s.list.is_empty()
    }
    pub fn select(&self, id: &str) {
        let mut s = self.s.get();
        if s.list.iter().any(|d| d.id == id) { s.active = id.into() }
    }
    pub fn point(&self, nx: f64, ny: f64) -> (i32, i32) {
        let s = self.s.get();
        let Some(d) = s.shown() else { return (0, 0) };
        (d.x + (nx * (d.width as f64 - 1.0)).round() as i32, d.y + (ny * (d.height as f64 - 1.0)).round() as i32)
    }
    pub fn capture(&self) -> Result<Box<dyn Capture>, String> {
        self.refresh();
        let shown = self.s.get().shown().cloned().ok_or("no screen was found")?;
        platform::capture(&shown)
    }
    /// The list a viewer shows.
    pub fn describe(&self) -> Value {
        let s = self.s.get();
        let list: Vec<Value> = s.list.iter().enumerate().map(|(i, d)| json!({
            "id": d.id, "label": if d.label.is_empty() { format!("Display {}", i + 1) } else { d.label.clone() }, "primary": d.primary, "index": i + 1,
            "bounds": {"x": d.x, "y": d.y, "width": d.width, "height": d.height}, "pixels": {"width": d.width, "height": d.height},
        })).collect();
        json!({"type": "displays", "activeId": s.shown().map(|d| &d.id), "displays": list})
    }

    /// Lists or changes the shown screen's size. op: list, fit, set or reset.
    pub fn size(&self, op: &str, want: Mode) -> Value {
        let no = |e: &str| json!({"ok": false, "supported": true, "error": e});
        let Some(shown) = self.s.get().shown().cloned() else { return no("Ghost couldn’t tell which screen this is.") };
        let Some(modes) = platform::modes(&shown) else { return json!({"ok": false, "supported": false}) };
        let tell = |d: &Screen, more: Value| {
            let mut v = json!({"ok": true, "supported": true, "width": d.width, "height": d.height, "changed": self.s.get().changed.contains(&d.id), "modes": menu_modes(&modes)});
            for (k, x) in more.as_object().into_iter().flatten() { v[k] = x.clone() }
            v
        };
        let done = match op {
            "list" => return tell(&shown, json!({})),
            "reset" => { let r = platform::reset_mode(&shown.id); if r.is_ok() { self.s.get().changed.remove(&shown.id); } r }
            _ => {
                let to = if op == "fit" { best_fit(&modes, want) } else { modes.iter().copied().find(|m| *m == want) };
                let Some(to) = to else { return tell(&shown, json!({"ok": false, "error": "This screen has no size like that."})) };
                if (to.width, to.height) == (shown.width, shown.height) { return tell(&shown, json!({"same": true})) }
                let r = platform::set_mode(&shown.id, to);
                if r.is_ok() { log!("Screen set to {}×{} for the connected device", to.width, to.height); self.s.get().changed.insert(shown.id.clone()); }
                r
            }
        };
        self.refresh();
        let after = self.s.get().shown().cloned().unwrap_or(shown);
        match done { Ok(()) => tell(&after, json!({})), Err(e) => tell(&after, json!({"ok": false, "error": e})) }
    }
    /// Puts back every screen Ghost changed.
    pub fn restore(&self) {
        let ids = std::mem::take(&mut self.s.get().changed);
        for id in &ids { match platform::reset_mode(id) { Ok(()) => log!("Screen put back to its normal size"), Err(e) => log!("Screen restore failed: {e}") } }
        if !ids.is_empty() { self.refresh(); }
    }
}
