//! Which key each name from a viewer means. Viewers send either a physical key ("KeyA", its
//! position on the keyboard) or a named one ("Enter"). Here every key is known by its physical
//! name; platform/ turns that into the system's own number.

pub const CODES: &[&str] = &[
    "Escape", "Backquote", "Minus", "Equal", "Backspace", "Tab", "BracketLeft", "BracketRight", "Backslash", "CapsLock", "Semicolon", "Quote", "Enter",
    "Comma", "Period", "Slash", "Space", "ShiftLeft", "ShiftRight", "ControlLeft", "ControlRight", "AltLeft", "AltRight", "MetaLeft", "MetaRight", "ContextMenu",
    "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Insert", "Delete", "Home", "End", "PageUp", "PageDown", "PrintScreen", "ScrollLock", "NumLock", "Pause",
    "NumpadDecimal", "NumpadAdd", "NumpadSubtract", "NumpadMultiply", "NumpadDivide", "NumpadEnter",
    "AudioVolumeMute", "AudioVolumeDown", "AudioVolumeUp", "MediaPlayPause", "MediaStop", "MediaTrackNext", "MediaTrackPrevious", "IntlBackslash",
    "F1", "F2", "F3", "F4", "F5", "F6", "F7", "F8", "F9", "F10", "F11", "F12", "F13", "F14", "F15", "F16", "F17", "F18", "F19", "F20", "F21", "F22", "F23", "F24",
    "Digit0", "Digit1", "Digit2", "Digit3", "Digit4", "Digit5", "Digit6", "Digit7", "Digit8", "Digit9",
    "Numpad0", "Numpad1", "Numpad2", "Numpad3", "Numpad4", "Numpad5", "Numpad6", "Numpad7", "Numpad8", "Numpad9",
    "KeyA", "KeyB", "KeyC", "KeyD", "KeyE", "KeyF", "KeyG", "KeyH", "KeyI", "KeyJ", "KeyK", "KeyL", "KeyM",
    "KeyN", "KeyO", "KeyP", "KeyQ", "KeyR", "KeyS", "KeyT", "KeyU", "KeyV", "KeyW", "KeyX", "KeyY", "KeyZ",
];
pub type Key = &'static str;

pub fn by_code(code: &str) -> Option<Key> {
    let code = match code { "OSLeft" => "MetaLeft", "OSRight" => "MetaRight", c => c };
    CODES.iter().copied().find(|c| *c == code)
}
/// Keys by name, for buttons on a phone's key bar (which have no physical position).
pub fn by_name(name: &str) -> Option<Key> {
    let code = match name {
        " " | "Spacebar" => "Space",
        "Shift" => "ShiftLeft",
        "Control" => "ControlLeft",
        "Alt" => "AltLeft",
        "AltGraph" => "AltRight",
        "Meta" | "OS" | "Win" => "MetaLeft",
        "Enter" | "Backspace" | "Tab" | "Escape" | "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight" | "Delete" | "Insert" | "Home" | "End" | "PageUp" | "PageDown"
        | "CapsLock" | "PrintScreen" | "ContextMenu" | "ScrollLock" | "NumLock" => name,
        _ if name.len() > 1 && name.starts_with('F') && name[1..].parse::<u8>().is_ok() => name,
        _ => return None,
    };
    by_code(code)
}
/// Characters with their own key on a US keyboard, for shortcuts like Ctrl+C sent from a phone.
pub fn by_char(ch: &str) -> Option<Key> {
    let mut it = ch.chars();
    let (c, None) = (it.next()?.to_ascii_lowercase(), it.next()) else { return None };
    match c {
        'a'..='z' => by_code(&format!("Key{}", c.to_ascii_uppercase())),
        '0'..='9' => by_code(&format!("Digit{c}")),
        _ => by_code(match c { '-' => "Minus", '=' => "Equal", '[' => "BracketLeft", ']' => "BracketRight", '\\' => "Backslash", ';' => "Semicolon", '\'' => "Quote", ',' => "Comma", '.' => "Period", '/' => "Slash", '`' => "Backquote", _ => return None }),
    }
}
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Role { Shift, Control, Alt, Meta }
pub fn role(key: Key) -> Option<Role> {
    Some(match key {
        "ShiftLeft" | "ShiftRight" => Role::Shift,
        "ControlLeft" | "ControlRight" => Role::Control,
        "AltLeft" | "AltRight" => Role::Alt,
        "MetaLeft" | "MetaRight" => Role::Meta,
        _ => return None,
    })
}
