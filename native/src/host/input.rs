//! Turns a viewer's mouse, keyboard and touch input into real input on this computer.
//!
//! Everything runs in order on one thread. What presses the keys is a `Hands`: the real one is in
//! platform/, the tests use a pretend one that writes down what would be pressed.
use super::keymap::{Key, Role, by_char, by_code, by_name, role};
use crate::log;
use crate::util::Locked;
use serde_json::Value;
use std::collections::{HashSet, VecDeque};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

const MAX_TEXT: usize = 20_000;
pub const MAX_CLIPBOARD: usize = 1_000_000;
const MAX_QUEUED: usize = 2000;
const DOUBLE_PRESS: Duration = Duration::from_millis(60);      // a second press this soon is a stutter, not a click
const PASTE_SETTLE: Duration = Duration::from_millis(30);      // time for the clipboard to reach other programs
const QUIET: Duration = Duration::from_secs(4);                // held keys are let go when a device is silent this long

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Button { Left, Middle, Right }

pub trait Hands: Send {
    fn move_to(&mut self, x: i32, y: i32);
    fn button(&mut self, b: Button, down: bool);
    /// Whole notches; positive is right and down.
    fn scroll(&mut self, dx: i32, dy: i32);
    /// False when this computer has no such key.
    fn key(&mut self, key: Key, down: bool) -> bool;
    /// Types any character, also ones no key has.
    fn text(&mut self, text: &str);
    /// A Mac: ⌘ goes with C, V and X, and `scroll` gets pixels instead of notches.
    fn mac(&self) -> bool { false }
}

/// What input needs from the rest of Ghost.
pub trait World: Send + Sync {
    /// 0..1 across the shown screen → where the pointer goes.
    fn point(&self, nx: f64, ny: f64) -> (i32, i32);
    fn set_clipboard(&self, text: String);
    /// A copy or cut shortcut just reached this computer.
    fn copied(&self) {}
}

enum Job { Event(Value), Move(f64, f64), LetGo, Do(Box<dyn FnOnce() + Send>) }

#[derive(Default)]
struct Queue { jobs: VecDeque<Job>, stopped: bool, last: Option<Instant>, holding: bool }

#[derive(Clone)]
pub struct Input { q: Arc<(Mutex<Queue>, Condvar)> }

fn number(v: &Value, k: &str) -> Option<f64> { v.get(k)?.as_f64().filter(|n| n.is_finite()) }
fn text<'a>(v: &'a Value, k: &str) -> &'a str { v.get(k).and_then(Value::as_str).unwrap_or("") }
/// At most `max` characters.
pub fn cut(s: &str, max: usize) -> &str { s.char_indices().nth(max).map_or(s, |(i, _)| &s[..i]) }

impl Input {
    pub fn new(hands: Box<dyn Hands>, world: Arc<dyn World>) -> Self {
        let q = Arc::new((Mutex::new(Queue::default()), Condvar::new()));
        let mine = q.clone();
        std::thread::Builder::new().name("input".into()).spawn(move || Worker { hands, world, held: vec![], buttons: vec![], ignored: HashSet::new(), pressed: Default::default(), unknown: HashSet::new(), rest: (0.0, 0.0) }.run(&mine)).expect("a thread");
        Input { q }
    }
    fn add(&self, job: Job) {
        self.q.0.get().jobs.push_back(job);
        self.q.1.notify_one();
    }

    /// Handles one event from the viewer. Returns at once; input happens in order.
    pub fn push(&self, evt: Value) {
        let Some(kind) = evt.get("type").and_then(Value::as_str) else { return };
        let mut q = self.q.0.get();
        q.last = Some(Instant::now());
        match kind {
            "ping" => return,
            "mousemove" => {
                let (Some(x), Some(y)) = (number(&evt, "x"), number(&evt, "y")) else { return };
                // Moves only matter at their newest position: change the one that waits, never a backlog.
                if let Some(Job::Move(mx, my)) = q.jobs.back_mut() { (*mx, *my) = (x, y) } else { q.jobs.push_back(Job::Move(x, y)) }
            }
            _ => {
                // A flood can't pile up forever, but letting go always gets through.
                if q.jobs.len() > MAX_QUEUED && !matches!(kind, "release-all" | "keyup" | "mouseup") { return }
                // A press or release brings its own position: the move that waits isn't needed anymore.
                if matches!(kind, "mousedown" | "mouseup") && number(&evt, "x").is_some() && number(&evt, "y").is_some() && matches!(q.jobs.back(), Some(Job::Move(..))) { q.jobs.pop_back(); }
                q.jobs.push_back(Job::Event(evt));
            }
        }
        drop(q);
        self.q.1.notify_one();
    }
    pub fn release_all(&self) { self.add(Job::LetGo) }
    /// Runs something once everything pushed so far has happened.
    pub fn after(&self, f: impl FnOnce() + Send + 'static) { self.add(Job::Do(Box::new(f))) }
    /// Waits (not for long) until everything pushed so far has happened.
    pub fn settle(&self, at_most: Duration) {
        let (tx, rx) = std::sync::mpsc::channel();
        self.after(move || { let _ = tx.send(()); });
        let _ = rx.recv_timeout(at_most);
    }
    #[cfg(test)]
    fn holding(&self) -> bool { self.settle(Duration::from_secs(5)); self.q.0.get().holding }
}

struct Worker {
    hands: Box<dyn Hands>,
    world: Arc<dyn World>,
    held: Vec<(String, Key)>,          // the name it was sent under, and the key it pressed
    buttons: Vec<Button>,
    ignored: HashSet<Button>,
    pressed: [Option<Instant>; 3],
    unknown: HashSet<Key>,             // keys this computer doesn't have (told once in the log)
    rest: (f64, f64),
}

impl Worker {
    fn run(mut self, q: &(Mutex<Queue>, Condvar)) {
        loop {
            let mut g = q.0.get();
            g.holding = !self.held.is_empty() || !self.buttons.is_empty();
            while g.jobs.is_empty() && !g.stopped {
                if !g.holding { g = q.1.wait(g).unwrap_or_else(|e| e.into_inner()); continue }
                // Something is held down and the device went quiet (it slept, lost its connection, or
                // its tab closed): let go, so nothing here stays stuck.
                let quiet = g.last.map_or(QUIET, |t| t.elapsed());
                if quiet >= QUIET { g.jobs.push_back(Job::LetGo); log!("Remote device went quiet: releasing held keys and buttons"); break }
                g = q.1.wait_timeout(g, QUIET - quiet).unwrap_or_else(|e| e.into_inner()).0;
            }
            if g.stopped { return }
            let Some(job) = g.jobs.pop_front() else { continue };
            drop(g);
            match job {
                Job::Move(x, y) => self.move_to(x, y),
                Job::LetGo => self.let_go(),
                Job::Do(f) => f(),
                Job::Event(e) => self.handle(&e),
            }
        }
    }

    // ---------- pointer ----------
    fn move_to(&mut self, nx: f64, ny: f64) {
        let (x, y) = self.world.point(nx.clamp(0.0, 1.0), ny.clamp(0.0, 1.0));
        self.hands.move_to(x, y);
    }
    // Without a position it happens where the pointer is now.
    fn move_with(&mut self, e: &Value) {
        if let (Some(x), Some(y)) = (number(e, "x"), number(e, "y")) { self.move_to(x, y) }
    }
    fn button_of(e: &Value) -> Option<Button> {
        match e.get("button")?.as_u64()? { 0 => Some(Button::Left), 1 => Some(Button::Middle), 2 => Some(Button::Right), _ => None }
    }
    fn mouse_down(&mut self, e: &Value) {
        let Some(b) = Self::button_of(e) else {
            match e.get("button").and_then(Value::as_u64) {      // the mouse's own "back" and "forward" buttons
                Some(3) => self.press(if self.hands.mac() { &["MetaLeft", "BracketLeft"] } else { &["AltLeft", "ArrowLeft"] }),
                Some(4) => self.press(if self.hands.mac() { &["MetaLeft", "BracketRight"] } else { &["AltLeft", "ArrowRight"] }),
                _ => {}
            }
            return;
        };
        self.move_with(e);
        // Ignore a press while that button is already down, or one that repeats within a blink of
        // the last press: the system would turn either into a double-click.
        let last = &mut self.pressed[b as usize];
        if self.buttons.contains(&b) || last.is_some_and(|t| t.elapsed() < DOUBLE_PRESS) { self.ignored.insert(b); return }
        *last = Some(Instant::now());
        self.buttons.push(b);
        self.hands.button(b, true);
    }
    fn mouse_up(&mut self, e: &Value) {
        let Some(b) = Self::button_of(e) else { return };
        self.move_with(e);
        if self.ignored.remove(&b) { return }
        if let Some(i) = self.buttons.iter().position(|x| *x == b) { self.buttons.remove(i); self.hands.button(b, false) }
    }
    // Viewers send about 100 per wheel "notch". Whole notches only: many programs ignore less. The
    // rest is kept for next time.
    fn scroll(&mut self, dx: f64, dy: f64) {
        if self.hands.mac() {
            // What is less than a pixel is kept as well.
            let px = |rest: &mut f64, d: f64| { *rest += d; let n = rest.round(); *rest -= n; n.clamp(-1200.0, 1200.0) as i32 };
            let (x, y) = (px(&mut self.rest.0, dx), px(&mut self.rest.1, dy));
            if x != 0 || y != 0 { self.hands.scroll(x, y) }
            return;
        }
        let whole = |rest: &mut f64, d: f64| { *rest += d; let n = (*rest / 100.0).trunc(); *rest -= n * 100.0; n.clamp(-10.0, 10.0) as i32 };
        let (nx, ny) = (whole(&mut self.rest.0, dx), whole(&mut self.rest.1, dy));
        if nx != 0 || ny != 0 { self.hands.scroll(nx, ny) }
    }

    // ---------- keys ----------
    fn key(&mut self, k: Key, down: bool) -> bool {
        if self.unknown.contains(k) { return false }
        if self.hands.key(k, down) { return true }
        self.unknown.insert(k);
        log!("This computer has no \"{k}\" key");
        false
    }
    // A key, or several together (Ctrl+C): down in order, up in reverse.
    fn press(&mut self, keys: &[Key]) {
        let done: Vec<Key> = keys.iter().copied().filter(|k| self.key(k, true)).collect();
        for k in done.into_iter().rev() { self.key(k, false); }
    }
    /// The key that goes with C, V and X here.
    fn command(&self) -> (Key, Role) { if self.hands.mac() { ("MetaLeft", Role::Meta) } else { ("ControlLeft", Role::Control) } }
    fn holds(&self, r: Role) -> bool { self.held.iter().any(|(_, k)| role(k) == Some(r)) }
    fn holds_shortcut(&self) -> bool { [Role::Control, Role::Alt, Role::Meta].iter().any(|r| self.holds(*r)) }

    // What a viewer sent → the name to remember it by and the key, or None when it isn't a key here.
    fn resolve(&self, code: &str, name: &str) -> Option<(String, Key)> {
        if let Some(k) = by_code(code) { return Some((code.into(), k)) }
        if let Some(k) = by_name(name) { return Some((name.into(), k)) }
        if self.holds_shortcut() && let Some(k) = by_char(name) { return Some((format!("char:{}", name.to_lowercase()), k)) }
        None
    }
    fn key_down(&mut self, code: &str, name: &str) {
        if let Some((id, k)) = self.resolve(code, name) {
            if !self.key(k, true) { return }
            if !self.held.iter().any(|(i, _)| *i == id) { self.held.push((id, k)) }
            if matches!(k, "KeyC" | "KeyX") && self.holds(self.command().1) { self.world.copied() }
        } else if name.chars().count() == 1 { self.type_text(name) }      // a character with no key here (accents, emoji...)
    }
    fn key_up(&mut self, code: &str, name: &str) {
        let ch = format!("char:{}", name.to_lowercase());
        let Some(i) = [code, name, &ch].iter().filter(|n| !n.is_empty()).find_map(|n| self.held.iter().position(|(id, _)| id == n)) else { return };
        let (_, k) = self.held.remove(i);
        self.key(k, false);
        // Macs never send "key up" for a letter pressed while ⌘ is down: when the last shortcut
        // modifier is let go, let go of any letters still marked as held.
        if role(k).is_some() && !self.holds_shortcut() {
            let (keep, letters): (Vec<_>, Vec<_>) = std::mem::take(&mut self.held).into_iter().partition(|(_, k)| role(k).is_some());
            self.held = keep;
            for (_, k) in letters { self.key(k, false); }
        }
    }
    fn combo(&mut self, list: &Value) {
        let keys: Vec<Key> = list.as_array().into_iter().flatten().take(5).filter_map(Value::as_str).filter_map(|s| by_code(s).or_else(|| by_name(s)).or_else(|| by_char(s))).collect();
        if keys.is_empty() { return }
        self.press(&keys);
        if matches!(keys.last(), Some(&"KeyC" | &"KeyX")) && keys.iter().any(|k| role(k) == Some(self.command().1)) { self.world.copied() }
    }

    // ---------- text ----------
    // Line breaks and tabs are real keys; everything else is typed as it is, so the clipboard is
    // never touched.
    fn type_text(&mut self, raw: &str) {
        let s = cut(raw, MAX_TEXT).replace("\r\n", "\n").replace('\r', "\n");
        let mut run = String::new();
        for c in s.chars() {
            if !matches!(c, '\n' | '\t') { if c >= ' ' && c != '\u{7f}' { run.push(c) } continue }
            if !run.is_empty() { self.hands.text(&std::mem::take(&mut run)) }
            self.press(&[if c == '\n' { "Enter" } else { "Tab" }]);
        }
        if !run.is_empty() { self.hands.text(&run) }
    }
    fn paste(&mut self, value: &str) {
        if !value.is_empty() { self.world.set_clipboard(cut(value, MAX_CLIPBOARD).into()) }
        std::thread::sleep(PASTE_SETTLE);
        let (key, r) = self.command();
        if self.holds(r) { self.press(&["KeyV"]) } else { self.press(&[key, "KeyV"]) }
    }

    fn let_go(&mut self) {
        for (_, k) in std::mem::take(&mut self.held) { self.key(k, false); }
        for b in std::mem::take(&mut self.buttons) { self.hands.button(b, false) }
        self.ignored.clear();
        self.rest = (0.0, 0.0);
    }

    fn handle(&mut self, e: &Value) {
        match text(e, "type") {
            "mousedown" => self.mouse_down(e),
            "mouseup" => self.mouse_up(e),
            "wheel" => {
                if self.buttons.is_empty() { self.move_with(e) }
                self.scroll(number(e, "deltaX").unwrap_or(0.0), number(e, "deltaY").unwrap_or(0.0));
            }
            "keydown" => self.key_down(text(e, "code"), text(e, "key")),
            "keyup" => self.key_up(text(e, "code"), text(e, "key")),
            "tap" => if let Some((_, k)) = self.resolve(text(e, "code"), text(e, "key")) { self.press(&[k]) },
            "combo" => self.combo(&e["keys"]),
            "text" => self.type_text(text(e, "text")),
            "paste" => self.paste(text(e, "text")),
            "clipboard" => self.world.set_clipboard(cut(text(e, "text"), MAX_CLIPBOARD).into()),
            "release-all" => self.let_go(),
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    type Did = Arc<Mutex<Vec<String>>>;
    struct Pretend(Did, bool);
    impl Hands for Pretend {
        fn move_to(&mut self, x: i32, y: i32) { self.0.get().push(format!("move {x},{y}")) }
        fn button(&mut self, b: Button, down: bool) { self.0.get().push(format!("{b:?} {}", if down { "down" } else { "up" })) }
        fn scroll(&mut self, x: i32, y: i32) { self.0.get().push(format!("scroll {x},{y}")) }
        fn key(&mut self, k: Key, down: bool) -> bool { if k == "F24" { return false } self.0.get().push(format!("{k} {}", if down { "down" } else { "up" })); true }
        fn text(&mut self, t: &str) { self.0.get().push(format!("type {t}")) }
        fn mac(&self) -> bool { self.1 }
    }
    struct Desk(Did);
    impl World for Desk {
        fn point(&self, x: f64, y: f64) -> (i32, i32) { ((x * 1000.0).round() as i32, (y * 1000.0).round() as i32) }
        fn set_clipboard(&self, t: String) { self.0.get().push(format!("clipboard {t}")) }
        fn copied(&self) { self.0.get().push("copied".into()) }
    }
    struct C { input: Input, did: Did }
    fn on(mac: bool) -> C { let did = Did::default(); C { input: Input::new(Box::new(Pretend(did.clone(), mac)), Arc::new(Desk(did.clone()))), did } }
    fn make() -> C { on(false) }
    impl C {
        fn run(&self, events: &[Value]) -> Vec<String> {
            self.did.get().clear();
            // All at once, so that waiting moves can be seen to merge.
            let (go, wait) = std::sync::mpsc::channel::<()>();
            self.input.after(move || { let _ = wait.recv(); });
            for e in events { self.input.push(e.clone()) }
            go.send(()).unwrap();
            self.input.settle(Duration::from_secs(5));
            self.did.get().clone()
        }
    }
    fn down(code: &str, key: &str) -> Value { json!({"type": "keydown", "code": code, "key": key}) }
    fn up(code: &str, key: &str) -> Value { json!({"type": "keyup", "code": code, "key": key}) }
    fn mv(x: f64, y: f64) -> Value { json!({"type": "mousemove", "x": x, "y": y}) }

    #[test]
    fn moves_only_go_to_the_newest_spot_and_clicks_happen_where_they_were_made() {
        assert_eq!(make().run(&[mv(0.1, 0.1), mv(0.2, 0.2), json!({"type": "mousedown", "button": 0, "x": 0.5, "y": 5}), json!({"type": "mouseup", "button": 0, "x": 0.5, "y": 1})]),
            ["move 500,1000", "Left down", "move 500,1000", "Left up"]);
        assert_eq!(make().run(&[mv(0.1, 0.1), down("KeyA", "a"), json!({"type": "mousedown", "button": 0, "x": 0.2, "y": 0.2}), mv(0.4, 0.2)]),
            ["move 100,100", "KeyA down", "move 200,200", "Left down", "move 400,200"]);
    }
    #[test]
    fn a_stuttering_press_is_not_a_double_click_and_stray_releases_are_ignored() {
        let (d, u) = (json!({"type": "mousedown", "button": 0}), json!({"type": "mouseup", "button": 0}));
        assert_eq!(make().run(&[d.clone(), u.clone(), d, u, json!({"type": "mouseup", "button": 2})]), ["Left down", "Left up"]);
        assert_eq!(make().run(&[json!({"type": "mousedown", "button": 3})]), ["AltLeft down", "ArrowLeft down", "ArrowLeft up", "AltLeft up"]);
    }
    #[test]
    fn scrolling_goes_in_whole_notches() {
        let c = make();
        let w = |dx: f64, dy: f64| json!({"type": "wheel", "deltaX": dx, "deltaY": dy});
        assert!(c.run(&[w(0.0, 60.0)]).is_empty());
        assert_eq!(c.run(&[w(0.0, 60.0)]), ["scroll 0,1"]);
        assert_eq!(c.run(&[w(0.0, -120.0)]), ["scroll 0,-1"]);
        assert_eq!(c.run(&[w(250.0, 0.0)]), ["scroll 2,0"]);
        assert_eq!(c.run(&[w(1e300, 0.0)]), ["scroll 10,0"]);
    }
    #[test]
    fn copy_and_paste() {
        let paste = json!({"type": "paste", "text": "hi"});
        assert_eq!(make().run(std::slice::from_ref(&paste)), ["clipboard hi", "ControlLeft down", "KeyV down", "KeyV up", "ControlLeft up"]);
        assert_eq!(make().run(&[down("ControlLeft", ""), paste]), ["ControlLeft down", "clipboard hi", "KeyV down", "KeyV up"], "a held Ctrl isn't pressed twice");
        assert!(make().run(&[json!({"type": "combo", "keys": ["ControlLeft", "KeyC"]})]).contains(&"copied".into()));
        assert!(!make().run(&[json!({"type": "combo", "keys": ["MetaLeft", "KeyC"]})]).contains(&"copied".into()));
    }
    #[test]
    fn a_mac_gets_its_own_shortcuts_and_scrolls_smoothly() {
        assert_eq!(on(true).run(&[json!({"type": "paste", "text": "hi"})]), ["clipboard hi", "MetaLeft down", "KeyV down", "KeyV up", "MetaLeft up"]);
        assert!(on(true).run(&[down("MetaLeft", ""), down("KeyC", "c")]).contains(&"copied".into()));
        assert!(!on(true).run(&[down("ControlLeft", ""), down("KeyC", "c")]).contains(&"copied".into()), "Ctrl+C copies nothing on a Mac");
        assert_eq!(on(true).run(&[json!({"type": "mousedown", "button": 3})]), ["MetaLeft down", "BracketLeft down", "BracketLeft up", "MetaLeft up"]);
        let w = |dx: f64, dy: f64| json!({"type": "wheel", "deltaX": dx, "deltaY": dy});
        assert_eq!(on(true).run(&[w(0.0, 7.4), w(0.0, 0.4), w(-3.0, 0.0), w(0.0, 1e9)]), ["scroll 0,7", "scroll 0,1", "scroll -3,0", "scroll 0,1200"]);
    }
    #[test]
    fn letters_dont_stay_stuck_when_the_modifier_is_let_go() {
        assert_eq!(make().run(&[down("MetaLeft", ""), down("KeyC", "c"), up("MetaLeft", "")]), ["MetaLeft down", "KeyC down", "MetaLeft up", "KeyC up"]);
        assert_eq!(make().run(&[down("", "Control"), down("", "c"), up("", "c"), up("", "Control")]), ["ControlLeft down", "KeyC down", "copied", "KeyC up", "ControlLeft up"]);
    }
    #[test]
    fn any_text_is_typed_without_the_clipboard() {
        assert_eq!(make().run(&[json!({"type": "text", "text": "é!\r\nb\t😀"})]), ["type é!", "Enter down", "Enter up", "type b", "Tab down", "Tab up", "type 😀"]);
        assert_eq!(make().run(&[down("", "é")]), ["type é"]);
        assert_eq!(make().run(&[json!({"type": "text", "text": "x".repeat(30_000)})])[0].len(), "type ".len() + MAX_TEXT);
    }
    #[test]
    fn release_all_lets_go_of_everything() {
        let c = make();
        c.run(&[down("ShiftLeft", ""), down("KeyA", ""), json!({"type": "mousedown", "button": 0})]);
        assert!(c.input.holding());
        let mut did = c.run(&[json!({"type": "release-all"})]);
        did.sort();
        assert_eq!(did, ["KeyA up", "Left up", "ShiftLeft up"]);
        assert!(!c.input.holding());
        assert!(c.run(&[up("KeyA", ""), json!({"type": "mouseup", "button": 0})]).is_empty());
    }
    #[test]
    fn nonsense_does_no_harm() {
        let c = make();
        assert_eq!(c.run(&[down("F24", ""), up("F24", ""), down("KeyB", ""), up("KeyB", "")]), ["KeyB down", "KeyB up"]);
        assert!(c.run(&[json!(null), json!({"type": 7}), json!({"type": "mousedown", "button": "constructor"}), json!({"type": "combo", "keys": "KeyA"}), json!({"type": "text"}),
            json!({"type": "wheel", "deltaY": "x"}), json!({"type": "mousemove", "x": null, "y": 1}), json!({"type": "nope"}), json!({"type": "keydown"})]).is_empty());
    }
    #[test]
    fn a_flood_is_cut_off_but_letting_go_always_gets_through() {
        let c = make();
        let mut all = vec![down("ShiftLeft", "")];
        all.extend((0..5000).map(|_| json!({"type": "tap", "code": "KeyA"})));
        all.push(up("ShiftLeft", ""));
        let did = c.run(&all);
        assert_eq!(did.last().unwrap(), "ShiftLeft up");
        assert!(did.len() < 5000);
    }
}
