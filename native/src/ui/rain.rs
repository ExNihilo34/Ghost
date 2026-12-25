//! The falling green "digital rain". Quiet on the computer: 18 pictures a second, and none at all
//! while a device is connected (moving things would be streamed), when the window isn't in use, or
//! when the system asks for less motion.
use super::theme::{GREEN, fade, mono};
use eframe::egui::{Align2, Color32, FontId, Painter, Rect, Ui, pos2};
use std::time::{Duration, Instant};

const GLYPHS: &str = "ｱｲｳｴｵｶｷｸｹｺｻｼｽｾｿﾀﾁﾂﾃﾄﾅﾆﾇﾈﾉﾊﾋﾌﾍﾎﾏﾐﾑﾒﾓﾔﾕﾖﾗﾘﾙﾚﾛﾜﾝ012345789Z:.\"=*+-<>|";
const STEP: Duration = Duration::from_millis(55);

struct Drop { y: f32, speed: f32, on: bool, chars: Vec<char> }
pub struct Rain { drops: Vec<Drop>, last: Instant, seed: u32, all: Vec<char>, known: bool, pub still: bool }
impl Rain {
    pub fn new(seed: u32, still: bool) -> Self { Self { drops: vec![], last: Instant::now(), seed: seed | 1, all: GLYPHS.chars().collect(), known: false, still } }
    fn rnd(&mut self) -> f32 { self.seed ^= self.seed << 13; self.seed ^= self.seed >> 17; self.seed ^= self.seed << 5; (self.seed >> 8) as f32 / (1 << 24) as f32 }
    fn glyph(&mut self) -> char { let i = (self.rnd() * self.all.len() as f32) as usize; self.all[i.min(self.all.len() - 1)] }
    fn drop(&mut self, rows: f32, anywhere: bool) -> Drop {
        let len = 8 + (self.rnd() * 20.0) as usize;
        Drop { y: if anywhere { self.rnd() * (rows + 8.0) } else { -self.rnd() * 24.0 }, speed: 0.22 + self.rnd() * 0.5, on: self.rnd() < 0.55, chars: (0..len).map(|_| self.glyph()).collect() }
    }
    /// `strength`: 1 is as bright as on the setup screen. The rain fades out towards the bottom.
    pub fn show(&mut self, ui: &Ui, p: &Painter, r: Rect, size: f32, strength: f32, moving: bool) {
        let (cols, rows) = ((r.width() / size).ceil() as usize, r.height() / size);
        // Not every computer has a font with Japanese signs: rain with what there is.
        if !std::mem::replace(&mut self.known, true) { let f = mono(size); self.all = ui.fonts_mut(|k| GLYPHS.chars().filter(|c| k.has_glyph(&f, *c)).collect()); }
        if self.all.is_empty() { return }
        while self.drops.len() < cols { let d = self.drop(rows, true); self.drops.push(d) }
        let step = moving && !self.still && ui.input(|i| i.focused);
        if step { ui.ctx().request_repaint_after(STEP) }
        let tick = step && self.last.elapsed() >= STEP - Duration::from_millis(6);
        if tick { self.last = Instant::now() }
        let font: FontId = mono(size);
        for i in 0..cols {
            if tick {
                if self.drops[i].on {
                    self.drops[i].y += self.drops[i].speed;
                    if self.rnd() < 0.06 { let (g, n) = (self.glyph(), self.drops[i].chars.len()); let k = (self.rnd() * n as f32) as usize; self.drops[i].chars[k.min(n - 1)] = g }
                    if self.drops[i].y - self.drops[i].chars.len() as f32 > rows { self.drops[i] = self.drop(rows, false) }
                } else if self.rnd() < 0.004 { self.drops[i] = self.drop(rows, false) }
            }
            let d = &self.drops[i];
            if !d.on { continue }
            let head = d.y.floor();
            for (j, c) in d.chars.iter().enumerate() {
                let row = head - j as f32;
                if row < 0.0 || row > rows { continue }
                let t = j as f32 / d.chars.len() as f32;
                let low = 1.0 - (row / rows).powi(2) * 0.85;
                let color = if j == 0 { fade(Color32::from_rgb(210, 255, 222), 0.9 * strength * low) } else { fade(GREEN, 0.72 * (1.0 - t) * (1.0 - t) * strength * low) };
                if color.a() < 4 { continue }
                p.text(pos2(r.left() + i as f32 * size, r.top() + row * size), Align2::LEFT_TOP, c, font.clone(), color);
            }
        }
    }
}
