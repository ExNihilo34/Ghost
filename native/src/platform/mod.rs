//! Everything that is done differently on Windows, Macs and Linux. The three files offer the same functions.
#[cfg(any(windows, target_os = "macos"))]
#[cfg_attr(target_os = "macos", allow(dead_code))]      // a Mac hears itself another way (mac.rs)
mod sound;
#[cfg(any(windows, target_os = "macos"))]
pub use sound::speaker;
#[cfg(target_os = "linux")]
#[path = "linux.rs"]
mod imp;
#[cfg(windows)]
#[path = "windows.rs"]
mod imp;
#[cfg(target_os = "macos")]
#[path = "mac.rs"]
mod imp;
#[cfg(target_os = "macos")]
pub mod mac_try;
pub use imp::*;

use crate::util::now_ms;
use serde_json::{Value, json};
use std::time::Duration;

/// One screen, in real pixels, where it sits on the whole desktop.
#[derive(Clone, Debug, PartialEq)]
pub struct Screen { pub id: String, pub label: String, pub primary: bool, pub x: i32, pub y: i32, pub width: u32, pub height: u32 }

/// The screen as it looks now: 4 bytes a pixel (blue, green, red, nothing), with the pointer in it.
pub struct View<'a> { pub data: &'a [u8], pub stride: usize, pub width: u32, pub height: u32 }
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Got { New, Same }
pub trait Capture {
    /// Waits at most this long for something to change.
    fn look(&mut self, wait: Duration) -> Result<Got, String>;
    fn view(&self) -> View<'_>;
    /// True when `look` itself waits for a change (so nobody else has to).
    fn waits(&self) -> bool { true }
}

#[cfg_attr(target_os = "macos", allow(dead_code))]      // macOS draws it itself
/// Draws a pointer (premultiplied blue, green, red, alpha) over a picture, cut off at the edges.
pub fn draw_pointer(to: &mut [u8], stride: usize, size: (u32, u32), at: (i32, i32), p: &[u32], pw: usize) {
    if pw == 0 { return }
    for (row, line) in p.chunks_exact(pw).enumerate() {
        let y = at.1 + row as i32;
        if y < 0 || y >= size.1 as i32 { continue }
        for (col, px) in line.iter().enumerate() {
            let x = at.0 + col as i32;
            let a = px >> 24;
            if *px == 0 || x < 0 || x >= size.0 as i32 { continue }
            let i = y as usize * stride + x as usize * 4;
            // Colour without alpha: turns around what is under it (Windows' text pointer).
            if a == 0 { for (k, d) in to[i..i + 3].iter_mut().enumerate() { *d ^= (px >> (8 * k)) as u8 } continue }
            for (k, d) in to[i..i + 3].iter_mut().enumerate() { *d = ((px >> (8 * k) & 255) + *d as u32 * (255 - a) / 255).min(255) as u8 }
        }
    }
}

/// How busy this computer is, for the device's status menu.
#[derive(Default)]
pub struct Health { last: Option<(u64, u64)>, disk: Option<(u64, u64)>, disk_at: u64 }
impl Health {
    pub fn read(&mut self) -> Value {
        let now = cpu_times();
        let cpu = match (self.last, now) {
            (Some((i0, t0)), Some((i1, t1))) if t1 > t0 => Some(((1.0 - i1.saturating_sub(i0) as f64 / (t1 - t0) as f64) * 100.0).clamp(0.0, 100.0).round() as u32),
            _ => None,
        };
        self.last = now;
        // The disk rarely changes: look once a minute.
        if now_ms() - self.disk_at > 60_000 { self.disk = disk_space(); self.disk_at = now_ms() }
        let (used, total) = memory();
        json!({"cpu": cpu, "memUsed": used, "memTotal": total, "diskFree": self.disk.map(|d| d.0), "diskTotal": self.disk.map(|d| d.1), "uptime": uptime()})
    }
}

/// A moment on this computer's own clock.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Local { pub year: i32, pub month: u32, pub day: u32, pub hour: u32, pub minute: u32 }

/// Starts Ghost once more, for another job, and lets it be.
pub fn start_self(args: &[&str]) -> std::io::Result<()> {
    let mut c = std::process::Command::new(self_path()?);
    c.args(args).stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null());
    if let Some(home) = std::env::home_dir().filter(|h| h.is_dir()) { c.current_dir(home); }
    let mut child = c.spawn()?;
    std::thread::spawn(move || { let _ = child.wait(); });
    Ok(())
}

/// The three looks of the icon by the clock, as width, height and red-green-blue-alpha.
pub fn tray_picture(look: crate::host::Look) -> (u32, u32, Vec<u8>) {
    use crate::host::Look;
    let png: &[u8] = match look {
        Look::Off => include_bytes!("../../../desktop/build/tray-off@2x.png"),
        Look::On => include_bytes!("../../../desktop/build/tray-on@2x.png"),
        Look::Live => include_bytes!("../../../desktop/build/tray-live@2x.png"),
    };
    let p = image::load_from_memory_with_format(png, image::ImageFormat::Png).expect("built in").into_rgba8();
    (p.width(), p.height(), p.into_raw())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_pointer_is_blended_and_cut_off_at_the_edges() {
        let mut pic = vec![100u8; 4 * 4 * 4];
        let p = [0xffff_ffff, 0x8000_0000, 0, 0xff00_00ff];
        draw_pointer(&mut pic, 16, (4, 4), (3, 3), &p, 2);
        assert_eq!(&pic[3 * 16 + 12..3 * 16 + 15], [255; 3]);
        draw_pointer(&mut pic, 16, (4, 4), (-1, 0), &p, 2);
        assert_eq!(&pic[0..3], [49; 3]);
        assert_eq!(&pic[16..19], [255, 0, 0], "blue comes first");
        draw_pointer(&mut pic, 16, (4, 4), (100, -100), &p, 2);
        draw_pointer(&mut pic, 16, (4, 4), (2, 2), &[0x00ff_ffff], 1);
        assert_eq!(&pic[2 * 16 + 8..2 * 16 + 11], [155; 3]);
    }
    #[test]
    fn health_has_numbers() {
        let mut h = Health::default();
        h.read();
        std::thread::sleep(Duration::from_millis(60));
        let v = h.read();
        assert!(v["memTotal"].as_u64().unwrap() > v["memUsed"].as_u64().unwrap());
        assert!(v["uptime"].as_u64().unwrap() > 0 && v["diskTotal"].as_u64().unwrap() > 0);
    }
}
