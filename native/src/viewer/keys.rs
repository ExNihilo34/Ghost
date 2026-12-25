//! Which key is which between this computer and the one it controls.
use eframe::egui::Key;

/// The name a key travels under: its place on a keyboard, as browsers call it.
pub fn code(k: Key) -> Option<&'static str> {
    use Key::*;
    Some(match k {
        A => "KeyA", B => "KeyB", C => "KeyC", D => "KeyD", E => "KeyE", F => "KeyF", G => "KeyG", H => "KeyH", I => "KeyI", J => "KeyJ", K => "KeyK", L => "KeyL", M => "KeyM",
        N => "KeyN", O => "KeyO", P => "KeyP", Q => "KeyQ", R => "KeyR", S => "KeyS", T => "KeyT", U => "KeyU", V => "KeyV", W => "KeyW", X => "KeyX", Y => "KeyY", Z => "KeyZ",
        Num0 => "Digit0", Num1 => "Digit1", Num2 => "Digit2", Num3 => "Digit3", Num4 => "Digit4", Num5 => "Digit5", Num6 => "Digit6", Num7 => "Digit7", Num8 => "Digit8", Num9 => "Digit9",
        F1 => "F1", F2 => "F2", F3 => "F3", F4 => "F4", F5 => "F5", F6 => "F6", F7 => "F7", F8 => "F8", F9 => "F9", F10 => "F10", F11 => "F11", F12 => "F12",
        ArrowDown => "ArrowDown", ArrowLeft => "ArrowLeft", ArrowRight => "ArrowRight", ArrowUp => "ArrowUp",
        Escape => "Escape", Tab => "Tab", Backspace => "Backspace", Enter => "Enter", Space => "Space", Insert => "Insert", Delete => "Delete", Home => "Home", End => "End", PageUp => "PageUp", PageDown => "PageDown",
        Comma => "Comma", Backslash | Pipe => "Backslash", Slash | Questionmark => "Slash", OpenBracket | OpenCurlyBracket => "BracketLeft", CloseBracket | CloseCurlyBracket => "BracketRight",
        Backtick => "Backquote", Minus => "Minus", Period => "Period", Plus | Equals => "Equal", Semicolon | Colon => "Semicolon", Quote => "Quote", IntlBackslash => "IntlBackslash",
        ShiftLeft => "ShiftLeft", ShiftRight => "ShiftRight", ControlLeft => "ControlLeft", ControlRight => "ControlRight", AltLeft => "AltLeft", AltRight => "AltRight", SuperLeft => "MetaLeft", SuperRight => "MetaRight",
        CapsLock => "CapsLock", NumLock => "NumLock", ScrollLock => "ScrollLock", PrintScreen => "PrintScreen", Pause => "Pause", Menu => "ContextMenu",
        _ => return None,
    })
}

/// A PC keyboard on a Mac: Ctrl and the Windows key change places, so Ctrl+C copies there too.
pub fn for_mac(code: &'static str) -> &'static str {
    match code { "ControlLeft" => "MetaLeft", "ControlRight" => "MetaRight", "MetaLeft" => "ControlLeft", "MetaRight" => "ControlRight", c => c }
}
/// Moving and deleting by word, line or page has its own keys on a Mac.
pub fn mac_combo(code: &str, ctrl: bool) -> Option<Vec<&'static str>> {
    Some(match (code, ctrl) {
        ("ArrowLeft", true) => vec!["AltLeft", "ArrowLeft"],
        ("ArrowRight", true) => vec!["AltLeft", "ArrowRight"],
        ("Backspace", true) => vec!["AltLeft", "Backspace"],
        ("Delete", true) => vec!["AltLeft", "Delete"],
        ("Home", c) => vec!["MetaLeft", if c { "ArrowUp" } else { "ArrowLeft" }],
        ("End", c) => vec!["MetaLeft", if c { "ArrowDown" } else { "ArrowRight" }],
        ("KeyY", true) => vec!["MetaLeft", "ShiftLeft", "KeyZ"],
        _ => return None,
    })
}

pub struct Shortcut { pub label: &'static str, pub keys: &'static [&'static str], pub show: &'static str }
const fn s(label: &'static str, keys: &'static [&'static str], show: &'static str) -> Shortcut { Shortcut { label, keys, show } }
const WINDOWS: &[Shortcut] = &[
    s("Start menu", &["MetaLeft"], "Win"), s("Switch apps", &["AltLeft", "Tab"], "Alt Tab"), s("Task view", &["MetaLeft", "Tab"], "Win Tab"), s("Show desktop", &["MetaLeft", "KeyD"], "Win D"),
    s("File Explorer", &["MetaLeft", "KeyE"], "Win E"), s("Search", &["MetaLeft", "KeyS"], "Win S"), s("Snip a screenshot", &["MetaLeft", "ShiftLeft", "KeyS"], "Win Shift S"),
    s("Close window", &["AltLeft", "F4"], "Alt F4"), s("Task Manager", &["ControlLeft", "ShiftLeft", "Escape"], "Ctrl Shift Esc"),
];
const MAC: &[Shortcut] = &[
    s("Spotlight search", &["MetaLeft", "Space"], "Cmd Space"), s("Switch apps", &["MetaLeft", "Tab"], "Cmd Tab"), s("Mission Control", &["ControlLeft", "ArrowUp"], "Ctrl Up"),
    s("Windows of this app", &["ControlLeft", "ArrowDown"], "Ctrl Down"), s("New window", &["MetaLeft", "KeyN"], "Cmd N"), s("Screenshot tools", &["ShiftLeft", "MetaLeft", "Digit5"], "Shift Cmd 5"),
    s("Close window", &["MetaLeft", "KeyW"], "Cmd W"), s("Quit app", &["MetaLeft", "KeyQ"], "Cmd Q"), s("Force quit…", &["AltLeft", "MetaLeft", "Escape"], "Option Cmd Esc"),
];
const LINUX: &[Shortcut] = &[
    s("Overview", &["MetaLeft"], "Super"), s("Switch apps", &["AltLeft", "Tab"], "Alt Tab"), s("Show desktop", &["MetaLeft", "KeyD"], "Super D"), s("Close window", &["AltLeft", "F4"], "Alt F4"),
];
/// How to talk about the computer on the other side.
pub struct Kind { pub noun: &'static str, pub system: &'static str, pub tray: &'static str, pub command: &'static str, pub shortcuts: &'static [Shortcut], pub cannot: &'static str, pub firewall: &'static str }
pub fn kind(platform: &str) -> Kind {
    match platform {
        "darwin" => Kind { noun: "Mac", system: "macOS", tray: "in the menu bar", command: "MetaLeft", shortcuts: MAC, cannot: "The Mac’s sign-in screen and Touch ID can’t be controlled remotely.", firewall: "If the Mac’s firewall is on, allow Ghost in System Settings › Network › Firewall › Options." },
        "linux" => Kind { noun: "PC", system: "Linux", tray: "in the system tray", command: "ControlLeft", shortcuts: LINUX, cannot: "The sign-in screen can’t be controlled remotely.", firewall: "If the PC has a firewall, allow Ghost’s port (3000) through it." },
        _ => Kind { noun: "PC", system: "Windows", tray: "by the clock", command: "ControlLeft", shortcuts: WINDOWS, cannot: "Ctrl+Alt+Del and the Windows sign-in screen can’t be controlled remotely.", firewall: "On the PC, allow Ghost through Windows Firewall. Windows asks the first time Ghost runs." },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn every_key_sent_is_known_on_the_other_side() {
        let mut n = 0;
        for k in Key::ALL { if let Some(c) = code(*k) { n += 1; assert!(crate::host::keymap::by_code(c).is_some(), "{k:?} → {c}") } }
        assert!(n > 90, "{n}");
        for p in ["win32", "darwin", "linux"] { for s in kind(p).shortcuts { for k in s.keys { assert!(crate::host::keymap::by_code(k).is_some(), "{}: {k}", s.label) } } }
    }
}
