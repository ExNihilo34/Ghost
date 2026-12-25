//! Ghost's icons, drawn as lines so they stay sharp at every size and on every screen.
use eframe::egui::{self, Color32, Pos2, Rect, Shape, Stroke, epaint::PathStroke, pos2, vec2};

/// Shapes on a 24 by 24 grid: `M L H V C Z` and their small (relative) forms, `R x y w h r` for a
/// rounded box, `O x y r` for a circle. A shape ending in `F` is filled.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum I { Eye, EyeOff, Arrow, Back, Power, Pause, Play, Copy, Qr, Check, X, Alert, Info, Lock, Globe, Home, Phone, Laptop, Tablet, Monitor, Folder, Doc, External, Gear, Link, Keys, Update, Clock, Plus, Trash, Pen, Full, Sound, Mute, Clip, Send, Screens, More, Down }
impl I {
    fn lines(self) -> &'static str {
        match self {
            I::Eye => "M2.5 12C4.5 8 8 5.5 12 5.5C16 5.5 19.5 8 21.5 12C19.5 16 16 18.5 12 18.5C8 18.5 4.5 16 2.5 12Z O12 12 2.8",
            I::EyeOff => "M10.6 5.6C15.5 5 19.5 8 21.5 12C20.8 13.4 19.9 14.6 18.8 15.4 M6.4 6.5C4.7 7.7 3.4 9.6 2.5 12C4.5 16 8 18.5 12 18.5C13.8 18.5 15.3 18 16.6 17.2 M3 3L21 21 M9.9 10C9 11.2 9.2 12.8 10.2 13.8C11.2 14.8 12.8 14.9 13.9 14",
            I::Arrow => "M5 12H19 M13 6L19 12L13 18",
            I::Back => "M19 12H5 M11 6L5 12L11 18",
            I::Power => "M12 3.5V11 M7 6.3C4.9 7.7 4 9.9 4.2 12.5C4.5 16.5 7.8 19.8 12 19.8C16.2 19.8 19.5 16.5 19.8 12.5C20 9.9 19.1 7.7 17 6.3",
            I::Pause => "R6.5 5 3.6 14 1.2F R13.9 5 3.6 14 1.2F",
            I::Play => "M8 5L19 12L8 19ZF",
            I::Copy => "R8.5 8.5 11.5 11.5 2 M15.5 8.5V6C15.5 4.9 14.6 4 13.5 4H6C4.9 4 4 4.9 4 6V13.5C4 14.6 4.9 15.5 6 15.5H8.5",
            I::Qr => "R4 4 6 6 1 R14 4 6 6 1 R4 14 6 6 1 M14 14H16V16H14Z M18 14H20 M14 18V20 M17.5 17.5H20V20H17.5Z",
            I::Check => "M5 12.5L9.2 16.7L19 7",
            I::X => "M6 6L18 18 M18 6L6 18",
            I::Alert => "M12 3.8L2.8 19.5H21.2Z M12 10V14 M12 16.8V17",
            I::Info => "O12 12 8.5 M12 11V16 M12 8V8.1",
            I::Lock => "R5 10.5 14 10 2.2 M8 10.5V8C8 5.8 9.8 4 12 4C14.2 4 16 5.8 16 8V10.5",
            I::Globe => "O12 12 8.5 M3.5 12H20.5 M12 3.5C14.4 6.1 15.5 8.9 15.5 12C15.5 15.1 14.4 17.9 12 20.5C9.6 17.9 8.5 15.1 8.5 12C8.5 8.9 9.6 6.1 12 3.5Z",
            I::Home => "M4 11L12 4.5L20 11V19C20 19.8 19.3 20.5 18.5 20.5H15V14.5H9V20.5H5.5C4.7 20.5 4 19.8 4 19Z",
            I::Phone => "R6.5 2.5 11 19 2.5 M10.5 18.5H13.5",
            I::Laptop => "R4.5 5 15 10.5 1.5 M2.5 19H21.5",
            I::Tablet => "R4 3 16 18 2.5 M11 18H13",
            I::Monitor => "R3 4 18 12.5 2 M9 20.5H15 M12 16.5V20.5",
            I::Folder => "M3.5 7.5C3.5 6.4 4.4 5.5 5.5 5.5H9.5L11.5 8H18.5C19.6 8 20.5 8.9 20.5 10V17.5C20.5 18.6 19.6 19.5 18.5 19.5H5.5C4.4 19.5 3.5 18.6 3.5 17.5Z",
            I::Doc => "M14 3.5H7.5C6.4 3.5 5.5 4.4 5.5 5.5V18.5C5.5 19.6 6.4 20.5 7.5 20.5H16.5C17.6 20.5 18.5 19.6 18.5 18.5V8Z M14 3.5V8H18.5 M9 13H15 M9 16.5H13",
            I::External => "M14 4.5H19.5V10 M19.5 4.5L11 13 M18 14V18C18 19.1 17.1 20 16 20H6C4.9 20 4 19.1 4 18V8C4 6.9 4.9 6 6 6H10",
            I::Gear => "M4 7H13 M17 7H20 M4 17H7 M11 17H20 O15 7 2 O9 17 2",
            I::Link => "M10 14L14 10 M11 7L13 5C14.7 3.3 17.3 3.3 19 5C20.7 6.7 20.7 9.3 19 11L17 13 M13 17L11 19C9.3 20.7 6.7 20.7 5 19C3.3 17.3 3.3 14.7 5 13L7 11",
            I::Keys => "R2.5 6 19 12 2 M6 10V10.1 M10 10V10.1 M14 10V10.1 M18 10V10.1 M8 14H16",
            I::Update => "M12 4V15 M7 10.5L12 15.5L17 10.5 M5 20H19",
            I::Clock => "O12 12 8.5 M12 7V12L15.5 14",
            I::Plus => "M12 5V19 M5 12H19",
            I::Trash => "M4 7H20 M9 7V4.5H15V7 M6 7L7 20H17L18 7 M10 11V16 M14 11V16",
            I::Pen => "M4 20L5 15.5L16 4.5L19.5 8L8.5 19Z M14 6.5L17.5 10",
            I::Full => "M4 9V4H9 M15 4H20V9 M20 15V20H15 M9 20H4V15",
            I::Sound => "M4 9.5H7.5L12 5.5V18.5L7.5 14.5H4Z M15.5 9C17 10.6 17 13.4 15.5 15 M18 6.5C21 9.6 21 14.4 18 17.5",
            I::Mute => "M4 9.5H7.5L12 5.5V18.5L7.5 14.5H4Z M16 9.5L21 14.5 M21 9.5L16 14.5",
            I::Clip => "M9 5H7C5.9 5 5 5.9 5 7V18.5C5 19.6 5.9 20.5 7 20.5H17C18.1 20.5 19 19.6 19 18.5V7C19 5.9 18.1 5 17 5H15 R9 3.5 6 3.5 1 M9 12H15 M9 16H13",
            I::Send => "M12 16V4.5 M7 9.5L12 4.5L17 9.5 M5 15V18C5 19.1 5.9 20 7 20H17C18.1 20 19 19.1 19 18V15",
            I::More => "O12 5.5 0.9F O12 12 0.9F O12 18.5 0.9F",
            I::Down => "M6 9.5L12 15.5L18 9.5",
            I::Screens => "R3 7 13 9.5 1.8 M8 4H19C20.1 4 21 4.9 21 6V13.5 M6.5 20H12.5 M9.5 16.5V20",
        }
    }
}
fn numbers(s: &str) -> Vec<f32> { s.split_whitespace().filter_map(|n| n.parse().ok()).collect() }

fn build(what: &str) -> Vec<(Vec<Pos2>, bool, bool)> {
    let mut out: Vec<(Vec<Pos2>, bool, bool)> = vec![];
    let mut at = 0;
    let marks: Vec<usize> = what.char_indices().filter(|(_, c)| c.is_ascii_alphabetic()).map(|(i, _)| i).chain([what.len()]).collect();
    let mut pen = Pos2::ZERO;
    for w in marks.windows(2) {
        at = at.max(w[1]);
        let (cmd, n) = (what.as_bytes()[w[0]], numbers(&what[w[0] + 1..w[1]]));
        match cmd {
            b'M' => { pen = pos2(n[0], n[1]); out.push((vec![pen], false, false)) }
            b'R' => {
                let (x, y, w, h, r) = (n[0], n[1], n[2], n[3], n[4]);
                let mut p = vec![];
                for (cx, cy, from) in [(x + w - r, y + r, -90.0f32), (x + w - r, y + h - r, 0.0), (x + r, y + h - r, 90.0), (x + r, y + r, 180.0)] {
                    for k in 0..=5 { let a = (from + k as f32 * 18.0).to_radians(); p.push(pos2(cx + r * a.cos(), cy + r * a.sin())) }
                }
                out.push((p, true, false));
            }
            b'O' => out.push(((0..32).map(|k| { let a = k as f32 / 32.0 * std::f32::consts::TAU; pos2(n[0] + n[2] * a.cos(), n[1] + n[2] * a.sin()) }).collect(), true, false)),
            _ => {
                let Some(last) = out.last_mut() else { continue };
                match cmd {
                    b'L' => pen = pos2(n[0], n[1]),
                    b'H' => pen.x = n[0],
                    b'V' => pen.y = n[0],
                    b'C' => {
                        let (a, b, c, d) = (pen, pos2(n[0], n[1]), pos2(n[2], n[3]), pos2(n[4], n[5]));
                        for k in 1..8 { let t = k as f32 / 8.0; let u = 1.0 - t; last.0.push((a.to_vec2() * u * u * u + b.to_vec2() * 3.0 * u * u * t + c.to_vec2() * 3.0 * u * t * t + d.to_vec2() * t * t * t).to_pos2()) }
                        pen = d;
                    }
                    b'Z' => { last.1 = true; continue }
                    b'F' => { last.2 = true; continue }
                    _ => continue,
                }
                last.0.push(pen);
            }
        }
    }
    out
}
pub fn draw(p: &egui::Painter, i: I, to: Rect, color: Color32) {
    let k = to.width() / 24.0;
    let s = Stroke::new(1.8 * k, color);
    for (pts, closed, filled) in build(i.lines()) {
        let pts: Vec<Pos2> = pts.into_iter().map(|q| to.min + vec2(q.x, q.y) * k).collect();
        if filled { p.add(Shape::convex_polygon(pts, color, Stroke::NONE)); continue }
        if closed { p.add(Shape::closed_line(pts, PathStroke::from(s))); continue }
        // Round ends, as everywhere else in Ghost.
        for e in [pts[0], pts[pts.len() - 1]] { p.circle_filled(e, s.width * 0.5, color); }
        p.add(Shape::line(pts, PathStroke::from(s)));
    }
}
pub fn for_device(kind: &str) -> I { match kind { "phone" => I::Phone, "tablet" => I::Tablet, _ => I::Laptop } }
