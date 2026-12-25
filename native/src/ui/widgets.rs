//! Buttons, switches, fields and cards: Ghost's own, all usable with only a keyboard and all named
//! for screen readers.
use super::icons::{self, I};
use super::theme::*;
use eframe::egui::{self, Align, Align2, Color32, CornerRadius, Frame, Id, Layout, Margin, Pos2, Rect, Response, Sense, Shadow, Stroke, StrokeKind, TextEdit, Ui, UiBuilder, Vec2, WidgetInfo, Role, pos2, vec2};

fn named(r: &Response, kind: Role, enabled: bool, label: &str) { r.widget_info(|| WidgetInfo::labeled(kind, enabled, label)) }
/// The ring around what the keyboard is on.
pub fn focus_ring(ui: &Ui, r: &Response, corner: CornerRadius) {
    if r.has_focus() { ui.painter().rect_stroke(r.rect.expand(3.0), corner + CornerRadius::same(3), Stroke::new(2.0, GREEN_HI), StrokeKind::Middle); }
}
pub fn glow(ui: &Ui, r: Rect, corner: CornerRadius, color: Color32, blur: u8) { ui.painter().add(Shadow { offset: [0, 0], blur, spread: 0, color }.as_shape(r, corner)); }

#[derive(Clone, Copy, PartialEq)]
pub enum Kind { Primary, Secondary, Quiet, Danger }
pub struct Button<'a> { label: &'a str, icon: Option<I>, kind: Kind, big: bool, wide: bool, on: bool }
pub fn button(label: &str, kind: Kind) -> Button<'_> { Button { label, icon: None, kind, big: false, wide: false, on: true } }
impl Button<'_> {
    pub fn icon(mut self, i: I) -> Self { self.icon = Some(i); self }
    pub fn big(mut self) -> Self { self.big = true; self }
    pub fn wide(mut self) -> Self { self.wide = true; self }
    pub fn enabled(mut self, on: bool) -> Self { self.on = on; self }
    pub fn show(self, ui: &mut Ui) -> Response {
        let (size, h, pad) = if self.big { (13.5, 44.0, 20.0) } else { (12.0, 34.0, 13.0) };
        let g = ui.painter().layout_job(caps(self.label, mono_bold(size), Color32::PLACEHOLDER));
        let ic = if self.icon.is_some() { size + 13.0 } else { 0.0 };
        let need = g.size().x + ic + pad * 2.0;
        let w = if self.wide { ui.available_width().max(need) } else { need };
        let (rect, r) = ui.allocate_exact_size(vec2(w, h), if self.on { Sense::click() } else { Sense::hover() });
        named(&r, Role::Button, self.on, self.label);
        let r = if self.on { r.on_hover_cursor(egui::CursorIcon::PointingHand) } else { r };
        if !ui.is_rect_visible(rect) { return r }
        let t = ui.ctx().animate_bool(r.id.with("h"), r.hovered() || r.has_focus());
        let down = r.is_pointer_button_down_on();
        let (mut fill, mut edge, mut ink) = match self.kind {
            Kind::Primary => (mix(GREEN, GREEN_HI, t), Color32::TRANSPARENT, ON_GREEN),
            Kind::Secondary => (mix(CARD_HI, HOVER, t), mix(EDGE, GREEN, t), mix(GREEN, GREEN_HI, t)),
            Kind::Quiet => (fade(HOVER, t), Color32::TRANSPARENT, mix(TEXT_2, TEXT, t)),
            Kind::Danger => (fade(Color32::from_rgb(70, 16, 24), 0.35 + 0.65 * t), mix(Color32::from_rgb(150, 58, 68), RED, t), mix(RED, Color32::from_rgb(255, 160, 170), t)),
        };
        if !self.on { fill = CARD_HI; edge = LINE; ink = TEXT_3 }
        let rect = if down { rect.shrink(1.0) } else { rect };
        if down { fill = mix(fill, BG, 0.25) }
        if self.kind == Kind::Primary && self.on { glow(ui, rect, R_CONTROL, fade(GREEN, 0.18 + 0.22 * t), 18) }
        ui.painter().rect(rect, R_CONTROL, fill, Stroke::new(1.0, edge), StrokeKind::Inside);
        let x = rect.center().x - (g.size().x + ic) / 2.0;
        if let Some(i) = self.icon { icons::draw(ui.painter(), i, Rect::from_center_size(pos2(x + size / 2.0 + 2.0, rect.center().y), Vec2::splat(size + 5.0)), ink) }
        ui.painter().galley_with_override_text_color(pos2(x + ic, rect.center().y - g.size().y / 2.0), g, ink);
        focus_ring(ui, &r, R_CONTROL);
        r
    }
}

pub fn icon_button(ui: &mut Ui, i: I, label: &str) -> Response { icon_button_on(ui, i, label, false) }
pub fn icon_button_on(ui: &mut Ui, i: I, label: &str, on: bool) -> Response {
    let (rect, r) = ui.allocate_exact_size(Vec2::splat(34.0), Sense::click());
    named(&r, Role::Button, true, label);
    let t = ui.ctx().animate_bool(r.id.with("h"), r.hovered() || r.has_focus());
    ui.painter().rect_filled(rect, R_CONTROL, if on { HOVER } else { fade(HOVER, t) });
    icons::draw(ui.painter(), i, Rect::from_center_size(rect.center(), Vec2::splat(18.0)), if on { GREEN } else { mix(TEXT_2, GREEN_HI, t) });
    focus_ring(ui, &r, R_CONTROL);
    r.on_hover_cursor(egui::CursorIcon::PointingHand).on_hover_text(label)
}

pub fn text(ui: &mut Ui, s: &str, size: f32, color: Color32) -> Response { ui.add(egui::Label::new(rich(s, size, color, TEXT)).wrap()) }
pub fn title(ui: &mut Ui, s: &str) -> Response { ui.add(egui::Label::new(egui::RichText::new(s).font(strong(14.5)).color(TEXT)).wrap()) }
pub fn section(ui: &mut Ui, s: &str) { ui.add(egui::Label::new(caps_wide(s, mono(11.5), TEXT_3, 0.16))); ui.add_space(2.0); }

pub fn card<R>(ui: &mut Ui, raised: bool, add: impl FnOnce(&mut Ui) -> R) -> R {
    Frame::new().fill(if raised { CARD_HI } else { CARD }).stroke(Stroke::new(1.0, if raised { LINE_2 } else { LINE })).corner_radius(R_CARD).inner_margin(Margin::symmetric(18, 16))
        .show(ui, |ui| { ui.set_width(ui.available_width()); add(ui) }).inner
}
pub fn line(ui: &mut Ui) {
    let (r, _) = ui.allocate_exact_size(vec2(ui.available_width(), 13.0), Sense::hover());
    ui.painter().hline(r.x_range().expand(18.0), r.center().y, Stroke::new(1.0, LINE));
}
/// Something on the right, and text in what is left of the row.
pub fn row<R>(ui: &mut Ui, right: impl FnOnce(&mut Ui) -> R, left: impl FnOnce(&mut Ui)) -> R {
    let all = ui.available_rect_before_wrap();
    let id = ui.next_auto_id().with("right");
    let had: Vec2 = ui.data(|d| d.get_temp(id)).unwrap_or(vec2(120.0, 34.0));
    let mut l = ui.new_child(UiBuilder::new().max_rect(Rect::from_min_max(all.min, pos2(all.right() - had.x - 14.0, all.bottom()))).layout(Layout::top_down(Align::Min)));
    l.spacing_mut().item_spacing.y = 3.0;
    left(&mut l);
    let h = l.min_rect().height().max(had.y);
    let mut r = ui.new_child(UiBuilder::new().max_rect(Rect::from_min_max(pos2(all.left(), all.top()), pos2(all.right(), all.top() + h))).layout(Layout::right_to_left(Align::Center)));
    let out = right(&mut r);
    let size = r.min_rect().size();
    if (size - had).length() > 0.5 { ui.data_mut(|d| d.insert_temp(id, vec2(size.x, size.y.min(60.0)))); ui.ctx().request_discard("a row found its size") }
    ui.allocate_rect(Rect::from_min_size(all.min, vec2(all.width(), h)), Sense::hover());
    out
}

pub fn switch(ui: &mut Ui, on: bool, label: &str) -> Response {
    let (rect, r) = ui.allocate_exact_size(vec2(44.0, 26.0), Sense::click());
    r.widget_info(|| WidgetInfo::selected(Role::Switch, true, on, label));
    let t = ui.ctx().animate_bool(r.id, on);
    let h = ui.ctx().animate_bool(r.id.with("h"), r.hovered());
    let c = CornerRadius::same(13);
    if on { glow(ui, rect, c, fade(GREEN, 0.10 + 0.16 * h), 12) }
    ui.painter().rect(rect, c, mix(WELL, mix(GREEN, GREEN_HI, h), t), Stroke::new(1.5, mix(mix(EDGE, TEXT_3, h), GREEN, t)), StrokeKind::Inside);
    ui.painter().circle_filled(pos2(egui::lerp(rect.left() + 13.0..=rect.right() - 13.0, t), rect.center().y), 8.0, mix(TEXT_2, ON_GREEN, t));
    focus_ring(ui, &r, c);
    r.on_hover_cursor(egui::CursorIcon::PointingHand)
}

pub struct Field<'a> { pub id: Id, pub label: &'a str, pub hint: &'a str, pub secret: Option<&'a mut bool>, pub mono: bool, pub max: usize, pub width: f32, pub bad: bool }
impl Field<'_> {
    pub fn show(self, ui: &mut Ui, value: &mut String) -> Response {
        let (rect, _) = ui.allocate_exact_size(vec2(self.width.min(ui.available_width()), 42.0), Sense::hover());
        let focused = ui.memory(|m| m.has_focus(self.id));
        let t = ui.ctx().animate_bool(self.id.with("f"), focused);
        if focused { glow(ui, rect, R_CONTROL, fade(GREEN, 0.16), 14) }
        ui.painter().rect(rect, R_CONTROL, WELL, Stroke::new(1.0 + t * 0.5, if self.bad { RED } else { mix(EDGE, GREEN, t) }), StrokeKind::Inside);
        let eye = if self.secret.is_some() { 38.0 } else { 0.0 };
        let inner = Rect::from_min_max(rect.min + vec2(13.0, 0.0), rect.max - vec2(13.0 + eye * 0.75, 0.0));
        let font = if self.mono { mono(14.5) } else { body(14.5) };
        let hidden = self.secret.as_deref().is_some_and(|s| !*s) && !value.is_empty();
        let mut c = ui.new_child(UiBuilder::new().max_rect(inner).layout(Layout::left_to_right(Align::Center)));
        let r = c.add(TextEdit::singleline(value).id(self.id).font(font).frame(Frame::NONE).margin(Margin::ZERO).desired_width(inner.width()).char_limit(self.max).password(hidden)
            .hint_text(egui::RichText::new(self.hint).color(TEXT_3).font(body(14.0))));
        let label = self.label;
        ui.ctx().accesskit_node_builder(self.id, |n| n.set_label(label));
        if let Some(show) = self.secret {
            let mut c = ui.new_child(UiBuilder::new().max_rect(Rect::from_min_max(pos2(rect.right() - 38.0, rect.top()), rect.max)).layout(Layout::left_to_right(Align::Center)));
            if icon_button(&mut c, if *show { I::EyeOff } else { I::Eye }, if *show { "Hide PIN" } else { "Show PIN" }).clicked() { *show = !*show }
        }
        r
    }
}

/// A small dot that glows; `t` breathes while Ghost is getting ready.
pub fn dot(ui: &Ui, at: Pos2, color: Color32) {
    glow(ui, Rect::from_center_size(at, Vec2::splat(6.0)), CornerRadius::same(4), fade(color, 0.7), 10);
    ui.painter().circle_filled(at, 4.0, color);
}
pub fn chip(ui: &mut Ui, s: &str, color: Color32) {
    let g = ui.painter().layout_no_wrap(s.into(), mono(11.5), color);
    let (r, resp) = ui.allocate_exact_size(g.size() + vec2(16.0, 9.0), Sense::hover());
    named(&resp, Role::Label, true, s);
    ui.painter().rect(r, CornerRadius::same(7), WELL, Stroke::new(1.0, LINE_2), StrokeKind::Inside);
    ui.painter().galley(r.center() - g.size() / 2.0, g, color);
}
pub fn badge(ui: &mut Ui, i: I, on: bool, size: f32) {
    let (r, _) = ui.allocate_exact_size(Vec2::splat(size), Sense::hover());
    if on { glow(ui, r, R_CONTROL, fade(GREEN, 0.28), 16) }
    ui.painter().rect_filled(r, R_CONTROL, if on { GREEN } else { Color32::from_rgb(4, 40, 16) });
    icons::draw(ui.painter(), i, Rect::from_center_size(r.center(), Vec2::splat(size * 0.52)), if on { ON_GREEN } else { GREEN });
}
pub fn spinner(ui: &mut Ui) { ui.add(egui::Spinner::new().size(18.0).color(GREEN)); }

pub fn note(ui: &mut Ui, i: I, color: Color32, s: &str) -> Response {
    let r = Frame::new().fill(mix(CARD, color, 0.07)).stroke(Stroke::new(1.0, fade(color, 0.5))).corner_radius(R_CARD).inner_margin(Margin::symmetric(16, 12)).show(ui, |ui| {
        ui.set_width(ui.available_width());
        ui.horizontal_top(|ui| {
            let (r, _) = ui.allocate_exact_size(Vec2::splat(20.0), Sense::hover());
            icons::draw(ui.painter(), i, r, color);
            text(ui, s, 13.5, TEXT)
        }).inner
    });
    r.inner
}

/// The delay (or anything else) over the last minute.
pub fn graph(ui: &mut Ui, h: f32, values: &[f32], top: f32, label: &str) {
    let (r, resp) = ui.allocate_exact_size(vec2(ui.available_width(), h), Sense::hover());
    named(&resp, Role::Label, true, label);
    ui.painter().rect(r, CornerRadius::same(8), WELL, Stroke::new(1.0, LINE), StrokeKind::Inside);
    let inner = r.shrink2(vec2(6.0, 8.0));
    for k in 1..3 { ui.painter().hline(inner.x_range(), egui::lerp(inner.y_range().min..=inner.y_range().max, k as f32 / 3.0), Stroke::new(1.0, fade(LINE, 0.6))); }
    if values.len() < 2 { return }
    let at = |i: usize| pos2(inner.right() - (values.len() - 1 - i) as f32 * inner.width() / 59.0, egui::remap_clamp(values[i], 0.0..=top.max(1.0), inner.bottom()..=inner.top()));
    let pts: Vec<Pos2> = (0..values.len()).map(at).collect();
    let mut m = egui::Mesh::default();
    for (i, q) in pts.iter().enumerate() {
        m.colored_vertex(*q, fade(GREEN, 0.26));
        m.colored_vertex(pos2(q.x, inner.bottom()), Color32::TRANSPARENT);
        if i > 0 { let k = i as u32 * 2; m.add_triangle(k - 2, k - 1, k); m.add_triangle(k - 1, k, k + 1); }
    }
    ui.painter().add(m);
    let last = *pts.last().unwrap();
    ui.painter().line(pts, Stroke::new(1.6, GREEN));
    ui.painter().circle_filled(last, 2.6, GREEN_HI);
}

/// What a button opens below itself.
pub fn menu(b: &Response, w: f32, add: impl FnOnce(&mut Ui)) {
    let f = Frame::new().fill(Color32::from_rgb(4, 17, 9)).stroke(Stroke::new(1.0, LINE_3)).corner_radius(R_CARD).inner_margin(Margin::same(8)).shadow(Shadow { offset: [0, 8], blur: 28, spread: 0, color: Color32::from_black_alpha(210) });
    egui::Popup::menu(b).gap(6.0).width(w).frame(f).show(|ui| {
        ui.set_width(w);
        ui.spacing_mut().item_spacing.y = 2.0;
        let high = (ui.ctx().content_rect().bottom() - b.rect.bottom() - 40.0).max(160.0);
        egui::ScrollArea::vertical().max_height(high).min_scrolled_height(high).show(ui, add);
    });
}
pub fn heading(ui: &mut Ui, s: &str) { ui.horizontal(|ui| { ui.add_space(10.0); ui.add(egui::Label::new(caps_wide(s, mono(10.5), TEXT_3, 0.14)).truncate()) }); ui.add_space(1.0); }
pub fn separator(ui: &mut Ui) { let (r, _) = ui.allocate_exact_size(vec2(ui.available_width(), 9.0), Sense::hover()); ui.painter().hline(r.x_range(), r.center().y, Stroke::new(1.0, LINE)); }
/// One line of a menu. With a second, smaller line when there is more to say; a tick when it is the chosen one.
pub fn item(ui: &mut Ui, i: Option<I>, label: &str, more: &str, on: bool) -> Response {
    let (r, resp) = ui.allocate_exact_size(vec2(ui.available_width(), if more.is_empty() { 34.0 } else { 48.0 }), Sense::click());
    let said = if more.is_empty() { label.to_string() } else { format!("{label}, {more}") };
    resp.widget_info(|| if i.is_none() { WidgetInfo::selected(Role::MenuItemCheckBox, true, on, &said) } else { WidgetInfo::labeled(Role::MenuItem, true, &said) });
    let hot = resp.hovered() || resp.has_focus();
    if hot { ui.painter().rect_filled(r, R_CONTROL, HOVER); }
    let at = Rect::from_center_size(pos2(r.left() + 19.0, r.center().y), Vec2::splat(17.0));
    match i { Some(i) => icons::draw(ui.painter(), i, at, if hot { GREEN_HI } else { TEXT_2 }), None if on => icons::draw(ui.painter(), I::Check, at, GREEN), None => {} }
    let cut = |s: &str, f, c| { let mut j = egui::text::LayoutJob::simple_singleline(s.into(), f, c); j.wrap = egui::text::TextWrapping::truncate_at_width(r.width() - 46.0); ui.painter().layout_job(j) };
    let g = cut(label, body(13.5), if on { GREEN_HI } else { TEXT });
    let y = if more.is_empty() { r.center().y - g.size().y / 2.0 } else { r.top() + 6.0 };
    ui.painter().galley(pos2(r.left() + 38.0, y), g, TEXT);
    if !more.is_empty() { ui.painter().galley(pos2(r.left() + 38.0, r.top() + 26.0), cut(more, body(12.0), TEXT_3), TEXT_3); }
    focus_ring(ui, &resp, R_CONTROL);
    resp.on_hover_cursor(egui::CursorIcon::PointingHand)
}
/// A line of a menu with the keys that do the same.
pub fn item_with(ui: &mut Ui, label: &str, keys: &str) -> Response {
    let (r, resp) = ui.allocate_exact_size(vec2(ui.available_width(), 34.0), Sense::click());
    named(&resp, Role::MenuItem, true, label);
    let hot = resp.hovered() || resp.has_focus();
    if hot { ui.painter().rect_filled(r, R_CONTROL, HOVER); }
    ui.painter().text(pos2(r.left() + 12.0, r.center().y), Align2::LEFT_CENTER, label, body(13.5), TEXT);
    let mut x = r.right() - 8.0;
    for k in keys.split(' ').rev() {
        let g = ui.painter().layout_no_wrap(k.into(), mono(11.0), if hot { GREEN_HI } else { TEXT_2 });
        let cap = Rect::from_min_max(pos2(x - g.size().x - 12.0, r.center().y - 10.0), pos2(x, r.center().y + 10.0));
        ui.painter().rect(cap, CornerRadius::same(5), WELL, Stroke::new(1.0, LINE_2), StrokeKind::Inside);
        ui.painter().galley(pos2(cap.left() + 6.0, r.center().y - g.size().y / 2.0), g, TEXT_2);
        x = cap.left() - 4.0;
    }
    focus_ring(ui, &resp, R_CONTROL);
    resp.on_hover_cursor(egui::CursorIcon::PointingHand)
}
/// A name on the left and a figure on the right.
pub fn fact(ui: &mut Ui, k: &str, v: &str) {
    ui.horizontal(|ui| {
        ui.add_space(10.0);
        text(ui, k, 12.5, TEXT_2);
        ui.with_layout(Layout::right_to_left(Align::Center), |ui| { ui.add_space(8.0); ui.add(egui::Label::new(egui::RichText::new(v).font(mono(12.5)).color(TEXT)).truncate()) });
    });
}
/// How far along something is, from 0 to 1.
pub fn bar(ui: &mut Ui, part: f32) {
    let (r, resp) = ui.allocate_exact_size(vec2(ui.available_width(), 5.0), Sense::hover());
    resp.widget_info(|| { let mut i = WidgetInfo::labeled(Role::ProgressIndicator, true, "Progress"); i.value = Some(part as f64 * 100.0); i });
    ui.painter().rect_filled(r, CornerRadius::same(3), LINE);
    ui.painter().rect_filled(Rect::from_min_size(r.min, vec2(r.width() * part.clamp(0.0, 1.0), r.height())), CornerRadius::same(3), GREEN);
}

#[derive(Default)]
pub struct Toasts(Vec<(String, bool, f64, Option<&'static str>)>);
impl Toasts {
    pub fn say(&mut self, ctx: &egui::Context, s: impl Into<String>) { self.push(ctx, s.into(), true, None) }
    /// With a button; `show` says when it was pressed.
    pub fn offer(&mut self, ctx: &egui::Context, s: impl Into<String>, button: &'static str) { self.push(ctx, s.into(), true, Some(button)) }
    pub fn warn(&mut self, ctx: &egui::Context, s: impl Into<String>) { self.push(ctx, s.into(), false, None) }
    fn push(&mut self, ctx: &egui::Context, s: String, ok: bool, offer: Option<&'static str>) { let end = ctx.input(|i| i.time) + if offer.is_some() { 9.0 } else if ok { 2.8 } else { 6.0 }; self.0.push((s, ok, end, offer)); if self.0.len() > 3 { self.0.remove(0); } }
    pub fn show(&mut self, ctx: &egui::Context) -> bool {
        let mut pressed = false;
        let now = ctx.input(|i| i.time);
        self.0.retain(|t| t.2 > now);
        if self.0.is_empty() { return false }
        ctx.request_repaint_after(std::time::Duration::from_millis(100));
        let live = self.0.iter().any(|t| t.3.is_some());
        egui::Area::new(Id::unique("toasts")).anchor(Align2::CENTER_BOTTOM, vec2(0.0, -20.0)).order(egui::Order::Foreground).interactable(live).show(ctx, |ui| {
            for (s, ok, end, offer) in &mut self.0 {
                let c = if *ok { GREEN } else { RED };
                ui.set_opacity(((*end - now) / 0.25).min(1.0) as f32);
                Frame::new().fill(Color32::from_rgb(6, 28, 14)).stroke(Stroke::new(1.0, fade(c, 0.7))).corner_radius(R_CONTROL).inner_margin(Margin::symmetric(14, 10)).shadow(Shadow { offset: [0, 4], blur: 18, spread: 0, color: Color32::from_black_alpha(200) }).show(ui, |ui| {
                    if offer.is_some() { ui.spacing_mut().interact_size.y = 34.0 }     // text and button on one line
                    ui.horizontal(|ui| {
                        let (r, _) = ui.allocate_exact_size(Vec2::splat(18.0), Sense::hover());
                        icons::draw(ui.painter(), if *ok { I::Check } else { I::Alert }, r, c);
                        let l = ui.add(egui::Label::new(egui::RichText::new(s.as_str()).font(body(13.5))));
                        ui.ctx().accesskit_node_builder(l.id, |n| n.set_live(egui::accesskit::Live::Polite));
                        if let Some(b) = *offer && button(b, Kind::Quiet).show(ui).clicked() { pressed = true; *end = now }
                    });
                });
            }
        });
        pressed
    }
}

/// A code for a phone's camera, with the white edge cameras need.
pub fn qr(ui: &mut Ui, data: &str, size: f32) -> Response {
    let (r, resp) = ui.allocate_exact_size(Vec2::splat(size), Sense::hover());
    named(&resp, Role::Image, true, &format!("QR code for {data}"));
    ui.painter().rect_filled(r, CornerRadius::same(8), Color32::from_rgb(235, 255, 240));
    let Ok(q) = qrcodegen::QrCode::encode_text(data, qrcodegen::QrCodeEcc::Medium) else { return resp };
    let n = q.size();
    // Whole pixels, or the squares blur into each other.
    let px = ui.ctx().pixels_per_point();
    let cell = ((size * px) / (n + 6) as f32).floor().max(1.0) / px;
    let from = r.center() - Vec2::splat(cell * n as f32 / 2.0);
    let from = pos2((from.x * px).round() / px, (from.y * px).round() / px);
    let mut m = egui::Mesh::default();
    for y in 0..n { for x in 0..n { if q.get_module(x, y) { m.add_colored_rect(Rect::from_min_size(from + vec2(x as f32, y as f32) * cell, Vec2::splat(cell)), Color32::from_rgb(0, 22, 8)) } } }
    ui.painter().add(m);
    resp
}
