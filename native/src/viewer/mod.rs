//! Ghost's viewer: your other computers, and one of them on screen, under your mouse and keyboard.
pub mod book;
mod clip;
mod keys;
pub mod link;
mod old;
mod screen;

use crate::log;
use crate::ui::icons::{self, I};
use crate::ui::theme::*;
use crate::ui::widgets::*;
use crate::ui::{self, inset, rain::Rain, tool};
use crate::util::{clean_text, now_ms};
use book::{Book, Computer, State, Watch};
use eframe::egui::{self, Align, Color32, CornerRadius, Frame, Id, Key, Layout, Margin, Rect, Role, Sense, Stroke, StrokeKind, UiBuilder, Vec2, WidgetInfo, pos2, vec2};
use link::{FileNews, Link, News, Order, Start, Step, Why};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::Arc;
use std::sync::mpsc::Sender;
use std::time::{Duration, Instant};

pub fn run() {
    let asked = |k: &str| std::env::var(k).ok().filter(|_| crate::util::testing());
    let size = asked("GHOST_WINDOW_SIZE").and_then(|v| { let (w, h) = v.split_once('x')?; Some(vec2(w.parse().ok()?, h.parse().ok()?)) });
    ui::open("Ghost Viewer", size.unwrap_or(vec2(1180.0, 760.0)), false, move |cc| {
        let mut v = Viewer::new(&cc.egui_ctx, Book::open());
        if let Some(id) = asked("GHOST_CONNECT") { v.connect(&cc.egui_ctx, &id) }
        Box::new(v)
    });
}

/// Pixels (red, green, blue, see-through) → a PNG file.
pub fn png(w: usize, h: usize, rgba: &[u8]) -> Option<Vec<u8>> {
    let mut out = std::io::Cursor::new(vec![]);
    image::write_buffer_with_format(&mut out, rgba, w as u32, h as u32, image::ExtendedColorType::Rgba8, image::ImageFormat::Png).ok()?;
    Some(out.into_inner())
}

#[derive(Clone, PartialEq)]
enum Page { Home, Connecting { step: Step, failed: Option<Failed> }, Live }
#[derive(Clone, PartialEq)]
struct Failed { title: String, tips: Vec<String>, edit: bool }
/// Why the picture stands still.
#[derive(Clone, PartialEq)]
enum Trouble { Lost { paused: bool, since: Instant }, Over { title: String, text: String, again: Option<&'static str> } }

enum Dialog {
    Computer { id: Option<String>, name: String, addr: String, pin: String, show: bool, remember: bool, error: String },
    Pin { pin: String, show: bool, remember: bool, error: String },
    TakeOver(String),
    Remove(String),
}

/// What is known about the computer on screen.
#[derive(Default)]
struct Remote { welcome: Value, info: Value, displays: Value, host: Value, stats: Value, mode: Value, delay: Option<u32>, delays: Vec<f32>, kbps: Option<u32>, fps: u32, frames: u32, counted: Option<Instant>, loss: f32, link: &'static str, file: Option<FileNews>, updating: bool, fitted: bool, quiet: bool }

pub struct Viewer {
    book: Book, watch: Watch, page: Page, dialog: Option<Dialog>, trouble: Option<Trouble>,
    link: Option<Link>, clip: Option<Sender<clip::Clip>>, now: Computer, remote: Remote, tried_pin: Option<(String, bool)>, start: Option<String>,
    picture: Option<egui::TextureHandle>, last: Option<Arc<egui::ColorImage>>, small: HashMap<String, Option<egui::TextureHandle>>,
    hands: screen::Hands,
    rain: Rain, mark: egui::TextureHandle, toasts: Toasts, size: ui::Sized,
    /// Still free to connect by itself: nobody has touched anything.
    fresh: bool,
    waking: Option<Waking>, packet: fn(&[String]),
}
/// A computer that was asked to wake up. Ghost connects as soon as it answers.
struct Waking { id: String, since: Instant, sent: Instant }
const WAKE_FOR: Duration = Duration::from_secs(150);
fn wake_packet(macs: &[String]) {
    if crate::util::testing() { return log!("Would wake {}", macs.join(", ")) }
    let macs: Vec<_> = macs.iter().filter_map(|m| crate::host::net::parse_mac(m)).collect();
    std::thread::spawn(move || for m in macs { if let Err(e) = crate::host::net::wake(m, &crate::platform::cards()) { log!("Wake-up failed: {e}") } });
}

impl Viewer {
    pub fn new(ctx: &egui::Context, book: Book) -> Self {
        let still = crate::platform::reduced_motion();
        if still { ctx.global_style_mut(|s| s.animation_time = 0.0) }
        Self { book, watch: Watch::default(), page: Page::Home, dialog: None, trouble: None, link: None, clip: None, now: Computer::default(), remote: Remote::default(), tried_pin: None, start: None,
            picture: None, last: None, small: HashMap::new(), hands: Default::default(), rain: Rain::new(now_ms() as u32, still), mark: ui::mark(ctx), toasts: Toasts::default(), size: ui::Sized::new("Ghost Viewer"), fresh: true, waking: None, packet: wake_packet }
    }
    fn kind(&self) -> keys::Kind { keys::kind(&self.now.platform) }
    /// Ghost's texts are written for "the PC"; this says "Mac" when that is what you control.
    fn say(&self, t: &str) -> String { let n = self.kind().noun; if n == "PC" { t.into() } else { t.replace("this PC", "this Mac").replace("the PC", "the Mac").replace("The PC", "The Mac") } }

    // ---------- connecting ----------
    fn ask(&mut self, ctx: &egui::Context, id: &str) {
        let Some(c) = self.book.get(id).cloned() else { return };
        if self.watch.state(&c.addr).is_some_and(|s| s.state == State::Busy) { self.dialog = Some(Dialog::TakeOver(id.into())); return }
        self.connect(ctx, id);
    }
    pub fn connect(&mut self, ctx: &egui::Context, id: &str) {
        let Some(c) = self.book.get(id).cloned() else { return };
        self.leave();
        let wake = ctx.clone();
        let pin = c.open_pin().unwrap_or_default();
        self.tried_pin = (!pin.is_empty()).then(|| (pin.clone(), true));
        let p = &self.book.prefs;
        self.link = Some(Link::start(Start { addr: c.addr.clone(), pin, device: crate::platform::hostname(), quality: p.quality.clone(), sound: p.sound }, move || wake.request_repaint()));
        self.now = c;
        self.remote = Remote::default();
        self.trouble = None;
        self.dialog = None;
        self.page = Page::Connecting { step: Step::Reach, failed: None };
    }
    /// Ends the session, keeping its last picture for the list.
    fn leave(&mut self) {
        self.keep_picture();
        self.hands.reset();
        self.clip = None;
        self.link = None;       // says goodbye by itself
        self.picture = None;
        self.trouble = None;
        self.remote = Remote::default();
        if !self.now.addr.is_empty() { self.watch.forget() }
    }
    fn go_home(&mut self, ctx: &egui::Context) {
        let busy = self.watch.state(&self.now.addr);
        self.leave();
        // It needs a moment to notice; until then it would still say "in use".
        if let Some(mut s) = busy { s.state = if s.state == State::Busy { State::Online } else { s.state }; self.watch.set(&self.now.addr, s) }
        self.page = Page::Home;
        self.dialog = None;
        self.hands.full(ctx, false);
        ctx.send_viewport_cmd(egui::ViewportCommand::Title("Ghost Viewer".into()));
    }
    fn keep_picture(&mut self) {
        let Some(img) = self.last.take() else { return };
        let ([w, h], id) = (img.resolution(), self.now.id.clone());
        if w < 16 || h < 16 || id.is_empty() { return }
        let k = (1200.0f32 / w as f32).min(1.0);
        let (nw, nh) = (((w as f32 * k) as u32).max(1), ((h as f32 * k) as u32).max(1));
        let Some(full) = image::ImageBuffer::<image::Rgba<u8>, _>::from_raw(w as u32, h as u32, bytemuck::cast_slice::<Color32, u8>(img.pixels())) else { return };
        let small = image::imageops::thumbnail(&full, nw, nh);
        if let Some(p) = png(nw as usize, nh as usize, &small) && let Err(e) = crate::util::write_atomic(&book::picture_of(&id), &p) { log!("The last picture couldn't be kept: {e}") }
        self.small.remove(&id);
    }
    fn news(&mut self, ctx: &egui::Context) {
        let list: Vec<News> = self.link.as_ref().map(|l| l.news.try_iter().collect()).unwrap_or_default();
        for n in list { self.hear(ctx, n) }
        if let Some(l) = &self.link {
            if let Some(img) = crate::util::Locked::get(&l.shown.image).take() {
                let img = Arc::new(img);
                self.last = Some(img.clone());
                match &mut self.picture { Some(t) => t.set(img, egui::TextureOptions::LINEAR), None => self.picture = Some(ctx.load_texture("screen", img, egui::TextureOptions::LINEAR)) }
            }
            let r = &mut self.remote;
            let n = l.shown.frames.load(std::sync::atomic::Ordering::Relaxed);
            let t = *r.counted.get_or_insert_with(Instant::now);
            if t.elapsed() >= Duration::from_secs(1) { r.fps = ((n - r.frames) as f32 / t.elapsed().as_secs_f32()).round() as u32; r.frames = n; r.counted = Some(Instant::now()) }
        }
    }
    fn change(&mut self, f: impl FnOnce(&mut Computer)) {
        let id = self.now.id.clone();
        if let Some(c) = self.book.get(&id) { let was = c.clone(); f(c); self.now = c.clone(); if *c != was { self.book.save() } }
    }
    fn hear(&mut self, ctx: &egui::Context, n: News) {
        match n {
            News::Step(step) => if self.page != Page::Live { self.page = Page::Connecting { step, failed: None } },
            News::NeedPin(error) => { let remember = self.tried_pin.as_ref().is_none_or(|p| p.1); self.dialog = Some(Dialog::Pin { pin: String::new(), show: false, remember, error }) }
            News::Welcome(v) => {
                let t = |k: &str| v[k].as_str().unwrap_or("").to_string();
                let macs: Vec<String> = v["macs"].as_array().into_iter().flatten().filter_map(Value::as_str).filter(|m| crate::host::net::parse_mac(m).is_some()).take(4).map(String::from).collect();
                let pin = self.tried_pin.clone();
                let (was, now) = (self.now.seen.clone(), t("version"));
                self.change(|c| {
                    if ["win32", "darwin", "linux"].contains(&t("platform").as_str()) { c.platform = t("platform") }
                    if c.name.is_empty() { c.name = clean_text(&t("name"), 60) }
                    if !macs.is_empty() { c.macs = macs }
                    if let Some((p, keep)) = pin { if !keep { c.keep_pin(None) } else if c.open_pin().as_deref() != Some(&p) { c.keep_pin(Some(&p)) } }
                    c.seen = clean_text(&now, 20);
                });
                if !was.is_empty() && crate::host::updater::is_newer(&now, &was) { self.toasts.say(ctx, format!("{} now runs Ghost {now}", self.now.title())) }
                self.remote.updating = false;
                self.remote.welcome = v;
            }
            News::Live { again } => {
                self.page = Page::Live;
                self.trouble = None;
                self.dialog = None;
                self.change(|c| c.last_used = now_ms());
                self.hands.reset();
                if again { self.toasts.say(ctx, "Reconnected") } else {
                    ctx.send_viewport_cmd(egui::ViewportCommand::Title(format!("{} - Ghost Viewer", self.now.title())));
                    if let Some(u) = self.remote.welcome["update"].as_str() { self.toasts.say(ctx, format!("Ghost {u} is ready for {}. Update it from the menu under its name.", self.now.title())) }
                }
                let Some(l) = &self.link else { return };
                self.clip = Some(clip::start(l.orders(), self.book.prefs.clipboard));
            }
            News::Said(v) => self.said(ctx, v),
            News::Lost { paused } => {
                self.hands.reset();
                self.clip = None;
                let since = match self.trouble { Some(Trouble::Lost { since, .. }) => since, _ => Instant::now() };
                self.trouble = Some(Trouble::Lost { paused, since });
            }
            News::GaveUp => self.trouble = Some(Trouble::Over { title: format!("Lost the connection to {}", self.now.title()), text: self.say("Check that the PC is on and, if you’re away from home, that Tailscale is on."), again: Some("Reconnect") }),
            News::Failed { step, why, text } => {
                let f = self.explain(why, &text);
                self.dialog = None;
                if self.page == Page::Live { self.hands.reset(); self.trouble = Some(Trouble::Over { title: f.title, text: f.tips.join(" "), again: Some("Try again") }) } else { self.page = Page::Connecting { step, failed: Some(f) } }
            }
            News::Kicked { reason, text } => {
                let (title, again) = match reason.as_str() { "replaced" => ("Another device took over".into(), "Take back control"), "no-picture" => (self.say("The PC couldn’t show its screen"), "Try again"), _ => (self.say("The PC ended the session"), "Reconnect") };
                self.dialog = None;
                self.hands.reset();
                if self.page == Page::Live { self.trouble = Some(Trouble::Over { title, text, again: Some(again) }) } else { self.page = Page::Connecting { step: Step::Picture, failed: Some(Failed { title, tips: vec![text], edit: false }) } }
            }
            News::WakeSent => self.toasts.say(ctx, "Wake-up signal sent. Give it half a minute to start."),
            News::File(FileNews::Saved(name)) => { self.toasts.offer(ctx, format!("{name} is on this computer now"), "Show folder"); self.remote.file = None }
            News::File(f) => { if let FileNews::Ended { text, good } = &f { if *good { self.toasts.say(ctx, text.clone()) } else { self.toasts.warn(ctx, text.clone()) } self.remote.file = None } else { self.remote.file = Some(f) } }
            News::Quiet(q) => self.remote.quiet = q,
            News::Figures { delay, kbps, loss, link } => {
                let r = &mut self.remote;
                (r.delay, r.kbps, r.loss, r.link) = (delay.or(r.delay), kbps, loss, link);
                if let Some(d) = delay { r.delays.push(d as f32); if r.delays.len() > 60 { r.delays.remove(0); } }
            }
        }
    }
    fn said(&mut self, ctx: &egui::Context, v: Value) {
        match v["type"].as_str().unwrap_or("") {
            "host-info" => self.remote.info = v,
            "displays" => self.remote.displays = v,
            "host-state" => self.remote.host = v,
            "host-stats" => self.remote.stats = v,
            "updating" => self.remote.updating = true,
            "clipboard" => if let (Some(c), Some(t), true) = (&self.clip, v["text"].as_str(), self.book.prefs.clipboard) { let _ = c.send(clip::Clip::Set(t.into())); },
            "display-mode" => {
                if v["op"] != "list" {
                    if v["ok"] == true { if v["same"] != true { self.toasts.say(ctx, if v["op"] == "reset" { self.say("The PC’s screen is back to normal") } else { self.say(&format!("The PC’s screen is now {} × {}", v["width"], v["height"])) }) } }
                    else if v["quiet"] != true { let e = v["error"].as_str().unwrap_or("The screen size couldn’t be changed.").to_string(); self.toasts.warn(ctx, e) }
                }
                self.remote.mode = v;
            }
            _ => {}
        }
        // Fit its screen to this one, once a session, when it can.
        if self.now.auto_fit && !self.remote.fitted && self.now.platform == "win32" && self.remote.info.is_object() && self.page == Page::Live { self.remote.fitted = true; self.fit(ctx) }
    }
    fn fit(&mut self, ctx: &egui::Context) {
        let (m, k) = ctx.input(|i| (i.viewport().monitor_size, i.pixels_per_point()));
        let m = m.unwrap_or(ctx.content_rect().size()) * k;
        self.tell(json!({"type": "display-mode", "op": "fit", "width": m.x.round(), "height": m.y.round()}));
    }
    fn tell(&self, v: Value) { if let Some(l) = &self.link { l.say(v) } }

    fn explain(&self, why: Why, text: &str) -> Failed {
        let (n, k) = (self.now.title(), self.kind());
        let say = |t: String| self.say(&t);
        let f = |title: String, tips: Vec<String>, edit| Failed { title, tips: tips.into_iter().filter(|t| !t.is_empty()).collect(), edit };
        match why {
            Why::Unreachable => f(format!("Can’t reach {n}"), vec![
                say(format!("Check that the PC is on and awake, and that Ghost is running: look for the ghost icon {}.", k.tray)), say(format!("Just restarted the PC? Ghost starts once someone has signed in to {}.", k.system)),
                say("Away from home? Turn on Tailscale on this computer and on the PC.".into()), format!("Check the address: {}", book::pretty(&self.now.addr))], true),
            Why::NoSignal => f(format!("{n} answered, but wouldn’t start a session"), vec![say("Something between the two computers is blocking the live connection. Try again, or restart Ghost on the PC.".into())], true),
            Why::Outdated => f(format!("{n} needs Ghost"), vec!["Something answered at this address, but it isn’t Ghost.".into(), say("Install Ghost on the PC, then try again.".into())], true),
            Why::Paused => f(format!("Sharing is paused on {n}"), vec![say(format!("On the PC, click the ghost icon {} and choose Resume sharing.", k.tray))], false),
            Why::Locked => f("Too many wrong PINs".into(), vec![if text.is_empty() { "Wait a few minutes, then try again.".into() } else { text.into() }], false),
            Why::Refused => f(format!("{n} said no"), vec![if text.is_empty() { "Try again in a moment.".into() } else { text.into() }], false),
            Why::NoAnswer => f(format!("{n} isn’t answering"), vec![say("Ghost on the PC may be busy starting up. Try again in a few seconds.".into())], false),
            Why::NoPicture => f("Your PIN worked, but the picture couldn’t get through".into(), vec!["Away from home? Make sure Tailscale is on, on both computers.".into(), k.firewall.into(), if text.is_empty() { String::new() } else { format!("Details: {text}") }], false),
        }
    }

    // ---------- the list ----------
    fn home(&mut self, ui: &mut egui::Ui) {
        let ctx = ui.ctx().clone();
        if ui.input(|i| i.focused) || crate::util::testing() { let wake = ctx.clone(); self.watch.look(&self.book.computers, move || wake.request_repaint()); ctx.request_repaint_after(Duration::from_secs(2)) }
        if self.fresh {
            if self.dialog.is_some() || ui.input(|i| i.pointer.any_pressed() || i.events.iter().any(|e| matches!(e, egui::Event::Key { .. }))) { self.fresh = false }
            let id = self.book.prefs.start_with.clone();
            match self.book.get(&id).and_then(|c| self.watch.state(&c.addr)).map(|s| s.state) { Some(State::Online) if self.fresh => { self.fresh = false; self.connect(&ctx, &id); return } None => {} _ => self.fresh = false }
        }
        if self.awake(&ctx) { return }
        let all = ui.max_rect();
        let wide = all.width() >= 800.0;
        if wide {
            let r = ui::rail(ui, &mut self.rain, all, true);
            let mut c = ui.new_child(UiBuilder::new().id_salt("rail").max_rect(r.shrink2(vec2(24.0, 22.0))).layout(Layout::top_down(Align::Min)));
            self.head(&mut c, true);
            let mut b = c.new_child(UiBuilder::new().max_rect(Rect::from_min_max(pos2(r.left() + 16.0, r.bottom() - 46.0), pos2(r.right() - 16.0, r.bottom() - 10.0))));
            if tool(&mut b, I::Folder, "Received files").clicked() { self.open_received(&ctx) }
            let mut m = ui.new_child(UiBuilder::new().id_salt("main").max_rect(Rect::from_min_max(pos2(r.right() + 1.0, all.top()), all.max)).layout(Layout::top_down(Align::Min)));
            egui::ScrollArea::vertical().auto_shrink(false).show(&mut m, |ui| { ui.add_space(28.0); self.tiles(ui, 34.0); ui.add_space(26.0) });
        } else {
            egui::ScrollArea::vertical().auto_shrink(false).show(ui, |ui| { let w = all.width(); inset(ui, w, 18.0, |ui| { ui.add_space(16.0); self.head(ui, false) }); ui.add_space(14.0); self.tiles(ui, 18.0); ui.add_space(20.0) });
        }
    }
    fn wake(&mut self, ctx: &egui::Context, id: &str) {
        let Some(c) = self.book.get(id) else { return };
        (self.packet)(&c.macs);
        self.toasts.say(ctx, format!("Waking {}. Ghost connects as soon as it answers.", c.title()));
        self.waking = Some(Waking { id: id.into(), since: Instant::now(), sent: Instant::now() });
    }
    /// Has the computer that was woken answered? True when Ghost is connecting to it now.
    fn awake(&mut self, ctx: &egui::Context) -> bool {
        let Some(w) = &mut self.waking else { return false };
        let Some(c) = self.book.get(&w.id) else { self.waking = None; return false };
        let (id, name) = (c.id.clone(), c.title());
        // One packet is easily lost while a network card is half asleep.
        if w.sent.elapsed() > Duration::from_secs(10) { w.sent = Instant::now(); (self.packet)(&c.macs) }
        let late = w.since.elapsed() > WAKE_FOR;
        match self.watch.state(&c.addr).map(|s| s.state) {
            Some(State::Online) => { self.waking = None; if self.dialog.is_none() { self.connect(ctx, &id); return true } }
            Some(State::Busy | State::Paused) => { self.waking = None; self.toasts.say(ctx, format!("{name} is awake.")) }
            _ if late => { self.waking = None; self.toasts.warn(ctx, format!("{name} didn’t wake up. It must be on the same network, with waking over the network switched on.")) }
            _ => ctx.request_repaint_after(Duration::from_secs(1)),
        }
        false
    }
    fn open_received(&mut self, ctx: &egui::Context) { let d = crate::util::received_dir(); let _ = std::fs::create_dir_all(&d); if { crate::platform::open_folder(&d); false } { self.toasts.warn(ctx, "The folder can’t be opened.") } }
    fn head(&mut self, ui: &mut egui::Ui, tall: bool) {
        ui::brand(ui, &self.mark, false);
        ui.add_space(if tall { 34.0 } else { 14.0 });
        ui.add(egui::Label::new(egui::RichText::new("Your computers").font(mono_bold(if tall { 26.0 } else { 24.0 })).color(TEXT)).wrap());
        text(ui, "Pick one to see its screen and use it from here.", 14.0, TEXT_2);
        ui.add_space(8.0);
        let b = button("Add a computer", if self.book.computers.is_empty() { Kind::Primary } else { Kind::Secondary }).icon(I::Plus).big();
        if (if tall { b.wide() } else { b }).show(ui).clicked() { self.edit(None) }
    }
    fn edit(&mut self, c: Option<Computer>) {
        self.dialog = Some(match c {
            Some(c) => Dialog::Computer { id: Some(c.id.clone()), name: c.name.clone(), addr: book::pretty(&c.addr), pin: String::new(), show: false, remember: !c.pin.is_empty(), error: String::new() },
            None => Dialog::Computer { id: None, name: String::new(), addr: String::new(), pin: String::new(), show: false, remember: true, error: String::new() },
        });
        self.start = Some("addr".into());
    }
    fn tiles(&mut self, ui: &mut egui::Ui, pad: f32) {
        let list = self.book.sorted();
        let full = ui.available_width() - pad * 2.0;
        if list.is_empty() {
            let w = ui.available_width();
            inset(ui, w, pad, |ui| card(ui, true, |ui| {
                title(ui, "Add your first computer");
                for (n, t) in ["Install Ghost on the computer you want to use, and open it there.", "Ghost shows an **address** there, such as 192.168.1.20. Choose **Add a computer** and type it in.", "Enter that computer’s PIN. From then on it is one click away."].iter().enumerate() { ui::step(ui, n + 1, t) }
            }));
            return;
        }
        const GAP: f32 = 16.0;
        // On a wide window the pictures get bigger, rather than more of it staying empty.
        let least = (full * 0.19).clamp(250.0, 520.0);
        let cols = ((full + GAP) / (least + GAP)).floor().max(1.0);
        let w = ((full + GAP) / cols - GAP).min(if full > 1200.0 { 620.0 } else { 380.0 });
        let mut act = None;
        for row in list.chunks(cols as usize) {
            ui.horizontal_top(|ui| {
                ui.spacing_mut().item_spacing.x = 0.0;
                ui.add_space(pad);
                ui.spacing_mut().item_spacing.x = GAP;
                for c in row { if let Some(a) = self.tile(ui, c, w) { act = Some((a, c.id.clone())) } }
            });
            ui.add_space(GAP - 8.0);
        }
        let ctx = ui.ctx().clone();
        match act { Some((Act::Go, id)) => { self.waking = None; self.ask(&ctx, &id) } Some((Act::Wake, id)) => self.wake(&ctx, &id), Some((Act::Stay, _)) => self.waking = None, Some((Act::Edit, id)) => { let c = self.book.get(&id).cloned(); self.edit(c) } Some((Act::Start, id)) => { let p = &mut self.book.prefs.start_with; *p = if *p == id { String::new() } else { id }; self.book.save() } Some((Act::Remove, id)) => self.dialog = Some(Dialog::Remove(id)), None => {} }
    }
    fn thumb(&mut self, ctx: &egui::Context, id: &str) -> Option<egui::TextureHandle> {
        self.small.entry(id.into()).or_insert_with(|| {
            let i = image::load_from_memory(&std::fs::read(book::picture_of(id)).ok()?).ok()?.into_rgba8();
            Some(ctx.load_texture(format!("last {id}"), egui::ColorImage::from_rgba_unmultiplied([i.width() as usize, i.height() as usize], &i), egui::TextureOptions::LINEAR))
        }).clone()
    }
    fn tile(&mut self, ui: &mut egui::Ui, c: &Computer, w: f32) -> Option<Act> {
        let seen = self.watch.state(&c.addr);
        let (label, color) = match seen.as_ref().map(|s| s.state) { None | Some(State::Looking) => ("Looking", TEXT_3), Some(State::Online) => ("Ready", GREEN), Some(State::Busy) => ("In use", AMBER), Some(State::Paused) => ("Paused", AMBER), Some(State::Outdated) => ("Not Ghost", AMBER), Some(State::Offline) => ("Offline", TEXT_3) };
        let waking = self.waking.as_ref().is_some_and(|k| k.id == c.id);
        let (label, color) = if waking { ("Waking up", AMBER) } else { (label, color) };
        let sleeps = seen.as_ref().is_some_and(|s| s.state == State::Offline) && !c.macs.is_empty();
        let ph = (w * 0.5625).round();
        let (r, resp) = ui.allocate_exact_size(vec2(w, ph + 66.0), Sense::click());
        resp.widget_info(|| WidgetInfo::labeled(Role::Button, true, format!("Connect to {}, {label}", c.title())));
        let resp = resp.on_hover_cursor(egui::CursorIcon::PointingHand);
        let t = ui.ctx().animate_bool(resp.id.with("h"), resp.hovered() || resp.has_focus());
        if t > 0.0 { glow(ui, r, R_CARD, fade(GREEN, 0.22 * t), 22) }
        ui.painter().rect(r, R_CARD, mix(CARD, CARD_HI, t), Stroke::new(1.0, mix(LINE_2, GREEN, t)), StrokeKind::Inside);
        let pic = Rect::from_min_size(r.min + vec2(1.0, 1.0), vec2(w - 2.0, ph));
        let top = CornerRadius { nw: 13, ne: 13, sw: 0, se: 0 };
        ui.painter().rect_filled(pic, top, WELL);
        let dim = matches!(seen.as_ref().map(|s| s.state), Some(State::Offline) | None);
        if let Some(tex) = self.thumb(ui.ctx(), &c.id) {
            let uv = cover(tex.resolution_vec2(), pic.size());
            let mut m = egui::epaint::RectShape::filled(pic, top, if dim { Color32::from_gray(95) } else { Color32::from_gray(225 + (30.0 * t) as u8) });
            m.brush = Some(Arc::new(egui::epaint::Brush { fill_texture_id: tex.id(), uv }));
            ui.painter().add(m);
        } else {
            let k = Rect::from_center_size(pic.center(), Vec2::splat(ph * 0.42));
            ui.painter().image(self.mark.id(), k, Rect::from_min_max(pos2(0.0, 0.0), pos2(1.0, 1.0)), fade(GREEN, if dim { 0.28 } else { 0.5 + 0.4 * t }));
        }
        // How it is, on a dark plate so it can be read over any picture.
        let g = ui.painter().layout_job(caps(label, mono(10.5), if color == TEXT_3 { TEXT_2 } else { color }));
        let plate = Rect::from_min_size(pic.min + vec2(10.0, 10.0), g.size() + vec2(29.0, 10.0));
        ui.painter().rect(plate, CornerRadius::same(8), Color32::from_rgba_unmultiplied(0, 8, 3, 225), Stroke::new(1.0, LINE_2), StrokeKind::Inside);
        dot(ui, pos2(plate.left() + 12.0, plate.center().y), color);
        ui.painter().galley(pos2(plate.left() + 21.0, plate.center().y - g.size().y / 2.0), g, TEXT);
        ui.painter().hline(pic.x_range(), pic.bottom(), Stroke::new(1.0, LINE));
        let inner = Rect::from_min_max(pos2(r.left() + 14.0, pic.bottom() + 11.0), pos2(r.right() - 48.0, r.bottom()));
        let p = ui.painter().with_clip_rect(inner);
        let fit = |s: &str, f: egui::FontId, col| { let mut j = egui::text::LayoutJob::simple_singleline(s.into(), f, col); j.wrap = egui::text::TextWrapping::truncate_at_width(inner.width()); p.layout_job(j) };
        p.galley(inner.min, fit(&c.title(), strong(15.0), TEXT), TEXT);
        p.galley(inner.min + vec2(0.0, 23.0), fit(&format!("{} · {}", book::pretty(&c.addr), book::when(c.last_used)), body(12.5), TEXT_3), TEXT_3);
        let mut m = ui.new_child(UiBuilder::new().id_salt(("more", &c.id)).max_rect(Rect::from_min_size(pos2(r.right() - 44.0, pic.bottom() + 15.0), Vec2::splat(34.0))));
        let more = icon_button(&mut m, I::More, &format!("Options for {}", c.title()));
        let mut act = resp.clicked().then_some(Act::Go);
        if sleeps || waking {
            let mut b = ui.new_child(UiBuilder::new().id_salt(("wake", &c.id)).max_rect(pic.shrink(10.0)).layout(Layout::bottom_up(Align::Max)));
            if waking { if button("Stop waiting", Kind::Quiet).show(&mut b).clicked() { act = Some(Act::Stay) } }
            else if button("Wake", Kind::Secondary).icon(I::Power).show(&mut b).on_hover_text("Turns it on from sleep, then connects").clicked() { act = Some(Act::Wake) }
        }
        menu(&more, 270.0, |ui| {
            if item(ui, Some(I::Arrow), "Connect", "", false).clicked() { act = Some(Act::Go) }
            if item(ui, Some(I::Pen), "Edit", "", false).clicked() { act = Some(Act::Edit) }
            if item(ui, None, "Connect when this opens", "If it’s ready and nobody uses it", self.book.prefs.start_with == c.id).clicked() { act = Some(Act::Start) }
            if item(ui, Some(I::Trash), "Remove", "", false).clicked() { act = Some(Act::Remove) }
        });
        focus_ring(ui, &resp, R_CARD);
        act
    }

    // ---------- on the way ----------
    fn connecting(&mut self, ui: &mut egui::Ui, step: Step, failed: Option<Failed>) {
        let ctx = ui.ctx().clone();
        let all = ui.max_rect();
        let p = ui.painter().clone();
        // What was last seen of it, faintly: you can tell at once which computer this is.
        let id = self.now.id.clone();
        if let Some(t) = self.thumb(&ctx, &id) { p.image(t.id(), all, cover(t.resolution_vec2(), all.size()), Color32::from_gray(26)); }
        self.rain.show(ui, &p, all, 16.0, 0.6, failed.is_none());
        if self.dialog.is_some() { return }     // one panel at a time
        let (mut again, mut cancel, mut edit) = (false, false, false);
        egui::ScrollArea::vertical().auto_shrink(false).show(ui, |ui| centered(ui, 460.0, "connecting", |ui| {
            ui.vertical_centered(|ui| {
                ui::brand(ui, &self.mark, true);
                ui.add_space(6.0);
                text(ui, if failed.is_some() { "Couldn’t connect to" } else { "Connecting to" }, 13.5, TEXT_2);
                ui.add(egui::Label::new(egui::RichText::new(self.now.title()).font(mono_bold(24.0)).color(TEXT)).truncate());
                let a = book::pretty(&self.now.addr);
                if a != self.now.title() { ui.add(egui::Label::new(egui::RichText::new(a).font(mono(12.5)).color(TEXT_3)).truncate()); }
            });
            ui.add_space(14.0);
            for (s, t) in [(Step::Reach, "Find the computer"), (Step::SignIn, "Check the PIN"), (Step::Picture, "Get the picture")] {
                ui.horizontal(|ui| {
                    let (r, resp) = ui.allocate_exact_size(Vec2::splat(22.0), Sense::hover());
                    let (state, color) = if s < step { ("done", GREEN) } else if s > step { ("waiting", TEXT_3) } else if failed.is_some() { ("failed", RED) } else { ("now", GREEN_HI) };
                    resp.widget_info(|| WidgetInfo::labeled(Role::Label, true, state));
                    match state { "done" => icons::draw(ui.painter(), I::Check, r.shrink(2.0), color), "failed" => icons::draw(ui.painter(), I::X, r.shrink(2.0), color), "now" => { ui.put(r, egui::Spinner::new().size(16.0).color(GREEN)); } _ => { ui.painter().circle_stroke(r.center(), 5.0, Stroke::new(1.5, EDGE)); } }
                    text(ui, t, 14.0, if s == step { TEXT } else { TEXT_2 });
                });
            }
            if let Some(f) = &failed {
                ui.add_space(10.0);
                note(ui, I::Alert, RED, &format!("**{}**", f.title));
                for t in &f.tips { ui.horizontal_top(|ui| { let (r, _) = ui.allocate_exact_size(vec2(14.0, 20.0), Sense::hover()); ui.painter().circle_filled(r.center(), 2.0, TEXT_3); text(ui, t, 13.5, TEXT_2) }); }
            }
            ui.add_space(12.0);
            ui.horizontal(|ui| {
                if let Some(f) = &failed {
                    again = button("Try again", Kind::Primary).show(ui).clicked();
                    if f.edit { edit = button("Edit", Kind::Secondary).show(ui).clicked() }
                    cancel = button("Close", Kind::Quiet).show(ui).clicked();
                } else { cancel = button("Cancel", Kind::Secondary).show(ui).clicked() }
            });
        }));
        if self.dialog.is_none() && ui.input(|i| i.key_pressed(Key::Escape)) { cancel = true }
        if again { let id = self.now.id.clone(); self.connect(&ctx, &id) }
        if edit { let c = self.now.clone(); self.go_home(&ctx); self.edit(Some(c)) }
        if cancel { self.go_home(&ctx) }
    }

    // ---------- questions ----------
    fn dialogs(&mut self, ctx: &egui::Context) {
        let Some(mut d) = self.dialog.take() else { return };
        let first = self.start.take();
        let mut done = false;
        let mut then: Option<Box<dyn FnOnce(&mut Self)>> = None;
        let m = egui::Modal::new(Id::unique("question")).backdrop_color(Color32::from_black_alpha(170))
            .frame(Frame::new().fill(CARD).stroke(Stroke::new(1.0, LINE_3)).corner_radius(CornerRadius::same(18)).inner_margin(Margin::same(24)).shadow(egui::Shadow { offset: [0, 0], blur: 50, spread: 0, color: fade(GREEN, 0.14) }));
        let r = m.show(ctx, |ui| {
            ui.set_width(400f32.min(ctx.content_rect().width() - 80.0));
            let enter = ui.input(|i| i.key_pressed(Key::Enter));
            let head = |ui: &mut egui::Ui, t: &str| { ui.add(egui::Label::new(egui::RichText::new(t).font(mono_bold(18.0)).color(TEXT)).wrap()); };
            let keep = |ui: &mut egui::Ui, on: &mut bool| if row(ui, |ui| switch(ui, *on, "Remember the PIN").clicked(), |ui| { title(ui, "Remember the PIN"); text(ui, "Only on this computer.", 13.0, TEXT_3); }) { *on = !*on };
            match &mut d {
                Dialog::Computer { id, name, addr, pin, show, remember, error } => {
                    head(ui, if id.is_some() { "Edit computer" } else { "Add a computer" });
                    text(ui, "Its address is in Ghost’s window on that computer.", 13.5, TEXT_2);
                    ui.add_space(6.0);
                    let mut go = false;
                    let mut line = |ui: &mut egui::Ui, key: &str, label: &str, hint: &str, v: &mut String, secret: Option<&mut bool>, bad| {
                        title(ui, label);
                        let r = Field { id: Id::unique(("computer", key.to_string())), label, hint, secret, mono: key != "name", max: 253, width: f32::INFINITY, bad }.show(ui, v);
                        if first.as_deref() == Some(key) { r.request_focus() }
                        go |= r.lost_focus() && enter;
                        r.changed()
                    };
                    if line(ui, "addr", "Address", "192.168.1.20 or study-pc", addr, None, !error.is_empty()) { error.clear() }
                    if !error.is_empty() { text(ui, error, 13.0, RED); }
                    line(ui, "name", "Name", "Optional: its own name is used", name, None, false);
                    line(ui, "pin", "PIN", if id.is_some() && *remember { "Leave empty to keep the one saved" } else { "Optional: asked when you connect" }, pin, Some(show), false);
                    keep(ui, remember);
                    ui.add_space(6.0);
                    ui.horizontal(|ui| {
                        go |= button(if id.is_some() { "Save" } else { "Add and connect" }, Kind::Primary).show(ui).clicked();
                        done = button("Cancel", Kind::Quiet).show(ui).clicked();
                    });
                    if go {
                        match book::parse_address(addr) {
                            None => *error = "That doesn’t look like an address. Try something like 192.168.1.20.".into(),
                            Some(list) => {
                                done = true;
                                let (id, name, pin, remember) = (id.clone(), clean_text(name, 60), pin.trim().to_string(), *remember);
                                let ctx = ctx.clone();
                                then = Some(Box::new(move |me| {
                                    let new = id.is_none();
                                    // Several places to look (a Tailscale name, for example): the first that answers.
                                    let addr = if list.len() > 1 { list.iter().find(|a| !matches!(book::probe(a, Duration::from_millis(2500)).state, State::Offline)).unwrap_or(&list[0]).clone() } else { list[0].clone() };
                                    let id = match id { Some(id) => { if let Some(c) = me.book.get(&id) { if c.addr != addr { c.platform.clear(); c.macs.clear() } c.addr = addr; c.name = name } id } None => me.book.add(&addr, &name) };
                                    if let Some(c) = me.book.get(&id) { if !remember { c.keep_pin(None) } else if !pin.is_empty() { c.keep_pin(Some(&pin)) } }
                                    me.book.save();
                                    if new { me.connect(&ctx, &id); if !remember && !pin.is_empty() && let Some(l) = &me.link { l.order(Order::Pin(pin.clone())); me.tried_pin = Some((pin, false)) } }
                                }));
                            }
                        }
                    }
                }
                Dialog::Pin { pin, show, remember, error } => {
                    head(ui, &format!("PIN for {}", self.now.title()));
                    text(ui, &self.say("The PIN you chose in Ghost on the PC."), 13.5, TEXT_2);
                    ui.add_space(6.0);
                    let r = Field { id: Id::unique("ask pin"), label: "PIN", hint: "PIN", secret: Some(show), mono: true, max: 128, width: f32::INFINITY, bad: !error.is_empty() }.show(ui, pin);
                    let sent = r.lost_focus() && enter;     // asked first: giving it the focus back would hide this
                    if !ui.memory(|m| m.focused().is_some()) { r.request_focus() }
                    if r.changed() { error.clear() }
                    if !error.is_empty() { text(ui, error, 13.0, RED); }
                    keep(ui, remember);
                    ui.add_space(6.0);
                    ui.horizontal(|ui| {
                        if (button("Connect", Kind::Primary).enabled(!pin.trim().is_empty()).show(ui).clicked() || sent) && !pin.trim().is_empty() {
                            done = true;
                            let (p, k) = (pin.trim().to_string(), *remember);
                            then = Some(Box::new(move |me| { me.tried_pin = Some((p.clone(), k)); if let Some(l) = &me.link { l.order(Order::Pin(p)) } }));
                        }
                        if button("Cancel", Kind::Quiet).show(ui).clicked() { done = true; let ctx = ctx.clone(); then = Some(Box::new(move |me| me.go_home(&ctx))) }
                    });
                }
                Dialog::TakeOver(id) | Dialog::Remove(id) if self.book.get(id).is_none() => done = true,
                Dialog::TakeOver(id) => {
                    let name = self.book.get(id).map(|c| c.title()).unwrap_or_default();
                    head(ui, &format!("{name} is in use"));
                    text(ui, "Another device is connected to it right now. If you continue, that device is disconnected and you take over.", 14.0, TEXT_2);
                    ui.add_space(8.0);
                    ui.horizontal(|ui| {
                        if button("Take over", Kind::Primary).show(ui).clicked() { done = true; let (id, ctx) = (id.clone(), ctx.clone()); then = Some(Box::new(move |me| me.connect(&ctx, &id))) }
                        if button("Cancel", Kind::Quiet).show(ui).clicked() { done = true }
                    });
                }
                Dialog::Remove(id) => {
                    let name = self.book.get(id).map(|c| c.title()).unwrap_or_default();
                    head(ui, &format!("Remove {name}?"));
                    text(ui, "Only its place in this list and its remembered PIN go away. Nothing changes on that computer.", 14.0, TEXT_2);
                    ui.add_space(8.0);
                    ui.horizontal(|ui| {
                        if button("Remove", Kind::Danger).show(ui).clicked() { done = true; let id = id.clone(); then = Some(Box::new(move |me| { let _ = std::fs::remove_file(book::picture_of(&id)); me.book.computers.retain(|c| c.id != id); me.book.save() })) }
                        if button("Cancel", Kind::Quiet).show(ui).clicked() { done = true }
                    });
                }
            }
        });
        if !done && r.should_close() { done = true; if matches!(d, Dialog::Pin { .. }) { let ctx = ctx.clone(); then = Some(Box::new(move |me| me.go_home(&ctx))) } }
        if !done { self.dialog = Some(d) }
        if let Some(f) = then { f(self); ctx.request_repaint() }
    }

    pub fn draw(&mut self, ui: &mut egui::Ui) {
        let ctx = ui.ctx().clone();
        ui.painter().rect_filled(ui.max_rect(), 0.0, BG);
        match self.page.clone() { Page::Home => self.home(ui), Page::Connecting { step, failed } => self.connecting(ui, step, failed), Page::Live => self.screen(ui) }
        self.dialogs(&ctx);
        if self.toasts.show(&ctx) { self.open_received(&ctx) }
    }
}
enum Act { Go, Edit, Start, Remove, Wake, Stay }

/// The part of a picture that fills a frame; what doesn't fit is cut off evenly.
fn cover(a: Vec2, b: Vec2) -> Rect { let k = (b.x / a.x).max(b.y / a.y); Rect::from_center_size(pos2(0.5, 0.5), vec2(b.x / (a.x * k), b.y / (a.y * k))) }
/// A panel in the middle of the window, as high as what is in it.
fn centered(ui: &mut egui::Ui, w: f32, name: &str, add: impl FnOnce(&mut egui::Ui)) {
    let all = ui.max_rect();
    let id = Id::unique(("height of", name.to_string()));
    let had: f32 = ui.data(|d| d.get_temp(id)).unwrap_or(420.0);
    ui.add_space(((all.height() - had) / 2.0).max(14.0));
    let r = ui.vertical_centered(|ui| {
        ui.set_max_width(w.min(all.width() - 28.0));
        Frame::new().fill(Color32::from_rgba_unmultiplied(3, 12, 7, 246)).stroke(Stroke::new(1.0, LINE_3)).corner_radius(CornerRadius::same(20)).inner_margin(Margin::symmetric(28, 26)).show(ui, |ui| ui.with_layout(Layout::top_down(Align::Min), add));
    }).response.rect.height();
    if (r - had).abs() > 1.0 { ui.data_mut(|d| d.insert_temp(id, r)); ui.ctx().request_repaint() }
    ui.add_space(14.0);
}

impl eframe::App for Viewer {
    fn raw_input_hook(&mut self, ctx: &egui::Context, raw: &mut egui::RawInput) { self.keyboard(ctx, raw) }
    fn ui(&mut self, ui: &mut egui::Ui, _: &mut eframe::Frame) { let ctx = ui.ctx().clone(); self.size.look(&ctx); self.news(&ctx); self.draw(ui) }
    fn clear_color(&self, _: &egui::Visuals) -> [f32; 4] { [0.0, 0.0, 0.0, 1.0] }
    fn on_exit(&mut self, _: Option<&eframe::glow::Context>) { self.size.keep(); self.leave(); std::thread::sleep(Duration::from_millis(150)) }      // the goodbye gets out
}

#[cfg(test)]
mod tests {
    use super::*;
    use egui_kittest::{Harness, kittest::{NodeT, Queryable}};
    use std::cell::RefCell;
    use std::rc::Rc;

    fn computer(id: &str, name: &str) -> Computer { Computer { id: id.into(), name: name.into(), addr: format!("http://127.0.0.1:{}", if id == "a" { 9 } else { 10 }), ..Default::default() } }
    fn open(list: Vec<Computer>, w: f32, h: f32, then: impl Fn(&mut Viewer, &egui::Context) + 'static) -> (Harness<'static>, Rc<RefCell<Option<Viewer>>>) {
        let me: Rc<RefCell<Option<Viewer>>> = Default::default();
        let seen = me.clone();
        let mut t = Harness::builder().with_size(vec2(w, h)).build_ui(move |ui| {
            if ui.ctx().fonts(|f| !f.definitions().font_data.contains_key("inter")) { install(ui.ctx()); return }
            let mut m = seen.borrow_mut();
            m.get_or_insert_with(|| { let mut v = Viewer::new(ui.ctx(), Book::of(list.clone())); then(&mut v, ui.ctx()); v }).draw(ui);
        });
        t.run_steps(4);
        (t, me)
    }
    fn live(v: &mut Viewer, ctx: &egui::Context) {
        v.now = v.book.computers[0].clone();
        v.page = Page::Live;
        v.picture = Some(ctx.load_texture("screen", egui::ColorImage::filled([320, 200], Color32::DARK_BLUE), egui::TextureOptions::LINEAR));
    }

    #[test]
    fn a_wrong_address_is_explained_and_nothing_is_added() {
        let (mut t, me) = open(vec![], 1180.0, 760.0, |_, _| {});
        t.get_by_label("Add a computer").click();
        t.run_steps(4);
        t.get_by_role_and_label(egui::accesskit::Role::TextInput, "Address").type_text("not an address!");
        t.run_steps(2);
        t.get_by_label("Add and connect").click();
        t.run_steps(4);
        t.get_by_label_contains("That doesn’t look like an address");
        assert!(me.borrow().as_ref().unwrap().book.computers.is_empty());
        t.key_press(Key::Escape);
        t.run_steps(4);
        assert!(t.query_by_label("Add and connect").is_none());
    }
    #[test]
    fn removing_a_computer_asks_first() {
        let (mut t, me) = open(vec![computer("a", "Studio PC"), computer("b", "")], 1180.0, 760.0, |_, _| {});
        let count = || me.borrow().as_ref().unwrap().book.computers.len();
        for (answer, left) in [("Cancel", 2), ("Remove", 1)] {
            t.get_by_label("Options for Studio PC").click();
            t.run_steps(5);
            t.get_by_label("Remove").click();
            t.run_steps(5);
            t.get_by_label("Remove Studio PC?");
            t.get_by_label(answer).click();
            t.run_steps(5);
            assert_eq!(count(), left);
        }
    }
    #[test]
    fn a_sleeping_computer_is_woken_and_then_opened() {
        static SENT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        let sleeper = Computer { macs: vec!["02:00:00:00:00:01".into()], ..computer("a", "Mac mini") };
        let (mut t, me) = open(vec![sleeper, computer("b", "No address card")], 1180.0, 760.0, |v, _| {
            v.packet = |m| { SENT.fetch_add(m.len(), std::sync::atomic::Ordering::SeqCst); };
            for c in &v.book.computers { v.watch.set(&c.addr, book::Seen { state: State::Offline }) }
        });
        t.get_by_label("Wake").click();     // only one of the two can be woken
        t.run_steps(3);
        assert_eq!(SENT.load(std::sync::atomic::Ordering::SeqCst), 1);
        t.get_by_label("Connect to Mac mini, Waking up");
        assert!(t.query_by_label("Stop waiting").is_some());
        { let mut v = me.borrow_mut(); let v = v.as_mut().unwrap(); let a = v.book.computers[0].addr.clone(); v.watch.set(&a, book::Seen { state: State::Online }) }
        t.run_steps(3);
        let v = me.borrow();
        assert!(v.as_ref().unwrap().waking.is_none() && matches!(v.as_ref().unwrap().page, Page::Connecting { .. }));
    }
    #[test]
    fn a_computer_can_be_chosen_to_open_by_itself() {
        let (mut t, me) = open(vec![computer("a", "Studio PC")], 1180.0, 760.0, |_, _| {});
        for want in ["a", ""] {
            t.get_by_label("Options for Studio PC").click();
            t.run_steps(5);
            t.get_by_label_contains("Connect when this opens").click();
            t.run_steps(5);
            assert_eq!(me.borrow().as_ref().unwrap().book.prefs.start_with, want);
        }
    }
    #[test]
    fn every_button_in_the_bar_has_a_name() {
        let (t, _) = open(vec![computer("a", "Studio PC")], 1180.0, 760.0, live);
        for n in ["Disconnect", "Studio PC, connection", "Keys and shortcuts", "Files and clipboard", "Picture and settings", "Full screen (Ctrl+Alt+Enter)", "The screen of Studio PC"] { t.get_by_label(n); }
        for n in t.root().children_recursive() { let a = n.accesskit_node(); if a.role() == egui::accesskit::Role::Button { assert!(a.label().is_some_and(|l| !l.is_empty()), "a button without a name") } }
    }
    #[test]
    fn every_state_can_be_drawn_at_every_size() {
        type Set = fn(&mut Viewer, &egui::Context);
        let states: [Set; 9] = [
            |_, _| {}, |v, _| v.book.computers.clear(),
            |v, _| { v.now = v.book.computers[1].clone(); v.page = Page::Connecting { step: Step::SignIn, failed: None } },
            |v, _| { v.now = v.book.computers[0].clone(); for w in [Why::NoSignal, Why::Outdated, Why::Paused, Why::Locked, Why::Refused, Why::NoAnswer, Why::NoPicture] { assert!(!v.explain(w, "x").tips.is_empty()) } let f = v.explain(Why::Unreachable, ""); v.page = Page::Connecting { step: Step::Reach, failed: Some(f) } },
            |v, _| { v.now = v.book.computers[0].clone(); v.page = Page::Connecting { step: Step::SignIn, failed: None }; v.dialog = Some(Dialog::Pin { pin: "1".into(), show: true, remember: false, error: "Wrong PIN. 4 tries left.".into() }) },
            |v, _| v.dialog = Some(Dialog::TakeOver("a".into())),
            |v, c| { live(v, c); v.remote.host = json!({"locked": true}); v.remote.file = Some(FileNews::Going { name: "a very long name of a file ".repeat(5), part: 0.4, inward: true }) },
            |v, c| { live(v, c); v.trouble = Some(Trouble::Lost { paused: false, since: Instant::now() }) },
            |v, c| { live(v, c); v.trouble = Some(Trouble::Over { title: "Another device took over".into(), text: "x ".repeat(200), again: Some("Take back control") }) },
        ];
        for s in states { for (w, h) in [(400.0, 480.0), (1180.0, 760.0), (3440.0, 1400.0)] { open(vec![computer("a", &"Long name ".repeat(12)), computer("b", "")], w, h, s); } }
    }
}
