//! Ghost: see and control your own computer from your other devices.
//!
//! One program, three jobs, each in its own process:
//!   ghost --hidden    Ghost itself, by the clock: serves your devices, streams the screen
//!   ghost             the window (starts Ghost itself first when it isn't running)
//!   ghost --viewer    control another computer
#![cfg_attr(windows, windows_subsystem = "windows")]

mod host;
mod platform;
mod ui;
mod util;
mod viewer;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let has = |f: &str| args.iter().any(|a| a == f);
    if has("--version") { println!("{}", util::VERSION); return }
    platform::prepare();
    if has("--hidden") { return host::run(true) }
    if has("--try-screens") { return try_screens(args.iter().find(|a| !a.starts_with("--"))) }
    #[cfg(target_os = "macos")]
    if has("--try-mac") { return platform::mac_try::run(args.iter().find(|a| !a.starts_with("--")).map_or("ghost-try", |a| a)) }
    if has("--quit") { ui::client::ask("quit"); return }
    if has("--viewer") {
        util::start_log("viewer");
        util::log_panics();
        return viewer::run();
    }
    // Already running? Then its window comes to the front.
    if !has("--window") && ui::client::ask("open") { return }
    util::start_log("window");
    util::log_panics();
    ui::run(!has("--window"));
}

/// Lists the screens and their sizes, changes one and puts it back. For tools/smoke-windows.ps1.
fn try_screens(to: Option<&String>) {
    use serde_json::json;
    let list = || -> Vec<serde_json::Value> { platform::screens().iter().map(|s| json!({"device": s.id, "label": s.label, "primary": s.primary, "width": s.width, "height": s.height, "modes": platform::modes(s).unwrap_or_default()})).collect() };
    let ok = |r: Result<(), String>| json!({"ok": r.is_ok(), "error": r.err()});
    let mut out = json!({"list": {"displays": list()}});
    if let Some(s) = platform::screens().into_iter().find(|s| s.primary) {
        let far = |m: &host::displaymode::Mode| (m.width as i64 * m.height as i64 - s.width as i64 * s.height as i64).abs();
        let other = platform::modes(&s).unwrap_or_default().into_iter().filter(|m| (m.width, m.height) != (s.width, s.height) && m.width >= 800 && m.height >= 600).min_by_key(far);
        if let Some(m) = other {
            let now = || platform::screens().into_iter().find(|x| x.id == s.id).map(|x| json!({"width": x.width, "height": x.height}));
            out["want"] = json!(m);
            out["set"] = ok(platform::set_mode(&s.id, m));
            out["during"] = json!(now());
            out["reset"] = ok(platform::reset_mode(&s.id));
            out["after"] = json!(now());
        }
    }
    match to { Some(f) => { let _ = std::fs::write(f, out.to_string()); } None => println!("{out}") }
}
