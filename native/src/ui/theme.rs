//! Ghost's look: green on black, one place for every colour, letter and measure.
use eframe::egui::{self, Color32, CornerRadius, FontData, FontDefinitions, FontFamily, FontId, Stroke, TextFormat, text::LayoutJob};
use std::sync::Arc;

const fn a(r: u8, g: u8, b: u8, a: u8) -> Color32 { Color32::from_rgba_unmultiplied_const(r, g, b, a) }
pub const BG: Color32 = Color32::BLACK;
pub const RAIL: Color32 = Color32::from_rgb(2, 9, 5);
pub const CARD: Color32 = Color32::from_rgb(5, 15, 9);
pub const CARD_HI: Color32 = Color32::from_rgb(7, 24, 13);
pub const WELL: Color32 = Color32::from_rgb(1, 6, 3);
pub const HOVER: Color32 = Color32::from_rgb(15, 38, 24);
pub const LINE: Color32 = a(0, 255, 65, 30);
pub const LINE_2: Color32 = a(0, 255, 65, 56);
pub const LINE_3: Color32 = a(0, 255, 65, 105);
/// The edge of a control: at least 3 to 1 against black.
pub const EDGE: Color32 = Color32::from_rgb(46, 112, 66);
pub const GREEN: Color32 = Color32::from_rgb(0, 255, 65);
pub const GREEN_HI: Color32 = Color32::from_rgb(116, 255, 155);
pub const GREEN_MID: Color32 = Color32::from_rgb(0, 204, 54);
pub const TEXT: Color32 = Color32::from_rgb(228, 255, 235);
pub const TEXT_2: Color32 = Color32::from_rgb(159, 211, 174);
pub const TEXT_3: Color32 = Color32::from_rgb(112, 158, 126);
pub const RED: Color32 = Color32::from_rgb(255, 98, 114);
pub const AMBER: Color32 = Color32::from_rgb(255, 201, 74);
pub const ON_GREEN: Color32 = Color32::from_rgb(0, 23, 10);

pub const R_CARD: CornerRadius = CornerRadius::same(14);
pub const R_CONTROL: CornerRadius = CornerRadius::same(9);

pub fn mix(a: Color32, b: Color32, t: f32) -> Color32 { a.lerp_to_gamma(b, t.clamp(0.0, 1.0)) }
pub fn fade(c: Color32, t: f32) -> Color32 { c.gamma_multiply(t) }

pub fn body(size: f32) -> FontId { FontId::new(size, FontFamily::Proportional) }
pub fn strong(size: f32) -> FontId { FontId::new(size, FontFamily::Name("strong".into())) }
pub fn mono(size: f32) -> FontId { FontId::new(size, FontFamily::Monospace) }
pub fn mono_bold(size: f32) -> FontId { FontId::new(size, FontFamily::Name("mono-bold".into())) }

/// Ghost's headings and buttons: capitals with air between them.
pub fn caps(text: &str, font: FontId, color: Color32) -> LayoutJob { caps_wide(text, font, color, 0.1) }
pub fn caps_wide(text: &str, font: FontId, color: Color32, air: f32) -> LayoutJob {
    let mut j = LayoutJob::default();
    j.append(&text.to_uppercase(), 0.0, TextFormat { extra_letter_spacing: font.size * air, font_id: font, color, ..Default::default() });
    j
}
/// Running text in which **these words** stand out.
pub fn rich(text: &str, size: f32, color: Color32, bold: Color32) -> LayoutJob {
    let mut j = LayoutJob::default();
    for (i, part) in text.split("**").enumerate() {
        let (font_id, color) = if i % 2 == 1 { (strong(size), bold) } else { (body(size), color) };
        j.append(part, 0.0, TextFormat { font_id, color, line_height: Some(size * 1.5), ..Default::default() });
    }
    j
}

pub fn install(ctx: &egui::Context) {
    let mut f = FontDefinitions::empty();
    for (name, bytes) in [
        ("inter", include_bytes!("../../assets/fonts/Inter-400.ttf").as_slice()), ("inter-600", include_bytes!("../../assets/fonts/Inter-600.ttf")),
        ("mono", include_bytes!("../../assets/fonts/GhostMono-500.ttf")), ("mono-700", include_bytes!("../../assets/fonts/GhostMono-700.ttf")),
        ("kana", include_bytes!("../../assets/fonts/rain-kana.ttf")),       // the falling signs
    ] { f.font_data.insert(name.into(), Arc::new(FontData::from_static(bytes))); }
    for (family, list) in [
        (FontFamily::Proportional, vec!["inter", "mono"]), (FontFamily::Name("strong".into()), vec!["inter-600", "mono-700"]),
        (FontFamily::Monospace, vec!["mono", "inter", "kana"]), (FontFamily::Name("mono-bold".into()), vec!["mono-700", "inter-600"]),
    ] { f.families.insert(family, list.into_iter().map(String::from).collect()); }
    ctx.set_fonts(f);
    ctx.set_theme(egui::Theme::Dark);
    ctx.global_style_mut(|s| {
        s.interaction.selectable_labels = false;
        s.interaction.tooltip_delay = 0.35;
        s.spacing.item_spacing = egui::vec2(8.0, 8.0);
        s.spacing.scroll = egui::style::ScrollStyle::floating();
        s.animation_time = 0.14;
        s.text_styles = [(egui::TextStyle::Body, body(14.0)), (egui::TextStyle::Button, mono_bold(12.5)), (egui::TextStyle::Heading, mono_bold(24.0)), (egui::TextStyle::Small, body(12.0)), (egui::TextStyle::Monospace, mono(13.0))].into();
        let v = &mut s.visuals;
        v.override_text_color = Some(TEXT);
        v.panel_fill = BG;
        v.window_fill = CARD;
        v.window_stroke = Stroke::new(1.0, LINE_3);
        v.window_corner_radius = R_CONTROL;
        v.menu_corner_radius = R_CONTROL;
        v.extreme_bg_color = WELL;
        v.selection.bg_fill = Color32::from_rgb(0, 92, 28);
        v.selection.stroke = Stroke::new(1.0, GREEN);
        v.text_cursor.stroke = Stroke::new(2.0, GREEN);
        v.hyperlink_color = GREEN_HI;
        for w in [&mut v.widgets.inactive, &mut v.widgets.hovered, &mut v.widgets.active] { w.bg_fill = EDGE; w.weak_bg_fill = CARD_HI; }
        v.widgets.hovered.bg_fill = GREEN_MID;
        v.widgets.active.bg_fill = GREEN;
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    fn light(c: Color32) -> f64 {
        let f = |v: u8| { let v = v as f64 / 255.0; if v <= 0.04045 { v / 12.92 } else { ((v + 0.055) / 1.055).powf(2.4) } };
        0.2126 * f(c.r()) + 0.7152 * f(c.g()) + 0.0722 * f(c.b())
    }
    fn contrast(a: Color32, b: Color32) -> f64 { let (a, b) = (light(a), light(b)); (a.max(b) + 0.05) / (a.min(b) + 0.05) }
    #[test]
    fn everything_written_can_be_read() {
        for on in [BG, RAIL, CARD, CARD_HI, WELL, HOVER] {
            for t in [TEXT, TEXT_2, TEXT_3, GREEN, GREEN_HI, RED, AMBER] { assert!(contrast(t, on) >= 4.5, "{t:?} on {on:?}: {:.2}", contrast(t, on)) }
        }
        for on in [BG, RAIL, CARD, WELL] { assert!(contrast(EDGE, on) >= 3.0, "{:.2}", contrast(EDGE, on)) }
        for on in [GREEN, GREEN_HI, GREEN_MID] { assert!(contrast(ON_GREEN, on) >= 4.5) }
    }
}
