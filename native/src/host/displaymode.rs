//! Which screen size suits a connected device, and which ones to offer.
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct Mode { pub width: u32, pub height: u32 }

fn usable(modes: &[Mode]) -> impl Iterator<Item = Mode> + '_ {
    modes.iter().copied().filter(|m| m.width >= 1024 && m.height >= 600 && m.width >= m.height)
}
/// Closest shape (width ÷ height) first, then closest to the device's own pixel count, never tiny.
pub fn best_fit(modes: &[Mode], device: Mode) -> Option<Mode> {
    let (w, h) = (device.width.max(device.height) as f64, device.width.min(device.height) as f64);
    if h <= 0.0 { return None }
    let score = |m: &Mode| {
        let (mw, mh) = (m.width as f64, m.height as f64);
        ((mw / mh) / (w / h)).ln().abs() * 8.0 + (mw * mh / (w * h).max(1280.0 * 720.0)).ln().abs()
    };
    usable(modes).min_by(|a, b| score(a).total_cmp(&score(b)))
}
/// A short, tidy list for a menu: biggest first, at most 8.
pub fn menu_modes(modes: &[Mode]) -> Vec<Mode> {
    let mut list: Vec<Mode> = usable(modes).collect();
    list.sort_by_key(|m| std::cmp::Reverse((m.width * m.height, m.width)));
    list.dedup();
    if list.len() <= 8 { return list }
    let mut out: Vec<Mode> = (0..8).map(|i| list[(i as f64 * (list.len() - 1) as f64 / 7.0).round() as usize]).collect();
    out.dedup();
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    const M: fn(u32, u32) -> Mode = |width, height| Mode { width, height };
    #[test]
    fn the_best_size_has_the_same_shape() {
        let modes = [M(3440, 1440), M(2560, 1440), M(1920, 1080), M(1680, 1050), M(1280, 800), M(800, 600), M(1024, 768)];
        assert_eq!(best_fit(&modes, M(2560, 1664)), Some(M(1680, 1050)));      // a MacBook Air
        assert_eq!(best_fit(&modes, M(1290, 2796)), Some(M(3440, 1440)));      // a phone held sideways is very wide
        assert_eq!(best_fit(&modes, M(0, 0)), None);
        assert_eq!(best_fit(&[M(800, 600)], M(100, 100)), None);
    }
    #[test]
    fn the_menu_is_short() {
        let modes: Vec<Mode> = (0..30).map(|i| M(1024 + i * 64, 600 + i * 36)).collect();
        let m = menu_modes(&modes);
        assert_eq!((m.len(), m[0], m[7]), (8, modes[29], modes[0]));
    }
}
