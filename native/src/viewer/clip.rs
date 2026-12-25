//! One clipboard on both computers. Reading a clipboard can take a moment, so it has its own thread.
use super::link::Order;
use crate::log;
use serde_json::json;
use std::sync::mpsc::{RecvTimeoutError, Sender, channel};
use std::time::Duration;
use tokio::sync::mpsc::UnboundedSender;

const MAX: usize = 1_000_000;
pub enum Clip {
    /// Copied over there.
    Set(String),
    /// Paste over there: `held` when its Ctrl (or ⌘) is already down.
    Paste { command: &'static str, held: bool },
    /// Is this window in use? Only then does anything copied here go over.
    Watch(bool),
}
pub fn start(orders: UnboundedSender<Order>, sync: bool) -> Sender<Clip> {
    let (tx, rx) = channel();
    std::thread::spawn(move || {
        let mut board = match arboard::Clipboard::new() { Ok(b) => Some(b), Err(e) => { log!("No clipboard: {e}"); None } };
        // What was seen here last, and what the other computer has.
        let mut here = board.as_mut().and_then(|b| b.get_text().ok());
        let (mut there, mut watching): (Option<String>, bool) = (None, true);
        loop {
            match rx.recv_timeout(Duration::from_millis(700)) {
                Ok(Clip::Set(t)) => { if let Some(b) = &mut board { let _ = b.set_text(t.clone()); } here = Some(t.clone()); there = Some(t); continue }
                Ok(Clip::Paste { command, held }) => {
                    let text = if sync { board.as_mut().and_then(|b| b.get_text().ok()).filter(|t| !t.is_empty()) } else { None };
                    match text {
                        Some(t) if there.as_ref() != Some(&t) && t.len() <= MAX => {
                            let _ = orders.send(Order::Say(json!({"type": "paste", "text": t})));
                            here = Some(t.clone());
                            there = Some(t);
                            continue;
                        }
                        None if sync && let Some(png) = board.as_mut().and_then(|b| b.get_image().ok()).and_then(|i| super::png(i.width, i.height, &i.bytes)) => { let _ = orders.send(Order::Picture(png)); continue }
                        _ => {}
                    }
                    let _ = orders.send(Order::Say(if held { json!({"type": "tap", "code": "KeyV", "key": "v"}) } else { json!({"type": "combo", "keys": [command, "KeyV"]}) }));
                    continue;
                }
                Ok(Clip::Watch(on)) => { watching = on; if !on { continue } }
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => return,
            }
            if !sync || !watching { continue }
            let Some(t) = board.as_mut().and_then(|b| b.get_text().ok()) else { continue };
            if t.is_empty() || here.as_ref() == Some(&t) { continue }
            here = Some(t.clone());
            if there.as_ref() != Some(&t) && t.len() <= MAX { let _ = orders.send(Order::Say(json!({"type": "clipboard", "text": t}))); there = Some(t) }
        }
    });
    tx
}
