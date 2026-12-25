//! Ghost's window: whether this computer can be reached, how to connect, who is connected, and the
//! settings. Drawn by Ghost itself, without any web page.
pub mod client;
pub mod icons;
pub mod rain;
pub mod theme;
pub mod widgets;

use crate::host::settings;
use crate::log;
use crate::platform;
use crate::util::now_ms;
use client::{Answer, Client, News};
use eframe::egui::{self, Align, Color32, CornerRadius, Frame, Id, Key, Layout, Margin, Modifiers, Rect, Sense, Stroke, StrokeKind, UiBuilder, Vec2, WidgetInfo, Role, pos2, vec2};
use icons::I;
use rain::Rain;
use serde_json::{Value, json};
use std::collections::VecDeque;
use std::sync::mpsc::Receiver;
use std::time::{Duration, Instant};
use theme::*;
use widgets::*;

pub fn icon() -> egui::IconData {
    let i = image::load_from_memory(include_bytes!("../../../desktop/build/icon.png")).expect("built in").thumbnail(256, 256).into_rgba8();
    egui::IconData { width: i.width(), height: i.height(), rgba: i.into_raw() }
}
/// Notices how large a window is, and keeps that when it closes.
pub struct Sized { name: &'static str, now: crate::util::Place }
impl Sized {
    pub fn new(name: &'static str) -> Self { Self { name, now: Default::default() } }
    pub fn look(&mut self, ctx: &egui::Context) {
        ctx.input(|i| {
            let v = i.viewport();
            if v.fullscreen == Some(true) || v.minimized == Some(true) { return }
            self.now.max = v.maximized == Some(true);
            if !self.now.max && let Some(r) = v.inner_rect { (self.now.w, self.now.h) = (r.width(), r.height()) }
        });
    }
    pub fn keep(&self) {
        let mut p = self.now;
        if p.w == 0.0 { match crate::util::place_of(self.name) { Some(o) => (p.w, p.h) = (o.w, o.h), None => (p.w, p.h) = (1080.0, 740.0) } }
        crate::util::keep_place(self.name, p);
    }
}
/// Opens one of Ghost's windows and stays until it closes.
pub fn open(title: &str, size: Vec2, clipboard_shortcuts: bool, make: impl FnOnce(&eframe::CreationContext) -> Box<dyn eframe::App>) {
    let gl = !cfg!(windows) || std::env::var("GHOST_RENDERER").is_ok_and(|v| v == "gl");
    // As large as it was left, unless a test asks for a size.
    let last = crate::util::place_of(title).filter(|_| std::env::var_os("GHOST_WINDOW_SIZE").is_none());
    let size = last.map_or(size, |p| vec2(p.w, p.h));
    let options = eframe::NativeOptions {
        viewport: egui::ViewportBuilder::default().with_title(title).with_maximized(last.is_some_and(|p| p.max)).with_inner_size(size).with_min_inner_size([400.0, 480.0]).with_icon(icon()).with_app_id("ghost"),
        renderer: renderer(gl), centered: true, clipboard_shortcuts, ..Default::default()
    };
    let r = eframe::run_native(title, options, Box::new(|cc| {
        install(&cc.egui_ctx);
        cc.egui_ctx.send_viewport_cmd(egui::ViewportCommand::SetTheme(egui::SystemTheme::Dark));
        Ok(make(cc))
    }));
    if let Err(e) = r {
        log!("The window can't be drawn: {e}");
        // Some computers have no usable modern graphics driver; the older way often still works there.
        if !gl { let args: Vec<String> = std::env::args().skip(1).collect(); let _ = std::process::Command::new(platform::self_path().unwrap_or_default()).args(args).env("GHOST_RENDERER", "gl").spawn(); }
    }
}
#[cfg(windows)]
fn renderer(gl: bool) -> eframe::Renderer { if gl { eframe::Renderer::Glow } else { eframe::Renderer::Wgpu } }
#[cfg(not(windows))]
fn renderer(_: bool) -> eframe::Renderer { eframe::Renderer::Glow }

pub fn run(spawn_host: bool) {
    // Tests open it at any size, on any page.
    let asked = |k: &str| std::env::var(k).ok().filter(|_| crate::util::testing());
    let size = asked("GHOST_WINDOW_SIZE").and_then(|v| { let (w, h) = v.split_once('x')?; Some(vec2(w.parse().ok()?, h.parse().ok()?)) });
    open("Ghost", size.unwrap_or(vec2(1080.0, 740.0)), true, move |cc| {
        let (client, news) = Client::start(cc.egui_ctx.clone(), spawn_host);
        let mut w = Window::new(&cc.egui_ctx);
        w.link = Some((client, news));
        if asked("GHOST_WINDOW_TAB").as_deref() == Some("settings") { w.tab = Tab::Settings }
        Box::new(w)
    });
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Tab { Connect, Settings }
type After = Box<dyn FnOnce(&mut Window, &egui::Context, Answer)>;

pub struct Window {
    pub st: Value, link: Option<(Client, Receiver<News>)>, waiting: Vec<(Receiver<Answer>, After)>, pub tab: Tab, lost: bool,
    rain: Rain, mark: egui::TextureHandle, toasts: Toasts, size: Sized,
    chosen: Option<String>, name: Option<String>, pin: [String; 2], show_pin: bool, pin_open: bool, pin_error: String, busy: bool,
    #[cfg(test)] pub wishes: std::rc::Rc<std::cell::RefCell<Vec<Value>>>,
    delays: VecDeque<f32>, delay_at: Instant, slow_since: Option<Instant>,
}

fn s<'a>(v: &'a Value, k: &str) -> &'a str { v[k].as_str().unwrap_or("") }
pub fn time_since(ts: u64) -> String {
    match now_ms().saturating_sub(ts) / 60_000 { 0 => "just now".into(), m @ 1..60 => format!("for {m} min"), m => format!("for {} h {} min", m / 60, m % 60) }
}
fn ago(ts: u64) -> String { match (now_ms().saturating_sub(ts) + 30_000) / 60_000 { 0 => "just now".into(), m @ 1..60 => format!("{m} min ago"), m => format!("{} h ago", (m + 30) / 60) } }
fn clock(ts: u64) -> String {
    let (t, now, before) = (platform::local(ts), platform::local(now_ms()), platform::local(now_ms().saturating_sub(86_400_000)));
    let same = |a: platform::Local| (a.year, a.month, a.day) == (t.year, t.month, t.day);
    const M: [&str; 12] = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    let day = if same(now) { "Today".into() } else if same(before) { "Yesterday".into() } else { format!("{} {}", M[(t.month as usize).clamp(1, 12) - 1], t.day) };
    format!("{day}, {}:{:02} {}", (t.hour + 11) % 12 + 1, t.minute, if t.hour < 12 { "AM" } else { "PM" })
}
fn stay(from: u64, until: u64) -> String {
    if until == 0 { return String::new() }
    match (until.saturating_sub(from) + 30_000) / 60_000 { 0 => " · under a minute".into(), m @ 1..60 => format!(" · {m} min"), m => format!(" · {} h {} min", m / 60, m % 60) }
}
pub fn rate(kbps: f64) -> String { if kbps >= 1000.0 { format!("{:.1} Mbit/s", kbps / 1000.0) } else { format!("{kbps:.0} kbit/s") } }

struct Hero { color: Color32, label: &'static str, text: String, share: Option<bool> }
struct Address { icon: I, place: &'static str, tag: &'static str, url: String }

/// The ghost, to be drawn in any colour.
pub fn mark(ctx: &egui::Context) -> egui::TextureHandle {
    let m = image::load_from_memory(include_bytes!("../../assets/ghost-mark.png")).expect("built in").into_rgba8();
    ctx.load_texture("mark", egui::ColorImage::from_rgba_unmultiplied([m.width() as usize, m.height() as usize], &m), egui::TextureOptions { mipmap_mode: Some(egui::TextureFilter::Linear), ..egui::TextureOptions::LINEAR })
}
pub fn brand(ui: &mut egui::Ui, mark: &egui::TextureHandle, big: bool) {
    let k = if big { 64.0 } else { 26.0 };
    ui.horizontal(|ui| {
        if big { ui.add_space((ui.available_width() - k) / 2.0) }
        let (r, _) = ui.allocate_exact_size(Vec2::splat(k), Sense::hover());
        glow(ui, r.shrink(k * 0.28), CornerRadius::same(12), fade(GREEN, 0.38), if big { 30 } else { 14 });
        ui.painter().image(mark.id(), r, Rect::from_min_max(pos2(0.0, 0.0), pos2(1.0, 1.0)), GREEN);
        if !big { ui.add_space(2.0); ui.add(egui::Label::new(caps_wide("Ghost", mono_bold(16.0), GREEN, 0.34))); }
    });
}
/// The panel on the left of a wide window, with the rain falling behind its words.
pub fn rail(ui: &mut egui::Ui, rain: &mut Rain, all: Rect, moving: bool) -> Rect {
    let rail = Rect::from_min_size(all.min, vec2((all.width() * 0.32).clamp(290.0, 360.0), all.height()));
    ui.painter().rect_filled(rail, 0.0, RAIL);
    let p = ui.painter().with_clip_rect(rail);
    rain.show(ui, &p, rail, 14.0, 0.34, moving);
    // Calm behind the words.
    let mut m = egui::Mesh::default();
    for (x, a) in [(rail.left(), 235), (rail.right(), 70)] { m.colored_vertex(pos2(x, rail.top()), Color32::from_rgba_unmultiplied(2, 9, 5, a)); m.colored_vertex(pos2(x, rail.bottom()), Color32::from_rgba_unmultiplied(2, 9, 5, a)); }
    m.add_triangle(0, 1, 2); m.add_triangle(1, 2, 3);
    ui.painter().add(m);
    ui.painter().vline(rail.right(), rail.y_range(), Stroke::new(1.0, LINE_2));
    rail
}

impl Window {
    pub fn new(ctx: &egui::Context) -> Self {
        let mark = mark(ctx);
        let still = platform::reduced_motion();
        if still { ctx.global_style_mut(|s| s.animation_time = 0.0) }
        Self {
            st: Value::Null, link: None, waiting: vec![], tab: Tab::Connect, lost: false, rain: Rain::new(now_ms() as u32, still), mark, toasts: Toasts::default(), size: Sized::new("Ghost"),
            chosen: None, name: None, pin: Default::default(), show_pin: false, pin_open: false, pin_error: String::new(), busy: false,
            #[cfg(test)] wishes: Default::default(),
            delays: VecDeque::new(), delay_at: Instant::now(), slow_since: None,
        }
    }
    fn tell(&mut self, wish: Value, then: impl FnOnce(&mut Window, &egui::Context, Answer) + 'static) {
        #[cfg(test)] self.wishes.borrow_mut().push(wish.clone());
        if let Some((c, _)) = &self.link { let rx = c.tell(wish); self.waiting.push((rx, Box::new(then))) }
    }
    /// Does it, then says `done` (or what went wrong).
    fn wish(&mut self, wish: Value, done: &str) {
        let done = done.to_string();
        self.tell(wish, move |w, ctx, a| match a { Ok(()) => if !done.is_empty() { w.toasts.say(ctx, done) }, Err(e) => w.toasts.warn(ctx, e) });
    }
    pub fn take(&mut self, st: Value) {
        self.lost = false;
        match st["session"]["stats"]["rtt"].as_f64() {
            Some(d) if self.delay_at.elapsed() > Duration::from_millis(900) => { self.delay_at = Instant::now(); self.delays.push_back(d as f32); if self.delays.len() > 60 { self.delays.pop_front(); } }
            None if st["session"].is_null() => self.delays.clear(),
            _ => {}
        }
        self.slow_since = if st["wantSharing"] == true && st["sharing"] != true { self.slow_since.or(Some(Instant::now())) } else { None };
        self.st = st;
    }
    fn news(&mut self, ctx: &egui::Context) {
        let all: Vec<News> = self.link.as_ref().map(|l| l.1.try_iter().collect()).unwrap_or_default();
        for n in all {
            match n {
                News::State(v) => self.take(v),
                News::Focus => { ctx.send_viewport_cmd(egui::ViewportCommand::Minimized(false)); ctx.send_viewport_cmd(egui::ViewportCommand::Visible(true)); ctx.send_viewport_cmd(egui::ViewportCommand::Focus) }
                News::Quit => ctx.send_viewport_cmd(egui::ViewportCommand::Close),
                News::Lost => self.lost = true,
            }
        }
        for (rx, then) in std::mem::take(&mut self.waiting) {
            match rx.try_recv() {
                Ok(a) => then(self, ctx, a),
                Err(std::sync::mpsc::TryRecvError::Empty) => self.waiting.push((rx, then)),
                Err(_) => then(self, ctx, Err("Ghost stopped before it could do that. Try again in a moment.".into())),
            }
        }
    }
    fn live(&self) -> bool { !self.st["session"].is_null() }
    fn hero(&self) -> Hero {
        let st = &self.st;
        let trouble = [s(st, "serverError"), s(st, "trouble")].into_iter().find(|t| !t.is_empty()).map(String::from);
        if let Some(t) = trouble { return Hero { color: RED, label: "Needs attention", text: t, share: None } }
        if self.live() { return Hero { color: GREEN, label: "Connected", text: format!("{} can see and control this PC right now.", s(&st["session"]["device"], "name")), share: Some(true) } }
        if st["sharing"] == true && st["addresses"].as_array().is_none_or(Vec::is_empty) { return Hero { color: AMBER, label: "No network", text: "Your devices can’t reach this PC until it is on Wi-Fi or a network cable.".into(), share: Some(true) } }
        match (st["wantSharing"] == true, st["sharing"] == true) {
            (true, true) => Hero { color: GREEN, label: "Ready", text: "Your devices can connect with the address and your PIN.".into(), share: Some(true) },
            (true, false) => Hero { color: AMBER, label: "Starting", text: "Getting this PC ready to share…".into(), share: Some(true) },
            _ => Hero { color: TEXT_3, label: "Sharing paused", text: "Nobody can connect until you resume sharing.".into(), share: Some(false) },
        }
    }
    fn addresses(&self) -> Vec<Address> {
        let mut out = vec![];
        let all = self.st["addresses"].as_array().cloned().unwrap_or_default();
        for a in all.iter().filter(|a| a["kind"] == "tailscale") { out.push(Address { icon: I::Globe, place: "Anywhere", tag: "Tailscale", url: s(a, "url").into() }) }
        if let Some(u) = self.st["tailscale"]["serveUrl"].as_str() { out.push(Address { icon: I::Lock, place: "Anywhere", tag: "Secure link", url: u.into() }) }
        for a in all.iter().filter(|a| a["kind"] != "tailscale") { out.push(Address { icon: I::Home, place: "At home", tag: "Wi-Fi or cable", url: s(a, "url").into() }) }
        out
    }

    // ---------- the panel that says how things are ----------
    fn status(&mut self, ui: &mut egui::Ui, tall: bool) {
        let h = self.hero();
        ui.horizontal(|ui| {
            brand(ui, &self.mark, false);
            ui.with_layout(Layout::right_to_left(Align::Center), |ui| { ui.add(egui::Label::new(egui::RichText::new(format!("v{}", s(&self.st, "version"))).font(mono(11.5)).color(TEXT_3))); });
        });
        ui.add_space(if tall { 34.0 } else { 14.0 });
        ui.horizontal(|ui| {
            let (r, _) = ui.allocate_exact_size(vec2(14.0, 16.0), Sense::hover());
            dot(ui, r.center(), h.color);
            let l = ui.add(egui::Label::new(caps_wide(h.label, mono(12.0), if h.color == TEXT_3 { TEXT_2 } else { h.color }, 0.14)));
            ui.ctx().accesskit_node_builder(l.id, |n| n.set_live(egui::accesskit::Live::Polite));
        });
        let name = s(&self.st, "name").to_string();
        // Long names get smaller letters before they are cut.
        let mut size = 30.0;
        while size > 17.0 && ui.painter().layout_no_wrap(name.clone(), mono_bold(size), TEXT).size().x > ui.available_width() { size -= 1.0 }
        ui.add(egui::Label::new(egui::RichText::new(&name).font(mono_bold(size)).color(TEXT)).truncate());
        text(ui, &h.text, 14.0, if h.color == RED { RED } else { TEXT_2 });
        ui.add_space(8.0);
        if let Some(on) = h.share {
            let b = if on { button("Pause sharing", Kind::Secondary).icon(I::Pause) } else { button("Resume sharing", Kind::Primary).icon(I::Play) };
            let b = if tall { b.wide() } else { b };
            if b.big().show(ui).clicked() { self.wish(json!({"do": "share", "on": !on}), if on { "Sharing paused" } else { "Sharing resumed" }) }
        }
        if self.live() { ui.add_space(12.0); self.session(ui) }
    }
    fn session(&mut self, ui: &mut egui::Ui) {
        let v = self.st["session"].clone();
        let (d, x) = (&v["device"], &v["stats"]);
        Frame::new().fill(fade(CARD_HI, 0.94)).stroke(Stroke::new(1.0, LINE_3)).corner_radius(R_CARD).inner_margin(Margin::same(14)).show(ui, |ui| {
            ui.set_width(ui.available_width());
            ui.horizontal(|ui| {
                badge(ui, icons::for_device(s(d, "kind")), true, 38.0);
                ui.vertical(|ui| {
                    ui.spacing_mut().item_spacing.y = 2.0;
                    let who = if s(d, "browser").is_empty() { s(d, "name").to_string() } else { format!("{} · {}", s(d, "name"), s(d, "browser")) };
                    title(ui, &who);
                    text(ui, &format!("Connected {}", time_since(v["since"].as_u64().unwrap_or(0))), 12.5, TEXT_2);
                });
            });
            if !s(d, "address").is_empty() { text(ui, &format!("From {}", s(d, "address")), 12.5, TEXT_3); }
            let n = |k: &str| x[k].as_f64();
            let mut chips = vec![];
            if let (Some(w), Some(h)) = (n("width"), n("height")) { chips.push(format!("{w}×{h}")) }
            if let Some(f) = n("fps") { chips.push(format!("{f:.0} fps")) }
            if let Some(k) = n("kbps") { chips.push(rate(k)) }
            if !chips.is_empty() { ui.horizontal_wrapped(|ui| { ui.spacing_mut().item_spacing = vec2(6.0, 6.0); for c in &chips { chip(ui, c, TEXT_2) } }); }
            if let Some(now) = self.delays.back().copied() {
                let all: Vec<f32> = self.delays.iter().copied().collect();
                let top = all.iter().copied().fold(40.0, f32::max) * 1.15;
                graph(ui, 46.0, &all, top, &format!("Delay {now:.0} milliseconds"));
                ui.horizontal(|ui| {
                    text(ui, "Delay, last minute", 12.0, TEXT_3);
                    ui.with_layout(Layout::right_to_left(Align::Center), |ui| ui.add(egui::Label::new(egui::RichText::new(format!("{now:.0} ms")).font(mono(12.5)).color(if now < 60.0 { GREEN } else if now < 150.0 { AMBER } else { RED }))));
                });
            }
            ui.add_space(2.0);
            if button("Disconnect", Kind::Danger).icon(I::Power).wide().show(ui).clicked() { self.wish(json!({"do": "kick"}), "Disconnected") }
        });
    }
    fn tools(&mut self, ui: &mut egui::Ui) {
        if tool(ui, I::Screens, "Control another computer").clicked() && let Err(e) = platform::start_self(&["--viewer"]) { self.toasts.warn(ui.ctx(), format!("The viewer can’t be opened: {e}")) }
        for (i, label, what, done) in [(I::Folder, "Received files", "open-received", ""), (I::Keys, "Release stuck keys", "release", "Released all keys and buttons"), (I::Doc, "Logs", "open-logs", "")] {
            if tool(ui, i, label).clicked() { self.wish(json!({"do": what}), done) }
        }
    }

    // ---------- connect ----------
    /// After an update, until "Got it": what changed. Ghost updates by itself, so nobody would know otherwise.
    fn whats_new(&mut self, ui: &mut egui::Ui) {
        let Some(list) = self.st["news"]["list"].as_array().filter(|l| !l.is_empty()).cloned() else { return };
        let mut seen = false;
        card(ui, true, |ui| {
            ui.horizontal(|ui| {
                let (r, _) = ui.allocate_exact_size(Vec2::splat(20.0), Sense::hover());
                icons::draw(ui.painter(), I::Update, r, GREEN);
                title(ui, &format!("Ghost is now version {}", s(&self.st, "version")));
            });
            for l in &list {
                ui.horizontal_top(|ui| {
                    let (r, _) = ui.allocate_exact_size(vec2(20.0, 19.0), Sense::hover());
                    ui.painter().circle_filled(r.center(), 2.5, GREEN);
                    text(ui, l.as_str().unwrap_or(""), 13.5, TEXT_2);
                });
            }
            ui.add_space(2.0);
            ui.horizontal(|ui| {
                seen = button("Got it", Kind::Secondary).show(ui).clicked();
                if let Some(n) = self.st["news"]["more"].as_u64().filter(|n| *n > 0) { ui.add_space(6.0); text(ui, &format!("and {n} more"), 13.0, TEXT_3); }
            });
        });
        ui.add_space(6.0);
        if seen { self.st["news"] = Value::Null; self.wish(json!({"do": "news-seen"}), "") }
    }
    fn alerts(&mut self, ui: &mut egui::Ui) {
        self.whats_new(ui);
        if self.live() && self.st["locked"] == true {
            let who = s(&self.st["session"]["device"], "name").to_string();
            note(ui, I::Alert, AMBER, &format!("**This PC is locked.** {who} sees the lock screen, but Windows doesn’t let remote apps type there. Unlock it here to carry on."));
            ui.add_space(6.0);
        } else if let Some(t) = self.slow_since {
            if t.elapsed() > Duration::from_secs(15) { note(ui, I::Alert, AMBER, "Ghost is taking a while to start sharing. If it stays like this, quit Ghost from its icon by the clock and open it again."); ui.add_space(6.0) }
            else { ui.ctx().request_repaint_after(Duration::from_secs(1)) }
        }
    }
    fn connect(&mut self, ui: &mut egui::Ui) {
        let list = self.addresses();
        if list.is_empty() {
            card(ui, true, |ui| ui.horizontal(|ui| { badge(ui, I::Alert, false, 40.0); ui.vertical(|ui| { title(ui, "This PC isn’t on a network"); text(ui, "Connect it to Wi-Fi or a network cable. Its address then shows up here.", 13.5, TEXT_2) }) }));
        } else {
            let pick = list.iter().position(|a| Some(&a.url) == self.chosen.as_ref()).unwrap_or(0);
            let side = ui.available_width() > 560.0;
            card(ui, true, |ui| {
                let a = &list[pick];
                let main = |ui: &mut egui::Ui, me: &mut Self| {
                    ui.add(egui::Label::new(caps(&format!("{} · {}", a.place, a.tag), mono(11.5), GREEN)));
                    let mut size = 22.0;
                    while size > 13.0 && ui.painter().layout_no_wrap(a.url.clone(), mono_bold(size), TEXT).size().x > ui.available_width() { size -= 1.0 }
                    ui.add(egui::Label::new(egui::RichText::new(&a.url).font(mono_bold(size)).color(TEXT)).wrap_mode(egui::TextWrapMode::Wrap).selectable(true));
                    ui.add_space(4.0);
                    if button("Copy address", Kind::Primary).icon(I::Copy).show(ui).clicked() { ui.ctx().copy_text(a.url.clone()); me.toasts.say(ui.ctx(), "Address copied") }
                    ui.add_space(8.0);
                    for (n, t) in ["On your iPhone, point the **camera** at the code. On a Mac, open the address in **Safari** or **Chrome**.", "Enter your PIN. Ghost remembers this PC for next time.", "On iPhone: **Share › Add to Home Screen** for a full-screen Ghost app."].iter().enumerate() { step(ui, n + 1, t) }
                };
                if side {
                    let w = ui.available_width();
                    ui.horizontal_top(|ui| {
                        ui.vertical(|ui| { ui.set_width(w - 176.0 - 26.0); main(ui, self) });
                        ui.add_space(10.0);
                        ui.vertical(|ui| { qr(ui, &a.url, 176.0) });
                    });
                } else { main(ui, self); ui.vertical_centered(|ui| qr(ui, &a.url, 176.0)); }
            });
            if list.len() > 1 {
                ui.add_space(2.0);
                for (i, a) in list.iter().enumerate() {
                    let r = choice(ui, i == pick, a);
                    if r.clicked() { self.chosen = Some(a.url.clone()) }
                }
            }
        }
        ui.add_space(6.0);
        self.tailscale(ui);
        self.recent(ui);
    }
    fn tailscale(&mut self, ui: &mut egui::Ui) {
        let (t, job) = (self.st["tailscale"].clone(), self.st["job"].clone());
        let phase = s(&job, "phase").to_string();
        let ask = |a: &str| json!({"do": "tailscale", "action": a});
        card(ui, false, |ui| {
            let head = |ui: &mut egui::Ui, i: I, name: &str, tag: &str| { ui.horizontal(|ui| { let (r, _) = ui.allocate_exact_size(Vec2::splat(20.0), Sense::hover()); icons::draw(ui.painter(), i, r, GREEN); title(ui, name); if !tag.is_empty() { chip(ui, tag, TEXT_2) } }); };
            if t["installed"] != true {
                head(ui, I::Globe, "Use Ghost away from home", "");
                text(ui, "Install **Tailscale** (free) on this PC and on your iPhone and Mac, and sign in with the same account on each. This PC then gets an address that works from anywhere, privately.", 13.5, TEXT_2);
                ui.horizontal(|ui| {
                    if button("Get Tailscale", Kind::Secondary).icon(I::External).show(ui).clicked() { self.wish(json!({"do": "open-url", "url": "https://tailscale.com/download"}), "") }
                    if button("Check again", Kind::Quiet).show(ui).clicked() { self.wish(ask("refresh"), "Checked Tailscale") }
                });
            } else if t["running"] != true {
                head(ui, I::Globe, "Tailscale isn’t connected", "");
                text(ui, "Tailscale is installed but not signed in, or it is turned off. Open Tailscale from its icon by the clock and connect it.", 13.5, TEXT_2);
                if button("Check again", Kind::Secondary).show(ui).clicked() { self.wish(ask("refresh"), "Checked Tailscale") }
            } else if !t["serveUrl"].is_null() && job.is_null() {
                head(ui, I::Lock, "Secure link is on", "https");
                text(ui, "Your Tailscale devices can also open Ghost at the secure link above. Browsers allow automatic clipboard sync and keeping your phone’s screen on there.", 13.5, TEXT_2);
                if button("Turn off", Kind::Quiet).show(ui).clicked() { self.wish(ask("disable"), "") }
            } else {
                head(ui, I::Lock, "Secure link", "optional");
                match phase.as_str() {
                    "starting" => { ui.horizontal(|ui| { spinner(ui); text(ui, "Setting up your secure link… this can take a minute the first time.", 13.5, TEXT_2) }); }
                    "needs-approval" => {
                        text(ui, "Tailscale needs your OK first. A page opened in your browser: turn on HTTPS there, then come back. Ghost finishes by itself.", 13.5, TEXT_2);
                        ui.horizontal(|ui| { spinner(ui); if let Some(u) = job["enableUrl"].as_str() && button("Open that page again", Kind::Secondary).icon(I::External).show(ui).clicked() { self.wish(json!({"do": "open-url", "url": u}), "") } });
                    }
                    _ => {
                        text(ui, "An https address that only your own Tailscale devices can open. With it, the clipboard syncs by itself and your phone’s screen stays on while connected.", 13.5, TEXT_2);
                        if phase == "error" { text(ui, job["error"].as_str().unwrap_or("That didn’t work. Try again in a moment."), 13.0, RED); }
                        if button(if phase == "error" { "Try again" } else { "Turn on secure link" }, Kind::Secondary).show(ui).clicked() { self.wish(ask("enable"), "") }
                    }
                }
            }
        });
    }
    fn recent(&mut self, ui: &mut egui::Ui) {
        let since = self.st["session"]["since"].clone();
        let list: Vec<Value> = self.st["recent"].as_array().cloned().unwrap_or_default().into_iter().filter(|r| since.is_null() || r["at"] != since).collect();
        if list.is_empty() { return }
        ui.add_space(8.0);
        section(ui, "Last connected");
        card(ui, false, |ui| for (i, r) in list.iter().enumerate() {
            if i > 0 { line(ui) }
            row(ui, |ui| ui.add(egui::Label::new(egui::RichText::new(s(r, "address")).font(mono(12.0)).color(TEXT_3))), |ui| {
                ui.horizontal(|ui| {
                    let (q, _) = ui.allocate_exact_size(Vec2::splat(22.0), Sense::hover());
                    icons::draw(ui.painter(), icons::for_device(s(r, "kind")), q, TEXT_2);
                    ui.vertical(|ui| { ui.spacing_mut().item_spacing.y = 2.0; title(ui, s(r, "name")); text(ui, &format!("{}{}", clock(r["at"].as_u64().unwrap_or(0)), stay(r["at"].as_u64().unwrap_or(0), r["until"].as_u64().unwrap_or(0))), 12.5, TEXT_3) });
                });
            });
        });
    }

    // ---------- settings ----------
    fn settings(&mut self, ui: &mut egui::Ui) {
        // A waiting update comes first; otherwise updates are the last thing to look for.
        let news = matches!(s(&self.st["update"], "phase"), "ready" | "manual" | "downloading" | "installing");
        if news { section(ui, "Updates"); self.update(ui); ui.add_space(10.0) }
        section(ui, "This PC");
        card(ui, false, |ui| {
            let mut v = self.name.clone().unwrap_or_else(|| s(&self.st, "name").into());
            let wide = ui.available_width() > 430.0;
            let id = Id::unique("name");
            let mut field = |ui: &mut egui::Ui| Field { id, label: "Name of this PC", hint: "", secret: None, mono: true, max: settings::MAX_NAME, width: if wide { 230.0 } else { f32::INFINITY }, bad: false }.show(ui, &mut v);
            let words = |ui: &mut egui::Ui| { title(ui, "Name"); text(ui, "Shown on your devices.", 13.0, TEXT_3); };
            let r = if wide { row(ui, field, words) } else { words(ui); field(ui) };
            if r.has_focus() { self.name = Some(v.clone()) }
            if r.lost_focus() {
                let new = v.trim().to_string();
                self.name = None;
                if !new.is_empty() && new != s(&self.st, "name") && !ui.input(|i| i.key_pressed(Key::Escape)) { self.st["name"] = json!(new); self.wish(json!({"do": "save", "patch": {"machineName": new}}), "Name saved") }
            }
            line(ui);
            if !self.pin_open {
                if row(ui, |ui| button("Change PIN", Kind::Secondary).show(ui).clicked(), |ui| { title(ui, "PIN"); text(ui, "Each device asks for it once. Keep it private.", 13.0, TEXT_3); }) { self.pin_open = true; self.pin_error.clear(); ui.memory_mut(|m| m.request_focus(Id::unique("pin0"))) }
            } else {
                title(ui, "New PIN");
                let enter = self.pin_fields(ui, "New PIN");
                if !self.pin_error.is_empty() { text(ui, &self.pin_error, 13.0, RED); }
                text(ui, "At least 6 characters. Changing it disconnects anyone connected.", 13.0, TEXT_3);
                ui.horizontal(|ui| {
                    if button("Save PIN", Kind::Primary).enabled(!self.busy).show(ui).clicked() || enter { self.save_pin(ui.ctx(), |w, ctx| { w.close_pin(); w.toasts.say(ctx, "PIN changed") }) }
                    if button("Cancel", Kind::Quiet).show(ui).clicked() || ui.input(|i| i.key_pressed(Key::Escape)) { self.close_pin() }
                });
            }
        });
        ui.add_space(10.0);
        section(ui, "Sharing");
        self.switches(ui, &[
            ("autoShare", "Share when Ghost starts", "Otherwise, resume sharing by hand each time."),
            ("startAtLogin", "Start Ghost when you sign in", "So this PC is reachable after a restart."),
            ("keepAwake", "Keep this PC awake", "Stops it from going to sleep while sharing is on."),
        ]);
        ui.add_space(10.0);
        section(ui, "While connected");
        self.switches(ui, &[
            ("shareSound", "Share this PC’s sound", "Play its sound on the connected device."),
            ("clipboardSync", "Share clipboard", "Copy on one device, paste on the other."),
            ("notifyOnConnect", "Tell me when a device connects", "Shows a notification on this PC."),
        ]);
        ui.add_space(10.0);
        if !news { section(ui, "Updates") }
        self.switches(ui, &[("autoUpdate", "Update Ghost by itself", "Installs new versions while nobody is connected.")]);
        if !news { self.update(ui) }
    }
    fn switches(&mut self, ui: &mut egui::Ui, list: &[(&str, &str, &str)]) {
        let windows = s(&self.st, "platform") == "win32";
        let list: Vec<_> = list.iter().filter(|p| match p.0 { "startAtLogin" | "autoUpdate" => windows, "shareSound" => self.st["canShareSound"] == true, _ => true }).collect();
        if list.is_empty() { return }
        card(ui, false, |ui| for (i, (key, name, sub)) in list.into_iter().enumerate() {
            if i > 0 { line(ui) }
            let on = self.st["prefs"][*key] == true;
            if row(ui, |ui| switch(ui, on, name).clicked(), |ui| { title(ui, name); text(ui, sub, 13.0, TEXT_3); }) {
                self.st["prefs"][*key] = json!(!on);
                self.wish(json!({"do": "save", "patch": {*key: !on}}), &format!("{name}: {}", if on { "off" } else { "on" }));
            }
        });
    }
    fn update(&mut self, ui: &mut egui::Ui) {
        let u = self.st["update"].clone();
        let auto = self.st["prefs"]["autoUpdate"] == true;
        let latest = s(&u, "latest").to_string();
        let act = |a: &str| json!({"do": "update", "action": a});
        let version = s(&self.st, "version").to_string();
        ui.add_space(2.0);
        card(ui, s(&u, "phase") == "ready" || s(&u, "phase") == "manual", |ui| {
            let head = |ui: &mut egui::Ui, i: I, c: Color32, t: &str| { ui.horizontal(|ui| { let (r, _) = ui.allocate_exact_size(Vec2::splat(20.0), Sense::hover()); icons::draw(ui.painter(), i, r, c); title(ui, t); }); };
            let error = s(&u, "error");
            match s(&u, "phase") {
                "checking" => { ui.horizontal(|ui| { spinner(ui); title(ui, "Checking for updates…") }); }
                "downloading" => {
                    head(ui, I::Update, GREEN, &format!("Getting Ghost {latest}…"));
                    let (r, resp) = ui.allocate_exact_size(vec2(ui.available_width(), 6.0), Sense::hover());
                    let p = u["progress"].as_f64().unwrap_or(0.0) as f32;
                    resp.widget_info(|| WidgetInfo::labeled(Role::ProgressIndicator, true, format!("{:.0} percent", p * 100.0)));
                    ui.painter().rect_filled(r, CornerRadius::same(3), WELL);
                    ui.painter().rect_filled(Rect::from_min_size(r.min, vec2(r.width() * p.clamp(0.02, 1.0), 6.0)), CornerRadius::same(3), GREEN);
                }
                "ready" => {
                    head(ui, I::Update, GREEN, &format!("Ghost {latest} is ready"));
                    text(ui, if auto { "It installs by itself once nobody has been connected for a few minutes. Ghost restarts and devices reconnect on their own." } else { "Click Update now. Ghost restarts and devices reconnect on their own." }, 13.5, TEXT_2);
                    if !error.is_empty() { text(ui, error, 13.0, RED); }
                    ui.horizontal(|ui| {
                        if button("Update now", Kind::Primary).show(ui).clicked() { self.wish(act("install"), "") }
                        if !s(&u, "page").is_empty() && button("What’s new", Kind::Quiet).icon(I::External).show(ui).clicked() { self.wish(act("page"), "") }
                    });
                }
                "installing" => { ui.horizontal(|ui| { spinner(ui); title(ui, &format!("Installing Ghost {latest}…")) }); text(ui, "Ghost closes and opens again in a moment.", 13.5, TEXT_2); }
                "manual" => {
                    head(ui, I::Update, GREEN, &format!("Ghost {latest} is out"));
                    text(ui, "Download it and install it over this one. Your settings are kept.", 13.5, TEXT_2);
                    if button("Download", Kind::Secondary).icon(I::External).show(ui).clicked() { self.wish(act("page"), "") }
                }
                "error" => {
                    head(ui, I::Alert, RED, "Couldn’t check for updates");
                    text(ui, if error.is_empty() { "Ghost tries again later." } else { error }, 13.0, RED);
                    if button("Try again", Kind::Secondary).show(ui).clicked() { self.wish(act("check"), "") }
                }
                "dev" => { head(ui, I::Info, TEXT_2, &format!("Ghost {version}")); text(ui, "This copy of Ghost wasn’t installed with the installer, so it doesn’t update itself.", 13.5, TEXT_2); }
                p => {
                    let checked = u["checkedAt"].as_u64().or(u["checked_at"].as_u64()).filter(|t| *t > 0);
                    let again = row(ui, |ui| button("Check now", Kind::Secondary).show(ui).clicked(), |ui| {
                        title(ui, &format!("Ghost {version}{}", if p == "up-to-date" { " is up to date" } else { "" }));
                        text(ui, &checked.map_or("Ghost checks for new versions every few hours.".to_string(), |t| format!("Checked {}. Ghost checks again every few hours.", ago(t))), 13.0, TEXT_3);
                    });
                    if let Some(k) = u["skipped"].as_str() { text(ui, &format!("Ghost {k} didn’t start on this PC, so Ghost went back to this version and is waiting for the next one."), 13.0, AMBER); }
                    if !error.is_empty() { text(ui, error, 13.0, TEXT_2); }
                    if again { self.wish(act("check"), "") }
                }
            }
        });
    }

    // ---------- the PIN ----------
    fn pin_fields(&mut self, ui: &mut egui::Ui, hint: &str) -> bool {
        let w = ui.available_width();
        let each = if w > 440.0 { (w - 10.0) / 2.0 } else { w };
        let (bad, mut enter) = (!self.pin_error.is_empty(), false);
        ui.horizontal_wrapped(|ui| {
            ui.spacing_mut().item_spacing = vec2(10.0, 10.0);
            for i in 0..2 {
                let show = &mut self.show_pin;
                let r = Field { id: Id::unique(("pin", i).0.to_string() + &i.to_string()), label: if i == 0 { hint } else { "Same PIN again" }, hint: if i == 0 { hint } else { "Same PIN again" }, secret: Some(show), mono: true, max: 128, width: each, bad }.show(ui, &mut self.pin[i]);
                if r.changed() { self.pin_error.clear() }
                if r.lost_focus() && ui.input(|i| i.key_pressed(Key::Enter)) { if i == 0 { ui.memory_mut(|m| m.request_focus(Id::unique("pin1"))) } else { enter = true } }
            }
        });
        enter
    }
    fn close_pin(&mut self) { self.pin_open = false; self.pin = Default::default(); self.pin_error.clear(); self.show_pin = false }
    fn save_pin(&mut self, ctx: &egui::Context, done: impl FnOnce(&mut Window, &egui::Context) + 'static) {
        let (a, b) = (self.pin[0].trim().to_string(), self.pin[1].trim());
        self.pin_error = if a.is_empty() { "Type a PIN.".into() } else if a != b { "The two PINs don’t match.".into() } else { String::new() };
        if !self.pin_error.is_empty() || self.busy { return }
        self.busy = true;
        ctx.request_repaint();
        self.tell(json!({"do": "set-pin", "pin": a}), move |w, ctx, r| { w.busy = false; match r { Ok(()) => done(w, ctx), Err(e) => w.pin_error = if e.is_empty() { "That PIN can’t be used.".into() } else { e } } });
    }

    // ---------- the first time ----------
    fn setup(&mut self, ui: &mut egui::Ui) {
        let all = ui.max_rect();
        let p = ui.painter().clone();
        self.rain.show(ui, &p, all, 16.0, 0.75, true);
        egui::ScrollArea::vertical().auto_shrink(false).show(ui, |ui| {
            let w = 500f32.min(all.width() - 32.0);
            let id = Id::unique("setup height");
            let had: f32 = ui.data(|d| d.get_temp(id)).unwrap_or(560.0);
            ui.add_space(((all.height() - had) / 2.0).max(16.0));
            let r = ui.vertical_centered(|ui| {
                ui.set_max_width(w);
                Frame::new().fill(Color32::from_rgba_unmultiplied(3, 12, 7, 246)).stroke(Stroke::new(1.0, LINE_3)).corner_radius(CornerRadius::same(20)).inner_margin(Margin::symmetric(30, 28)).shadow(egui::Shadow { offset: [0, 0], blur: 60, spread: 0, color: fade(GREEN, 0.10) }).show(ui, |ui| {
                    ui.vertical_centered(|ui| {
                        brand(ui, &self.mark, true);
                        ui.add_space(4.0);
                        ui.add(egui::Label::new(egui::RichText::new("Welcome to Ghost").font(mono_bold(25.0)).color(TEXT)));
                        ui.add(egui::Label::new(rich("Two quick steps and you can use this PC from your phone or laptop, at home or away.", 14.5, TEXT_2, TEXT)).halign(Align::Center));
                    });
                    ui.add_space(14.0);
                    ui.with_layout(Layout::top_down(Align::Min), |ui| {
                        step(ui, 1, "**Name this PC**");
                        let mut v = self.name.clone().unwrap_or_else(|| s(&self.st, "name").into());
                        let r = Field { id: Id::unique("setup-name"), label: "Name this PC", hint: "", secret: None, mono: true, max: settings::MAX_NAME, width: f32::INFINITY, bad: false }.show(ui, &mut v);
                        if r.changed() || self.name.is_none() { self.name = Some(v) }
                        let first = Id::unique("focused once");
                        if !ui.data(|d| d.get_temp::<bool>(first)).unwrap_or(false) { ui.data_mut(|d| d.insert_temp(first, true)); r.request_focus() }
                        if r.lost_focus() && ui.input(|i| i.key_pressed(Key::Enter)) { ui.memory_mut(|m| m.request_focus(Id::unique("pin0"))) }
                        text(ui, "Your devices show this name.", 13.0, TEXT_3);
                        ui.add_space(8.0);
                        step(ui, 2, "**Choose a PIN**");
                        let enter = self.pin_fields(ui, "PIN");
                        if self.pin_error.is_empty() { text(ui, "At least 6 characters. Avoid easy ones like 123456. Anyone with this PIN and your address can control this PC.", 13.0, TEXT_3); } else { text(ui, &self.pin_error, 13.0, RED); }
                        ui.add_space(10.0);
                        if button(if self.busy { "One moment…" } else { "Start sharing this PC" }, Kind::Primary).icon(I::Arrow).big().wide().enabled(!self.busy).show(ui).clicked() || enter {
                            let name = self.name.clone().unwrap_or_default().trim().to_string();
                            if !name.is_empty() && name != s(&self.st, "name") { self.wish(json!({"do": "save", "patch": {"machineName": name}}), "") }
                            self.save_pin(ui.ctx(), |w, ctx| { w.close_pin(); w.name = None; w.wish(json!({"do": "share", "on": true}), ""); w.toasts.say(ctx, "All set. This PC is ready.") });
                        }
                    });
                });
            }).response.rect.height();
            if (r - had).abs() > 1.0 { ui.data_mut(|d| d.insert_temp(id, r)); ui.ctx().request_repaint() }
            ui.add_space(16.0);
        });
    }
    fn waiting(&mut self, ui: &mut egui::Ui) {
        let r = ui.max_rect();
        let mut c = ui.new_child(UiBuilder::new().max_rect(Rect::from_center_size(r.center(), vec2(360f32.min(r.width() - 32.0), 220.0))).layout(Layout::top_down(Align::Center)));
        brand(&mut c, &self.mark, true);
        c.add_space(10.0);
        if self.lost {
            c.add(egui::Label::new(rich("**Ghost isn’t answering.** It may have been closed, or it couldn’t start.", 14.5, TEXT_2, TEXT)).halign(Align::Center));
            c.add_space(8.0);
            if button("Start Ghost again", Kind::Primary).show(&mut c).clicked() { self.lost = false; let _ = platform::start_self(&["--hidden"]); }
        } else { spinner(&mut c); c.add(egui::Label::new(rich("Starting Ghost…", 14.5, TEXT_2, TEXT))); }
    }

    pub fn draw(&mut self, ui: &mut egui::Ui) {
        let ctx = ui.ctx().clone();
        let all = ui.max_rect();
        ui.painter().rect_filled(all, 0.0, BG);
        if self.st.is_null() || self.lost { self.waiting(ui) }
        else if self.st["hasPin"] != true && self.st["serverError"].is_null() { self.setup(ui) }
        else { self.dashboard(ui, all) }
        self.toasts.show(&ctx);
        ctx.request_repaint_after(Duration::from_secs(30));       // "for 5 min" stays right
    }
    fn dashboard(&mut self, ui: &mut egui::Ui, all: Rect) {
        for (k, t) in [(Key::Num1, Tab::Connect), (Key::Num2, Tab::Settings)] { if ui.input_mut(|i| i.consume_key(Modifiers::COMMAND, k)) { self.tab = t } }
        let wide = all.width() >= 800.0;
        let moving = !self.live() && self.st["serverError"].is_null();
        if wide {
            let rail = rail(ui, &mut self.rain, all, moving);
            let mut c = ui.new_child(UiBuilder::new().id_salt("rail").max_rect(rail.shrink2(vec2(24.0, 22.0))).layout(Layout::top_down(Align::Min)));
            let tools = 4.0 * 36.0 + 8.0;
            egui::ScrollArea::vertical().id_salt("status").max_height((c.available_height() - tools).max(160.0)).auto_shrink(false).show(&mut c, |ui| { ui.set_width(ui.available_width()); self.status(ui, true) });
            let mut b = c.new_child(UiBuilder::new().max_rect(Rect::from_min_max(pos2(rail.left() + 16.0, rail.bottom() - 18.0 - 4.0 * 36.0), pos2(rail.right() - 16.0, rail.bottom() - 10.0))).layout(Layout::top_down(Align::Min)));
            b.spacing_mut().item_spacing.y = 2.0;
            self.tools(&mut b);
            let mut c = ui.new_child(UiBuilder::new().id_salt("main").max_rect(Rect::from_min_max(pos2(rail.right() + 1.0, all.top()), all.max)).layout(Layout::top_down(Align::Min)));
            self.pages(&mut c, false);
        } else { self.pages(ui, true) }
    }
    fn pages(&mut self, ui: &mut egui::Ui, with_status: bool) {
        let all = ui.max_rect();
        if all.width() >= SIDE_BY_SIDE { return self.both(ui, all) }
        let pad = if with_status { 18.0 } else { 34.0 };
        if !with_status { ui.add_space(20.0); inset(ui, all.width(), pad, |ui| self.tabs(ui)); }
        egui::ScrollArea::vertical().id_salt(("page", self.tab == Tab::Connect)).auto_shrink(false).show(ui, |ui| {
            let w = ui.max_rect().width();
            inset(ui, w, pad, |ui| {
                if with_status { ui.add_space(16.0); self.status(ui, false); ui.add_space(16.0); self.tabs(ui) }
                ui.add_space(8.0);
                self.alerts(ui);
                match self.tab { Tab::Connect => self.connect(ui), Tab::Settings => self.settings(ui) }
                if with_status { ui.add_space(8.0); self.tools(ui) }
                ui.add_space(26.0);
            });
        });
    }
    /// A wide window has room for connecting and the settings beside each other: no tabs, nothing hidden.
    fn both(&mut self, ui: &mut egui::Ui, all: Rect) {
        const GAP: f32 = 44.0;
        let w = ((all.width() - 68.0 - GAP) / 2.0).min(780.0);
        let left = all.center().x - w - GAP / 2.0;
        for (n, t, i, label) in [(0.0, Tab::Connect, I::Link, "Connect"), (1.0, Tab::Settings, I::Gear, "Settings")] {
            let x = left + n * (w + GAP);
            // The scroll bar gets the space beside the column.
            let r = Rect::from_min_max(pos2(x, all.top()), pos2(x + w + 18.0, all.bottom()));
            let mut c = ui.new_child(UiBuilder::new().id_salt(label).max_rect(r).layout(Layout::top_down(Align::Min)));
            c.add_space(20.0);
            let (h, resp) = c.allocate_exact_size(vec2(w, 40.0), Sense::hover());
            resp.widget_info(|| WidgetInfo::labeled(Role::Label, true, label));
            icons::draw(c.painter(), i, Rect::from_center_size(pos2(h.left() + 11.0, h.center().y), Vec2::splat(18.0)), GREEN);
            let g = c.painter().layout_job(caps(label, mono_bold(13.0), GREEN));
            c.painter().galley(pos2(h.left() + 30.0, h.center().y - g.size().y / 2.0), g, GREEN);
            c.painter().hline(h.x_range(), h.bottom() + 1.0, Stroke::new(1.0, LINE_2));
            c.add_space(2.0);
            egui::ScrollArea::vertical().id_salt(("both", label)).auto_shrink(false).show(&mut c, |ui| {
                ui.set_width(w);
                ui.spacing_mut().item_spacing = vec2(8.0, 8.0);
                ui.add_space(8.0);
                if t == Tab::Connect { self.alerts(ui); self.connect(ui) } else { self.settings(ui) }
                ui.add_space(26.0);
            });
        }
    }
    fn tabs(&mut self, ui: &mut egui::Ui) {
        ui.horizontal(|ui| {
            ui.spacing_mut().item_spacing.x = 4.0;
            let news = matches!(s(&self.st["update"], "phase"), "ready" | "manual");
            for (t, i, label) in [(Tab::Connect, I::Link, "Connect"), (Tab::Settings, I::Gear, "Settings")] {
                let on = self.tab == t;
                let g = ui.painter().layout_job(caps(label, mono_bold(13.0), Color32::PLACEHOLDER));
                let (r, resp) = ui.allocate_exact_size(vec2(g.size().x + 54.0, 40.0), Sense::click());
                resp.widget_info(|| WidgetInfo::selected(Role::Tab, true, on, label));
                let h = ui.ctx().animate_bool(resp.id.with("h"), resp.hovered());
                let k = ui.ctx().animate_bool(resp.id.with("on"), on);
                ui.painter().rect_filled(r, R_CONTROL, fade(HOVER, h * 0.8));
                let c = mix(mix(TEXT_2, TEXT, h), GREEN, k);
                icons::draw(ui.painter(), i, Rect::from_center_size(pos2(r.left() + 21.0, r.center().y), Vec2::splat(18.0)), c);
                ui.painter().galley_with_override_text_color(pos2(r.left() + 38.0, r.center().y - g.size().y / 2.0), g, c);
                ui.painter().rect_filled(Rect::from_center_size(pos2(r.center().x, r.bottom() + 1.0), vec2((r.width() - 16.0) * k, 2.0)), CornerRadius::same(1), GREEN);
                if t == Tab::Settings && news { dot(ui, pos2(r.right() - 7.0, r.top() + 9.0), GREEN) }
                focus_ring(ui, &resp, R_CONTROL);
                if resp.on_hover_cursor(egui::CursorIcon::PointingHand).clicked() { self.tab = t }
            }
        });
        let (r, _) = ui.allocate_exact_size(vec2(ui.available_width(), 1.0), Sense::hover());
        ui.painter().hline(r.x_range(), r.center().y - 7.0, Stroke::new(1.0, LINE));
    }
}
impl eframe::App for Window {
    fn ui(&mut self, ui: &mut egui::Ui, _: &mut eframe::Frame) { let ctx = ui.ctx().clone(); self.size.look(&ctx); self.news(&ctx); self.draw(ui) }
    fn on_exit(&mut self, _: Option<&eframe::glow::Context>) { self.size.keep() }
    fn clear_color(&self, _: &egui::Visuals) -> [f32; 4] { [0.0, 0.0, 0.0, 1.0] }
}

/// From this width on, connecting and the settings stand beside each other.
const SIDE_BY_SIDE: f32 = 1180.0;

/// Keeps text lines a comfortable length, also on very wide screens.
pub fn inset(ui: &mut egui::Ui, w: f32, pad: f32, add: impl FnOnce(&mut egui::Ui)) {
    let inner = (w - pad * 2.0).min(780.0);
    ui.horizontal_top(|ui| { ui.spacing_mut().item_spacing.x = 0.0; ui.add_space(((w - inner) / 2.0).max(pad)); ui.vertical(|ui| { ui.set_width(inner); ui.spacing_mut().item_spacing = vec2(8.0, 8.0); add(ui) }) });
}
pub fn step(ui: &mut egui::Ui, n: usize, t: &str) {
    ui.horizontal_top(|ui| {
        let (r, _) = ui.allocate_exact_size(vec2(24.0, 22.0), Sense::hover());
        ui.painter().circle_stroke(r.center(), 10.0, Stroke::new(1.0, EDGE));
        ui.painter().text(r.center(), egui::Align2::CENTER_CENTER, n, mono_bold(11.5), GREEN);
        text(ui, t, 13.5, TEXT_2);
    });
}
pub fn tool(ui: &mut egui::Ui, i: I, label: &str) -> egui::Response {
    let (r, resp) = ui.allocate_exact_size(vec2(ui.available_width().min(320.0), 34.0), Sense::click());
    resp.widget_info(|| WidgetInfo::labeled(Role::Button, true, label));
    let t = ui.ctx().animate_bool(resp.id.with("h"), resp.hovered() || resp.has_focus());
    ui.painter().rect_filled(r, R_CONTROL, fade(HOVER, t));
    let c = mix(TEXT_2, GREEN_HI, t);
    icons::draw(ui.painter(), i, Rect::from_center_size(pos2(r.left() + 19.0, r.center().y), Vec2::splat(18.0)), c);
    ui.painter().text(pos2(r.left() + 38.0, r.center().y), egui::Align2::LEFT_CENTER, label, body(13.5), mix(TEXT_2, TEXT, t));
    focus_ring(ui, &resp, R_CONTROL);
    resp.on_hover_cursor(egui::CursorIcon::PointingHand)
}
/// One address in the list; picking it shows its code above.
fn choice(ui: &mut egui::Ui, on: bool, a: &Address) -> egui::Response {
    let (r, resp) = ui.allocate_exact_size(vec2(ui.available_width(), 50.0), Sense::click());
    resp.widget_info(|| WidgetInfo::selected(Role::RadioButton, true, on, format!("{}, {}, {}", a.place, a.tag, a.url)));
    let t = ui.ctx().animate_bool(resp.id.with("h"), resp.hovered());
    ui.painter().rect(r, R_CARD, mix(if on { CARD_HI } else { CARD }, HOVER, t), Stroke::new(1.0, if on { LINE_3 } else { mix(LINE, LINE_3, t) }), StrokeKind::Inside);
    icons::draw(ui.painter(), a.icon, Rect::from_center_size(pos2(r.left() + 27.0, r.center().y), Vec2::splat(20.0)), if on { GREEN } else { TEXT_2 });
    let g = ui.painter().layout_job(caps(&format!("{} · {}", a.place, a.tag), mono(10.5), if on { GREEN } else { TEXT_3 }));
    ui.painter().galley(pos2(r.left() + 50.0, r.top() + 9.0), g, TEXT);
    let p = ui.painter().with_clip_rect(Rect::from_min_max(r.min, pos2(r.right() - 40.0, r.bottom())));
    p.text(pos2(r.left() + 50.0, r.bottom() - 9.0), egui::Align2::LEFT_BOTTOM, &a.url, mono(13.0), if on { TEXT } else { TEXT_2 });
    icons::draw(ui.painter(), if on { I::Check } else { I::Qr }, Rect::from_center_size(pos2(r.right() - 24.0, r.center().y), Vec2::splat(18.0)), if on { GREEN } else { mix(TEXT_3, GREEN_HI, t) });
    focus_ring(ui, &resp, R_CARD);
    resp.on_hover_cursor(egui::CursorIcon::PointingHand)
}

#[cfg(test)]
mod tests {
    use super::*;
    use egui_kittest::{Harness, kittest::{By, NodeT, Queryable}};
    use std::cell::RefCell;
    use std::rc::Rc;

    fn state() -> Value {
        json!({"version": "3.0.0", "platform": "win32", "canShareSound": true, "name": "Studio PC", "hasPin": true, "wantSharing": true, "sharing": true, "locked": false, "session": null, "job": null, "recent": [], "serverError": null, "trouble": null,
            "prefs": {"autoShare": true, "keepAwake": false}, "update": {"phase": "up-to-date"}, "tailscale": {"installed": true, "running": true, "serveUrl": null},
            "addresses": [{"kind": "tailscale", "url": "http://100.101.102.103:3000"}, {"kind": "lan", "url": "http://192.168.1.5:3000"}]})
    }
    fn open(st: Value, w: f32, h: f32) -> (Harness<'static>, Rc<RefCell<Vec<Value>>>) {
        let mut me: Option<Window> = None;
        let wishes: Rc<RefCell<Vec<Value>>> = Default::default();
        let sent = wishes.clone();
        let mut t = Harness::builder().with_size(vec2(w, h)).build_ui(move |ui| {
            if ui.ctx().fonts(|f| !f.definitions().font_data.contains_key("inter")) { install(ui.ctx()); return }
            let me = me.get_or_insert_with(|| { let mut m = Window::new(ui.ctx()); m.wishes = sent.clone(); m.take(st.clone()); m });
            me.draw(ui);
        });
        t.run_steps(4);
        (t, wishes)
    }
    fn click(t: &mut Harness<'static>, name: &str) { t.get_by_label(name).click(); t.run_steps(4) }

    #[test]
    fn buttons_have_names_and_do_what_they_say() {
        let (mut t, sent) = open(state(), 1080.0, 1700.0);
        click(&mut t, "Pause sharing");
        click(&mut t, "Release stuck keys");
        t.get_by_label("QR code for http://100.101.102.103:3000");
        click(&mut t, "At home, Wi-Fi or cable, http://192.168.1.5:3000");
        t.get_by_label("QR code for http://192.168.1.5:3000");
        click(&mut t, "Turn on secure link");
        click(&mut t, "Settings");
        t.get_by_role_and_label(Role::Switch, "Keep this PC awake").click();
        t.run_steps(4);
        assert_eq!(*sent.borrow(), [json!({"do": "share", "on": false}), json!({"do": "release"}), json!({"do": "tailscale", "action": "enable"}), json!({"do": "save", "patch": {"keepAwake": true}})]);
    }
    #[test]
    fn after_an_update_the_window_says_what_changed_once() {
        let mut st = state();
        st["news"] = json!({"list": ["One thing is better.", "Another is new."], "more": 3});
        let (mut t, sent) = open(st, 1080.0, 1700.0);
        t.get_by_label("Another is new.");
        t.get_by_label("and 3 more");
        click(&mut t, "Got it");
        assert!(t.query_by_label("Another is new.").is_none());
        assert_eq!(*sent.borrow(), [json!({"do": "news-seen"})]);
    }
    #[test]
    fn a_wide_window_shows_everything_at_once() {
        let (mut t, sent) = open(state(), 1900.0, 1700.0);
        t.get_by_label("Copy address");
        t.get_by_role_and_label(Role::Switch, "Keep this PC awake").click();
        t.run_steps(4);
        assert_eq!(*sent.borrow(), [json!({"do": "save", "patch": {"keepAwake": true}})]);
        let (t, _) = open(state(), 1080.0, 1700.0);
        assert!(t.query_by_label("Keep this PC awake").is_none(), "a smaller one has tabs");
    }
    #[test]
    fn a_new_pin_must_be_typed_twice() {
        let (mut t, sent) = open(state(), 1080.0, 1700.0);
        click(&mut t, "Settings");
        click(&mut t, "Change PIN");
        let write = |t: &mut Harness<'static>, field: &'static str, v: &str| {
            // An empty PIN box is an ordinary one until something is in it.
            for step in 0..2 {
                let n = t.get(By::new().label(field).predicate(|n| matches!(n.role(), egui::accesskit::Role::PasswordInput | egui::accesskit::Role::TextInput)));
                if step == 0 { n.focus() } else { n.type_text(v) }
                t.run_steps(2);
            }
        };
        write(&mut t, "New PIN", "739154");
        write(&mut t, "Same PIN again", "73915");
        click(&mut t, "Save PIN");
        t.get_by_label("The two PINs don’t match.");
        assert!(sent.borrow().is_empty());
        write(&mut t, "Same PIN again", "4");
        t.key_press(Key::Enter);
        t.run_steps(3);
        assert_eq!(*sent.borrow(), [json!({"do": "set-pin", "pin": "739154"})]);
    }
    #[test]
    fn everything_can_be_reached_with_the_tab_key() {
        let (mut t, _) = open(state(), 1080.0, 1700.0);
        let mut seen = std::collections::BTreeSet::new();
        for _ in 0..24 {
            t.key_press(Key::Tab);
            t.run_steps(2);
            if let Some(n) = t.root().children_recursive().find(|n| n.is_focused()) { seen.insert(n.accesskit_node().label().unwrap_or_default().to_string()); }
        }
        for want in ["Pause sharing", "Received files", "Release stuck keys", "Logs", "Connect", "Settings", "Copy address", "Turn on secure link"] { assert!(seen.contains(want), "{want} not in {seen:?}") }
    }
    #[test]
    fn every_state_can_be_drawn_at_every_size() {
        let live = json!({"device": {"name": "iPhone", "kind": "phone", "browser": "Safari", "address": "100.90.1.2"}, "since": now_ms(), "stats": {"rtt": 14, "fps": 58, "width": 3440, "height": 1440, "kbps": 8200}});
        for (k, v) in [("session", live), ("wantSharing", json!(false)), ("serverError", json!("Port 3000 is in use.")), ("addresses", json!([])), ("hasPin", json!(false)), ("job", json!({"phase": "error"})), ("tailscale", json!({})), ("name", json!("")), ("prefs", json!(null))] {
            let mut st = state();
            st[k] = v;
            for (w, h) in [(400.0, 480.0), (1080.0, 740.0), (3440.0, 1400.0)] {
                let (mut t, _) = open(st.clone(), w, h);
                if w < 2000.0 && t.query_by_label("Settings").is_some() { click(&mut t, "Settings") }
            }
        }
        for phase in ["idle", "checking", "downloading", "ready", "installing", "manual", "error", "dev", "something new"] {
            let mut st = state();
            st["update"] = json!({"phase": phase, "latest": "3.1.0", "progress": 0.4, "error": "", "checkedAt": now_ms()});
            let (mut t, _) = open(st, 1080.0, 740.0);
            click(&mut t, "Settings");
        }
    }
}
