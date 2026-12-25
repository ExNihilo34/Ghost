//! The other computer's screen in the window: the picture, the bar above it, and everything your
//! mouse and keyboard do on it.
use super::*;
use eframe::egui::{Event, Modifiers, PointerButton, ViewportCommand};
use std::collections::BTreeMap;

const BAR: f32 = 46.0;
const CLOSEST: u8 = 12;     // four times as large
fn whole_steps(rest: &mut f32, d: f32) -> i8 { *rest += d; let n = (*rest / 100.0).trunc(); *rest -= n * 100.0; n.clamp(-12.0, 12.0) as i8 }
fn times(closer: u8) -> f32 { 1.0 + f32::from(closer) * 0.25 }

/// What is pressed right now, and what the other computer was told about it.
#[derive(Default)]
pub struct Hands {
    held: BTreeMap<Key, &'static str>, buttons: u8, wheel: Vec2, focused: bool,
    /// The keyboard drives the bar instead of the other computer.
    pub bar: bool, full: bool, reveal: Option<Instant>, typed: bool,
    /// How much closer than "fits the window": 0 is not at all, each step a quarter more.
    pub closer: u8, nearing: f32,
}
impl Hands {
    pub fn reset(&mut self) { self.held.clear(); self.buttons = 0; self.wheel = Vec2::ZERO; self.bar = false; self.closer = 0; self.nearing = 0.0 }
    pub fn full(&mut self, ctx: &egui::Context, on: bool) { if self.full != on { self.full = on; ctx.send_viewport_cmd(ViewportCommand::Fullscreen(on)) } }
}

impl Viewer {
    /// Closer (1), back (-1), or everything again (0).
    fn look_closer(&mut self, ctx: &egui::Context, by: i8) {
        let was = self.hands.closer;
        self.hands.closer = if by == 0 { 0 } else { was.saturating_add_signed(by).min(CLOSEST) };
        if was == 0 && self.hands.closer > 0 { self.toasts.say(ctx, "Move the mouse to look around. Ctrl+Alt+0 shows everything again.") }
        ctx.request_repaint();
    }
    fn at_work(&self) -> bool { self.page == Page::Live && self.trouble.is_none() && self.dialog.is_none() }

    /// Keys go to the other computer before Ghost's own window sees them, so Tab, Esc and every
    /// shortcut work over there.
    pub fn keyboard(&mut self, ctx: &egui::Context, raw: &mut egui::RawInput) {
        let ours = !self.at_work() || self.hands.bar || egui::Popup::is_any_open(ctx);
        if raw.focused != self.hands.focused { self.hands.focused = raw.focused; if let Some(c) = &self.clip { let _ = c.send(clip::Clip::Watch(raw.focused)); } if !raw.focused { self.let_go() } }
        if ours {
            crate::platform::caught_keys();
            if !self.hands.held.is_empty() { self.let_go() }
            for e in &mut raw.events {
                // This window hears Ctrl+C as a key; its own text boxes want to hear "copy".
                if let Event::Key { key, pressed: true, modifiers, .. } = e && modifiers.command_only() {
                    match key {
                        Key::C => *e = Event::Copy,
                        Key::X => *e = Event::Cut,
                        Key::V => if let Some(t) = arboard::Clipboard::new().ok().and_then(|mut c| c.get_text().ok()) { *e = Event::Paste(t) },
                        _ => {}
                    }
                }
            }
            return;
        }
        // Keys that Windows would have kept arrive beside the others. The Windows key goes first, so that
        // Win+D is one; the rest belongs before the moment that Alt or Ctrl is let go.
        let (mut first, mut late): (Vec<_>, Vec<_>) = crate::platform::caught_keys().into_iter().partition(|(code, down)| *down && code.starts_with("Meta"));
        self.caught(ctx, &mut first);
        let mut rest = vec![];
        for e in std::mem::take(&mut raw.events) {
            match e {
                Event::Key { key, physical_key, pressed, modifiers, .. } => { let k = physical_key.unwrap_or(key); if !pressed && !late.is_empty() && keys::code(k).is_some_and(|c| c.starts_with("Alt") || c.starts_with("Control")) { self.caught(ctx, &mut late) } self.key(ctx, k, pressed, modifiers); self.hands.typed = pressed && keys::code(k).is_some() }
                // Letters come with their key. Text without one (an accent menu, an input method) is typed as it is.
                Event::Text(t) => if !std::mem::take(&mut self.hands.typed) { self.tell(json!({"type": "text", "text": t})) },
                Event::Ime(egui::ImeEvent::Commit(t)) => self.tell(json!({"type": "text", "text": t})),
                Event::Copy | Event::Cut | Event::Paste(_) | Event::Ime(_) => {}
                e => rest.push(e),
            }
        }
        self.caught(ctx, &mut late);
        raw.events = rest;
    }
    fn caught(&mut self, ctx: &egui::Context, list: &mut Vec<(&'static str, bool)>) {
        for (code, down) in list.drain(..) {
            let k = match code { "MetaLeft" => Key::SuperLeft, "MetaRight" => Key::SuperRight, "Tab" => Key::Tab, "Escape" => Key::Escape, "F4" => Key::F4, _ => Key::Space };
            self.key(ctx, k, down, Modifiers::NONE);
        }
    }
    fn let_go(&mut self) { if !self.hands.held.is_empty() || self.hands.buttons != 0 { self.tell(json!({"type": "release-all"})) } self.hands.held.clear(); self.hands.buttons = 0; }

    fn key(&mut self, ctx: &egui::Context, k: Key, down: bool, m: Modifiers) {
        // Ghost's own two: everything else belongs to the other computer.
        if down && m.ctrl && m.alt && matches!(k, Key::Enter | Key::M) {
            self.let_go();
            if k == Key::Enter { let on = !self.hands.full; self.full_screen(ctx, on) } else { self.hands.bar = true; self.hands.reveal = Some(Instant::now()) }
            return;
        }
        // (AltGr on European keyboards counts as Ctrl+Alt on Windows, and types letters.)
        if down && m.ctrl && m.alt && !self.hands.held.contains_key(&Key::AltRight) && let Some(by) = match k { Key::Plus | Key::Equals => Some(1), Key::Minus => Some(-1), Key::Num0 => Some(0), _ => None } { self.let_go(); self.look_closer(ctx, by); return }
        let Some(code) = keys::code(k) else { return };
        if !down {
            if let Some(sent) = self.hands.held.remove(&k) { self.tell(json!({"type": "keyup", "code": sent, "key": ""})) }
            return;
        }
        let mac = self.now.platform == "darwin" && self.book.prefs.my_shortcuts;
        let command = self.kind().command;
        let holds = |h: &Hands| h.held.values().any(|c| *c == command || (command == "ControlLeft" && *c == "ControlRight") || (command == "MetaLeft" && *c == "MetaRight"));
        if k == Key::V && holds(&self.hands) && !m.alt && let Some(c) = &self.clip { let _ = c.send(clip::Clip::Paste { command, held: true }); return }
        if mac && !m.alt && let Some(combo) = keys::mac_combo(code, m.ctrl) {
            // Ctrl went over as ⌘: lift it for a moment, or it would join in.
            let lifted: Vec<&str> = self.hands.held.values().copied().filter(|c| c.starts_with("Meta")).collect();
            for c in &lifted { self.tell(json!({"type": "keyup", "code": c, "key": ""})) }
            self.tell(json!({"type": "combo", "keys": combo}));
            for c in &lifted { self.tell(json!({"type": "keydown", "code": c, "key": ""})) }
            return;
        }
        let sent = if mac { keys::for_mac(code) } else { code };
        self.hands.held.insert(k, sent);
        self.tell(json!({"type": "keydown", "code": sent, "key": ""}));
    }

    fn full_screen(&mut self, ctx: &egui::Context, on: bool) {
        self.hands.full(ctx, on);
        if on { self.hands.reveal = None; self.toasts.say(ctx, if crate::platform::CATCHES_KEYS { "Every key goes over now. Ctrl+Alt+Enter leaves full screen; the bar is at the top edge." } else { "Ctrl+Alt+Enter leaves full screen; the bar is at the top edge." }) }
    }

    // ---------- the picture ----------
    pub fn screen(&mut self, ui: &mut egui::Ui) {
        let ctx = ui.ctx().clone();
        let all = ui.max_rect();
        let full = self.hands.full;
        ctx.request_repaint_after(Duration::from_millis(500));
        let area = if full { all } else { Rect::from_min_max(pos2(all.left(), all.top() + BAR), all.max) };
        self.picture(ui, area);
        if self.trouble.is_none() { self.file_pill(&ctx) }
        // In full screen the bar comes down when the mouse rests against the top edge.
        if full {
            let y = ctx.input(|i| i.pointer.latest_pos()).map_or(999.0, |p| p.y - all.top());
            if y < 3.0 && self.hands.buttons == 0 || self.hands.bar || egui::Popup::is_any_open(&ctx) || (self.hands.reveal.is_some() && y < BAR + 8.0) { self.hands.reveal = Some(Instant::now()) }
            if self.hands.reveal.is_some_and(|t| t.elapsed() > Duration::from_millis(700)) { self.hands.reveal = None }
        }
        let k = ctx.animate_bool(Id::unique("bar"), !full || self.hands.reveal.is_some());
        if k > 0.0 {
            let r = Rect::from_min_size(all.min - vec2(0.0, BAR * (1.0 - k)), vec2(all.width(), BAR));
            egui::Area::new(Id::unique("the bar")).order(egui::Order::Middle).fixed_pos(r.min).constrain(false).show(&ctx, |ui| { ui.set_min_size(r.size()); ui.set_max_size(r.size()); self.bar(ui, r) });
        }
        if self.hands.bar && (ctx.input(|i| i.key_pressed(Key::Escape)) && !egui::Popup::is_any_open(&ctx)) { self.hands.bar = false; ctx.memory_mut(|m| if let Some(f) = m.focused() { m.surrender_focus(f) }) }
        // The keyboard belongs to the picture, not to a button that was clicked.
        if self.at_work() && !self.hands.bar && !egui::Popup::is_any_open(&ctx) { ctx.memory_mut(|m| if let Some(f) = m.focused() { m.surrender_focus(f) }) }
        self.troubles(&ctx, all);
        crate::platform::catch_keys((full && self.at_work() && self.hands.focused && !self.hands.bar && !egui::Popup::is_any_open(&ctx)).then_some(&ctx));
        let dropped: Vec<_> = ctx.input(|i| i.raw.dropped_files.iter().map(|f| f.path().to_path_buf()).filter(|p| p.is_absolute()).collect());
        if !dropped.is_empty() && let Some(l) = &self.link { l.order(Order::Send(dropped)) }
        if !ctx.input(|i| i.raw.hovered_files.is_empty()) && self.at_work() {
            let p = ctx.layer_painter(egui::LayerId::new(egui::Order::Foreground, Id::unique("drop here")));
            p.rect(area.shrink(10.0), R_CARD, Color32::from_rgba_unmultiplied(0, 24, 9, 200), Stroke::new(2.0, GREEN), StrokeKind::Inside);
            p.text(area.center(), egui::Align2::CENTER_CENTER, format!("Drop to send to {}", self.now.title()), mono_bold(20.0), GREEN_HI);
        }
    }
    /// Where the picture lies in `area`.
    pub(super) fn lay(&self, ctx: &egui::Context, area: Rect) -> Option<Rect> {
        let size = self.picture.as_ref()?.resolution_vec2();
        let px = ctx.pixels_per_point();
        let k = (area.width() / size.x).min(area.height() / size.y);
        let own = if self.hands.closer > 0 { size * k * times(self.hands.closer) } else if self.book.prefs.actual_size { size / px } else { return Some(Rect::from_center_size(area.center(), size * k)) };
        // Bigger than the window: it slides along with the mouse.
        let at = ctx.input(|i| i.pointer.latest_pos()).unwrap_or(area.center());
        let slide = |have: f32, want: f32, t: f32| if want <= have { (have - want) / 2.0 } else { (have - want) * ((t - 0.06) / 0.88).clamp(0.0, 1.0) };
        let t = (at - area.min) / area.size();
        let from = area.min + vec2(slide(area.width(), own.x, t.x), slide(area.height(), own.y, t.y));
        Some(Rect::from_min_size(pos2((from.x * px).round() / px, (from.y * px).round() / px), own))
    }
    fn picture(&mut self, ui: &mut egui::Ui, area: Rect) {
        let ctx = ui.ctx().clone();
        let Some(r) = self.lay(&ctx, area) else { return };
        let tint = if self.trouble.is_some() { Color32::from_gray(70) } else { Color32::WHITE };
        let p = ui.painter().with_clip_rect(area);
        p.image(self.picture.as_ref().expect("laid out").id(), r, Rect::from_min_max(pos2(0.0, 0.0), pos2(1.0, 1.0)), tint);
        let resp = ui.interact(area, Id::unique("their screen"), Sense::click_and_drag());
        let name = self.now.title();
        resp.widget_info(|| WidgetInfo::labeled(Role::Image, true, format!("The screen of {name}")));
        if !self.at_work() { return }
        let over = resp.contains_pointer() && !egui::Popup::is_any_open(&ctx);
        let to = |q: egui::Pos2| ((q.x - r.left()) / r.width(), (q.y - r.top()) / r.height());
        let mut moved = None;
        for e in ctx.input(|i| i.events.clone()) {
            match e {
                Event::PointerMoved(q) if over || self.hands.buttons != 0 => moved = Some(to(q)),
                Event::PointerButton { pos, button, pressed, .. } => {
                    let n = match button { PointerButton::Primary => 0, PointerButton::Middle => 1, PointerButton::Secondary => 2, PointerButton::Extra1 => 3, PointerButton::Extra2 => 4 };
                    let bit = 1u8 << n;
                    if pressed && !(over && r.contains(pos)) || !pressed && self.hands.buttons & bit == 0 { continue }
                    if pressed { self.hands.buttons |= bit } else { self.hands.buttons &= !bit }
                    let (x, y) = to(pos);
                    moved = None;
                    self.tell(json!({"type": if pressed { "mousedown" } else { "mouseup" }, "button": n, "x": x.clamp(0.0, 1.0), "y": y.clamp(0.0, 1.0)}));
                }
                Event::MouseWheel { unit, delta, modifiers, .. } if over => {
                    let d = delta * match unit { egui::MouseWheelUnit::Point => 1.0, egui::MouseWheelUnit::Line => 100.0, egui::MouseWheelUnit::Page => 800.0 };
                    // A trackpad sends many small movements: a hundred points make one step.
                    if modifiers.ctrl && modifiers.alt { let n = whole_steps(&mut self.hands.nearing, d.y); if n != 0 { self.look_closer(&ctx, n) } } else { self.hands.wheel -= d }
                }
                _ => {}
            }
        }
        if let (Some((x, y)), Some(l)) = (moved, &self.link) { l.order(Order::Move(x.clamp(0.0, 1.0), y.clamp(0.0, 1.0))) }
        let w = std::mem::take(&mut self.hands.wheel);
        if w.length() > 0.5 && let Some(q) = ctx.input(|i| i.pointer.latest_pos()) {
            let (x, y) = to(q);
            self.tell(json!({"type": "wheel", "deltaX": (w.x * 10.0).round() / 10.0, "deltaY": (w.y * 10.0).round() / 10.0, "x": x.clamp(0.0, 1.0), "y": y.clamp(0.0, 1.0)}));
        }
        if over && let Some(q) = ctx.input(|i| i.pointer.latest_pos()).filter(|q| r.contains(*q)) {
            // The real pointer comes with the picture; this small dot shows where your hand already is.
            ctx.set_cursor_icon(egui::CursorIcon::None);
            p.circle(q, 2.6, Color32::WHITE, Stroke::new(1.4, Color32::from_black_alpha(200)));
        }
    }

    // ---------- the bar ----------
    fn bar(&mut self, ui: &mut egui::Ui, r: Rect) {
        let ctx = ui.ctx().clone();
        ui.painter().rect_filled(r, 0.0, RAIL);
        ui.painter().hline(r.x_range(), r.bottom() - 0.5, Stroke::new(1.0, LINE_2));
        let mut l = ui.new_child(UiBuilder::new().id_salt("left").max_rect(r.shrink2(vec2(10.0, 6.0))).layout(Layout::left_to_right(Align::Center)));
        l.spacing_mut().item_spacing.x = 4.0;
        let back = icon_button(&mut l, I::Back, "Disconnect");
        if self.hands.bar && ctx.memory(|m| m.focused().is_none()) { back.request_focus() }
        if back.clicked() { self.go_home(&ctx); return }
        let slim = r.width() < 700.0;
        let delay = self.remote.delay.filter(|_| self.trouble.is_none());
        let quiet = self.trouble.is_none() && self.remote.quiet;
        let color = match (self.trouble.is_some() || quiet, delay) { (true, _) => AMBER, (_, Some(d)) if d >= 150 => RED, (_, Some(d)) if d >= 60 => AMBER, _ => GREEN };
        let name = pill(&mut l, &self.now.title(), &if quiet { "no answer, waiting".into() } else { delay.map(|d| format!("{d} ms")).unwrap_or_default() }, color, if slim { 120.0 } else { 260.0 });
        menu(&name, 300.0, |ui| self.about(ui, &ctx));
        if self.hands.closer > 0 && button(&format!("{:.0} %", times(self.hands.closer) * 100.0), Kind::Quiet).icon(I::Eye).show(&mut l).on_hover_text("Show everything again (Ctrl+Alt+0)").clicked() { self.look_closer(&ctx, 0) }

        let mut b = ui.new_child(UiBuilder::new().id_salt("right").max_rect(r.shrink2(vec2(10.0, 6.0))).layout(Layout::right_to_left(Align::Center)));
        b.spacing_mut().item_spacing.x = 2.0;
        if icon_button_on(&mut b, I::Full, if self.hands.full { "Leave full screen (Ctrl+Alt+Enter)" } else { "Full screen (Ctrl+Alt+Enter)" }, self.hands.full).clicked() { let on = !self.hands.full; self.full_screen(&ctx, on) }
        let v = icon_button(&mut b, I::Gear, "Picture and settings");
        menu(&v, 290.0, |ui| self.view_menu(ui, &ctx));
        if self.remote.info["sound"] == true && crate::platform::HAS_SPEAKER {
            let on = self.book.prefs.sound;
            if icon_button(&mut b, if on { I::Sound } else { I::Mute }, if on { "Sound is on" } else { "Sound is off" }).clicked() { self.book.prefs.sound = !on; self.book.save(); if let Some(l) = &self.link { l.order(Order::Sound(!on)) } }
        }
        let f = icon_button(&mut b, I::Folder, "Files and clipboard");
        menu(&f, 290.0, |ui| self.file_menu(ui, &ctx));
        let k = icon_button(&mut b, I::Keys, "Keys and shortcuts");
        menu(&k, 290.0, |ui| self.key_menu(ui, &ctx));
        let screens = self.remote.displays["displays"].as_array().cloned().unwrap_or_default();
        if screens.len() > 1 { let s = icon_button(&mut b, I::Screens, "Screens"); menu(&s, 270.0, |ui| {
            let now = self.remote.displays["activeId"].clone();
            for d in &screens {
                let (on, px) = (d["id"] == now, &d["pixels"]);
                if item(ui, Some(I::Monitor), d["label"].as_str().unwrap_or("Screen"), &px["width"].as_u64().map(|w| format!("{w} × {}", px["height"])).unwrap_or_default(), on).clicked() { self.tell(json!({"type": "switch-display", "displayId": d["id"]})) }
            }
        }) }
    }
    fn about(&mut self, ui: &mut egui::Ui, ctx: &egui::Context) {
        let r = &self.remote;
        let pic = self.picture.as_ref().map(|p| p.resolution()).unwrap_or_default();
        heading(ui, &self.now.title());
        if r.delays.len() > 1 { let top = r.delays.iter().copied().fold(40.0, f32::max) * 1.15; graph(ui, 44.0, &r.delays, top, "Delay over the last minute"); ui.add_space(2.0) }
        let (color, words, saver) = verdict(r.delay, r.loss, &r.stats, self.kind().noun, &self.book.prefs.quality);
        ui.horizontal(|ui| {
            ui.add_space(10.0);
            let (d, _) = ui.allocate_exact_size(vec2(8.0, 18.0), Sense::hover());
            dot(ui, d.center(), color);
            ui.vertical(|ui| text(ui, &words, 13.0, if color == GREEN { TEXT_2 } else { TEXT }));
        });
        ui.add_space(4.0);
        let pc = &r.stats["pc"];
        let part = |a: &Value, b: &Value| a.as_f64().zip(b.as_f64()).filter(|(_, b)| *b > 0.0).map(|(a, b)| format!("{:.0} %", a / b * 100.0));
        let noun = self.kind().noun;
        for (k, v) in [
            ("Delay".to_string(), r.delay.map(|d| format!("{d} ms"))), ("Picture".into(), Some(format!("{} × {}, {} a second", pic[0], pic[1], r.fps))), ("Speed".into(), r.kbps.map(|k| ui::rate(k as f64))),
            ("Link".into(), Some(r.link.to_string()).filter(|l| !l.is_empty())), (format!("{noun} processor"), pc["cpu"].as_f64().map(|c| format!("{c:.0} %"))), (format!("{noun} memory"), part(&pc["memUsed"], &pc["memTotal"])),
        ] { if let Some(v) = v { fact(ui, &k, &v) } }
        separator(ui);
        if saver && item(ui, Some(I::Gear), "Switch to Data saver", "Smaller pictures, quicker answers", false).clicked() { self.quality("saver") }
        if item(ui, Some(I::X), "Release stuck keys and mouse", "", false).clicked() { self.hands.reset(); self.tell(json!({"type": "release-all"})); self.toasts.say(ctx, "Released all keys and buttons") }
        if let Some(u) = self.remote.welcome["update"].as_str().map(String::from) && item(ui, Some(I::Update), &format!("Update it to Ghost {u}"), "", false).clicked() {
            if let Some(l) = &self.link { l.order(Order::Signal(json!({"type": "update-now"}))) }
            self.toasts.say(ctx, "Updating. It reconnects by itself in about a minute.");
        }
        let others: Vec<Computer> = self.book.sorted().into_iter().filter(|c| c.id != self.now.id).take(5).collect();
        for c in others.iter().filter(|c| !c.macs.is_empty()) {
            if item(ui, Some(I::Power), &format!("Wake {}", c.title()), "", false).clicked() && let Some(l) = &self.link { for m in &c.macs { l.order(Order::Signal(json!({"type": "wake", "mac": m}))) } }
        }
        if !others.is_empty() { separator(ui) }
        for c in &others { if item(ui, Some(I::Monitor), &format!("Switch to {}", c.title()), "", false).clicked() { self.ask(ctx, &c.id.clone()) } }
        separator(ui);
        if item(ui, Some(I::Power), "Disconnect", "", false).clicked() { self.go_home(ctx) }
    }
    fn quality(&mut self, k: &str) { self.book.prefs.quality = k.into(); self.book.save(); self.tell(json!({"type": "quality", "preset": k})) }
    fn view_menu(&mut self, ui: &mut egui::Ui, ctx: &egui::Context) {
        heading(ui, "Picture");
        for (k, t, sub) in [("auto", "Automatic", "Adapts to the connection"), ("sharp", "Sharp", "Best for reading"), ("smooth", "Smooth", "Best for video and moving pictures"), ("saver", "Data saver", "For slow connections")] {
            if item(ui, None, t, sub, self.book.prefs.quality == k).clicked() { self.quality(k) }
        }
        separator(ui);
        if item_with(ui, "Look closer", "Ctrl Alt +").clicked() { self.look_closer(ctx, 1) }
        if self.hands.closer > 0 && item_with(ui, "Show everything again", "Ctrl Alt 0").clicked() { self.look_closer(ctx, 0) }
        let a = self.book.prefs.actual_size;
        if item(ui, None, "Fit to the window", "", !a).clicked() || item(ui, None, "Actual size", "Slides along with the mouse", a).clicked() { self.book.prefs.actual_size = !a; self.book.save() }
        if self.now.platform == "win32" {
            separator(ui);
            heading(ui, "Its screen size");
            if self.remote.mode.is_null() { self.remote.mode = json!({}); self.tell(json!({"type": "display-mode", "op": "list"})) }
            if item(ui, Some(I::Full), "Fit this screen", "The closest size it has", false).clicked() { self.fit(ctx) }
            if item(ui, None, "Fit every time I connect", "", self.now.auto_fit).clicked() { let on = !self.now.auto_fit; self.change(|c| c.auto_fit = on); if on { self.fit(ctx) } }
            let m = self.remote.mode.clone();
            egui::ScrollArea::vertical().max_height(150.0).show(ui, |ui| for x in m["modes"].as_array().into_iter().flatten() {
                if item(ui, None, &format!("{} × {}", x["width"], x["height"]), "", x["width"] == m["width"] && x["height"] == m["height"]).clicked() { self.tell(json!({"type": "display-mode", "op": "set", "width": x["width"], "height": x["height"]})) }
            });
            if m["changed"] == true && item(ui, Some(I::Back), "Back to its normal size", "", false).clicked() { self.tell(json!({"type": "display-mode", "op": "reset"})) }
        }
        separator(ui);
        let c = self.book.prefs.clipboard;
        if item(ui, None, "Share the clipboard", "Copy here, paste there", c).clicked() { self.book.prefs.clipboard = !c; self.book.save(); if let Some(l) = &self.link { self.clip = Some(clip::start(l.orders(), !c)) } }
        if self.now.platform == "darwin" { let k = self.book.prefs.my_shortcuts; if item(ui, None, "Use this keyboard’s shortcuts", "Ctrl+C copies on the Mac too", k).clicked() { self.book.prefs.my_shortcuts = !k; self.book.save() } }
    }
    fn key_menu(&mut self, ui: &mut egui::Ui, ctx: &egui::Context) {
        let k = self.kind();
        heading(ui, "Send to it");
        for s in k.shortcuts { if item_with(ui, s.label, s.show).clicked() { self.tell(json!({"type": "combo", "keys": s.keys})) } }
        separator(ui);
        if self.remote.info["lock"] == true && item(ui, Some(I::Lock), &format!("Lock the {}", k.noun), "Ghost can’t unlock it again", false).clicked() { self.tell(json!({"type": "lock"})); self.toasts.say(ctx, format!("Locked. Unlock it at the {} itself.", k.noun)) }
        egui::Frame::new().inner_margin(egui::Margin::symmetric(12, 4)).show(ui, |ui| ui.with_layout(egui::Layout::top_down(egui::Align::Min), |ui| text(ui, k.cannot, 12.0, TEXT_3)));      // (menus stretch their lines)
        separator(ui);
        // These never go over: they are the only keys this window keeps for itself.
        heading(ui, "This window’s own keys");
        if item_with(ui, if self.hands.full { "Leave full screen" } else { "Full screen" }, "Ctrl Alt Enter").clicked() { let on = !self.hands.full; self.full_screen(ctx, on) }
        if item_with(ui, "Look closer", "Ctrl Alt +").clicked() { self.look_closer(ctx, 1) }
        if item_with(ui, "Step back", "Ctrl Alt −").clicked() { self.look_closer(ctx, -1) }
        if item_with(ui, "Show everything", "Ctrl Alt 0").clicked() { self.look_closer(ctx, 0) }
        if item_with(ui, "This bar, by keyboard", "Ctrl Alt M").clicked() { self.hands.bar = true }
    }
    fn file_menu(&mut self, ui: &mut egui::Ui, ctx: &egui::Context) {
        let k = self.kind();
        heading(ui, "Files");
        if item(ui, Some(I::Send), &format!("Send files to the {}…", k.noun), "Or drop them on the picture", false).clicked() && let Some(l) = &self.link {
            let (to, name) = (l.orders(), self.now.title());
            std::thread::spawn(move || if let Some(list) = rfd::FileDialog::new().set_title(format!("Send to {name}")).pick_files() { let _ = to.send(Order::Send(list)); });
        }
        if self.remote.info["pull"] == true && item(ui, Some(I::Update), &format!("Get files from the {}…", k.noun), "Pick them in the window that opens there", false).clicked() { self.tell(json!({"type": "file-pull"})) }
        if item(ui, Some(I::Folder), "Open received files", "", false).clicked() { self.open_received(ctx) }
        separator(ui);
        heading(ui, "Clipboard");
        if item(ui, Some(I::Clip), "Paste over there", "Text or a picture you copied here", false).clicked() && let Some(c) = &self.clip { let _ = c.send(clip::Clip::Paste { command: k.command, held: false }); }
        if item(ui, Some(I::Eye), "Save a picture of the screen", "", false).clicked() { self.shot(ctx) }
    }
    fn shot(&mut self, ctx: &egui::Context) {
        let Some(img) = &self.last else { return };
        let t = crate::platform::local(now_ms());
        let name = crate::host::transfers::safe_name(&format!("{} {}-{:02}-{:02} {:02}.{:02}.{:02}.png", self.now.title(), t.year, t.month, t.day, t.hour, t.minute, now_ms() / 1000 % 60));
        let to = crate::util::received_dir().join(&name);
        let ok = png(img.resolution()[0], img.resolution()[1], bytemuck::cast_slice(img.pixels())).is_some_and(|p| crate::util::write_atomic(&to, &p).is_ok());
        if ok { self.toasts.offer(ctx, "Picture of the screen saved", "Show folder") } else { self.toasts.warn(ctx, "The picture couldn’t be saved.") }
    }

    // ---------- over the picture ----------
    fn file_pill(&mut self, ctx: &egui::Context) {
        let Some(FileNews::Going { name, part, inward }) = self.remote.file.clone() else { return };
        egui::Area::new(Id::unique("a file")).order(egui::Order::Foreground).anchor(egui::Align2::RIGHT_BOTTOM, vec2(-16.0, -16.0)).show(ctx, |ui| {
            Frame::new().fill(CARD_HI).stroke(Stroke::new(1.0, LINE_3)).corner_radius(R_CARD).inner_margin(Margin::symmetric(16, 12)).show(ui, |ui| {
                ui.set_width(280.0);
                if row(ui, |ui| icon_button(ui, I::X, "Stop this file").clicked(), |ui| { ui.add(egui::Label::new(egui::RichText::new(format!("{} {name}", if inward { "Getting" } else { "Sending" })).font(body(13.5))).truncate()); text(ui, &format!("{:.0} %", part * 100.0), 12.5, TEXT_2); }) && let Some(l) = &self.link { l.order(Order::StopFile) }
                bar(ui, part);
            });
        });
    }
    fn troubles(&mut self, ctx: &egui::Context, all: Rect) {
        let locked = self.trouble.is_none() && self.remote.host["locked"] == true;
        let Some(t) = self.trouble.clone() else {
            if locked { egui::Area::new(Id::unique("locked")).order(egui::Order::Foreground).anchor(egui::Align2::CENTER_BOTTOM, vec2(0.0, -20.0)).interactable(false).show(ctx, |ui| { ui.set_width(460f32.min(all.width() - 40.0)); let s = self.say("**The PC is locked.** Its sign-in screen can’t be controlled from here. Unlock it there to carry on."); note(ui, I::Lock, AMBER, &s) }); }
            return;
        };
        let (mut home, mut again) = (false, false);
        egui::Area::new(Id::unique("trouble")).order(egui::Order::Foreground).anchor(egui::Align2::CENTER_CENTER, Vec2::ZERO).show(ctx, |ui| {
            Frame::new().fill(CARD).stroke(Stroke::new(1.0, LINE_3)).corner_radius(CornerRadius::same(18)).inner_margin(Margin::same(24)).shadow(egui::Shadow { offset: [0, 0], blur: 50, spread: 0, color: Color32::from_black_alpha(200) }).show(ui, |ui| {
                ui.set_width(380f32.min(all.width() - 90.0));
                let head = |ui: &mut egui::Ui, t: &str| { let l = ui.add(egui::Label::new(egui::RichText::new(t).font(mono_bold(17.0)).color(TEXT)).wrap()); ui.ctx().accesskit_node_builder(l.id, |n| n.set_live(egui::accesskit::Live::Polite)); };
                match &t {
                    Trouble::Lost { paused, since } => {
                        let n = self.now.title();
                        ui.horizontal(|ui| { spinner(ui); head(ui, &if self.remote.updating { format!("Ghost is updating on {n}") } else if *paused { format!("Sharing is paused on {n}") } else { "Reconnecting…".into() }) });
                        let s = match self.remote.host["away"].as_str() { _ if self.remote.updating => "It reconnects by itself in about a minute.".to_string(), _ if *paused => "The picture comes back by itself when sharing resumes.".into(), Some("sleep") => self.say("The PC went to sleep. Ghost carries on once it wakes up."), Some("shutdown") => self.say("The PC is shutting down or restarting."), _ => format!("The connection to {n} dropped {} s ago. Ghost keeps trying.", since.elapsed().as_secs()) };
                        text(ui, &s, 14.0, TEXT_2);
                    }
                    Trouble::Over { title, text: s, .. } => { head(ui, title); if !s.is_empty() { text(ui, s, 14.0, TEXT_2); } }
                }
                ui.add_space(10.0);
                ui.horizontal(|ui| {
                    again = match &t { Trouble::Lost { .. } => button("Try now", Kind::Secondary).show(ui).clicked(), Trouble::Over { again: Some(a), .. } => button(a, Kind::Primary).show(ui).clicked(), _ => false };
                    home = button("Close", Kind::Quiet).show(ui).clicked();
                });
            });
        });
        if again { if let Some(l) = &self.link { l.order(Order::Retry) } self.trouble = Some(Trouble::Lost { paused: false, since: Instant::now() }) }
        if home { self.go_home(ctx) }
    }
}

/// How the connection is doing, in a sentence, and whether smaller pictures would help.
fn verdict(delay: Option<u32>, loss: f32, stats: &Value, noun: &str, quality: &str) -> (Color32, String, bool) {
    let (d, slow) = (delay.unwrap_or(0), stats["limit"] == "bandwidth");
    if d >= 150 || slow || loss > 5.0 {
        let why = if loss > 5.0 { "Parts of the picture get lost on the way. Moving closer to the Wi-Fi helps." } else if slow { "The connection is slow, so there are fewer pictures a second. Text stays sharp." } else { "It takes a while to answer: the connection between you is long or busy." };
        return (if d >= 150 || loss > 5.0 { RED } else { AMBER }, why.into(), quality != "saver");
    }
    if stats["pc"]["cpu"].as_f64().is_some_and(|c| c >= 92.0) { return (AMBER, format!("The {noun} itself is very busy, so the picture may stutter."), false) }
    if d >= 60 { return (AMBER, "Good enough to work, with a small delay.".into(), false) }
    (GREEN, "Quick and steady.".into(), false)
}

/// The name of the computer with how quick the connection is.
fn pill(ui: &mut egui::Ui, name: &str, note: &str, color: Color32, max: f32) -> egui::Response {
    let mut j = egui::text::LayoutJob::simple_singleline(name.into(), strong(13.5), TEXT);
    j.wrap = egui::text::TextWrapping::truncate_at_width(max);
    let g = ui.painter().layout_job(j);
    let n = ui.painter().layout_no_wrap(note.into(), mono(11.5), if color == GREEN { TEXT_2 } else { color });
    let w = 26.0 + g.size().x + if note.is_empty() { 0.0 } else { 10.0 + n.size().x } + 28.0;
    let (r, resp) = ui.allocate_exact_size(vec2(w, 34.0), Sense::click());
    resp.widget_info(|| WidgetInfo::labeled(Role::Button, true, format!("{name}, {}", if note.is_empty() { "connection" } else { note })));
    let t = ui.ctx().animate_bool(resp.id.with("h"), resp.hovered() || resp.has_focus());
    ui.painter().rect_filled(r, R_CONTROL, fade(HOVER, t));
    dot(ui, pos2(r.left() + 13.0, r.center().y), color);
    ui.painter().galley(pos2(r.left() + 26.0, r.center().y - g.size().y / 2.0), g.clone(), TEXT);
    if !note.is_empty() { ui.painter().galley(pos2(r.left() + 36.0 + g.size().x, r.center().y - n.size().y / 2.0), n, TEXT_2); }
    icons::draw(ui.painter(), I::Down, Rect::from_center_size(pos2(r.right() - 14.0, r.center().y), Vec2::splat(14.0)), mix(TEXT_3, GREEN_HI, t));
    focus_ring(ui, &resp, R_CONTROL);
    resp.on_hover_cursor(egui::CursorIcon::PointingHand)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn looking_closer_has_steps_and_an_end() {
        assert_eq!((times(0), times(1), times(CLOSEST)), (1.0, 1.25, 4.0));
        let mut rest = 0.0;
        assert_eq!((0..25).map(|_| whole_steps(&mut rest, 10.0) as i32).sum::<i32>(), 2, "a swipe in small bits");
        assert_eq!(whole_steps(&mut rest, -150.0), -1);
        assert_eq!((0u8.saturating_add_signed(-1), CLOSEST.saturating_add_signed(1).min(CLOSEST)), (0, CLOSEST));
    }
    #[test]
    fn the_connection_is_put_into_words() {
        let v = |d, l, s: Value, q| verdict(Some(d), l, &s, "PC", q);
        assert_eq!(v(8, 0.0, json!({}), "auto").1, "Quick and steady.");
        assert!(v(80, 0.0, json!({}), "auto").1.contains("small delay"));
        let slow = v(20, 0.0, json!({"limit": "bandwidth"}), "auto");
        assert!(slow.1.contains("slow") && slow.2, "Data saver is offered");
        assert!(!v(20, 0.0, json!({"limit": "bandwidth"}), "saver").2, "but not when it is on already");
        assert!(v(300, 0.0, json!({}), "auto").1.contains("a while"));
        assert!(v(20, 9.0, json!({}), "auto").1.contains("get lost"));
        assert!(v(20, 0.0, json!({"pc": {"cpu": 97}}), "auto").1.contains("very busy"));
    }
}
