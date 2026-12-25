//! Keeps this computer's clipboard and the connected device's the same. One thread owns the
//! clipboard; what is on it when a device connects stays private.
use super::input::MAX_CLIPBOARD;
use crate::log;
use crate::platform;
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender, channel};
use std::time::{Duration, Instant};

const LOOK: Duration = Duration::from_millis(500);        // how often to look for something new
const LOOK_FAST: Duration = Duration::from_millis(60);    // ...and right after a copy shortcut
const FAST_FOR: Duration = Duration::from_millis(1500);

enum Ask { Write(String, Sender<()>), Picture(Vec<u8>, Sender<Result<(), String>>), Start, Stop, Hurry }
pub struct Clip { to: Sender<Ask> }

impl Clip {
    pub fn new(copied: impl Fn(String) + Send + 'static) -> Self {
        let (to, from) = channel();
        std::thread::Builder::new().name("clipboard".into()).spawn(move || run(&from, copied)).expect("a thread");
        Clip { to }
    }
    /// Waits until the text is there, so that a paste right after it finds it.
    pub fn write(&self, text: String) {
        let (tx, rx) = channel();
        let _ = self.to.send(Ask::Write(text, tx));
        let _ = rx.recv_timeout(Duration::from_millis(800));
    }
    pub fn write_picture(&self, data: &[u8]) -> Result<(), String> {
        let (tx, rx) = channel();
        let _ = self.to.send(Ask::Picture(data.into(), tx));
        rx.recv_timeout(Duration::from_secs(8)).unwrap_or_else(|_| Err("That computer’s clipboard is busy.".into()))
    }
    pub fn start(&self) { let _ = self.to.send(Ask::Start); }
    pub fn stop(&self) { let _ = self.to.send(Ask::Stop); }
    pub fn hurry(&self) { let _ = self.to.send(Ask::Hurry); }
}

fn run(from: &Receiver<Ask>, copied: impl Fn(String)) {
    let mut board: Option<arboard::Clipboard> = None;
    let mut known = String::new();         // the text both sides already have
    let mut stamp = None;
    let mut watching = false;
    let mut fast_until = Instant::now();
    loop {
        let ask = if watching {
            match from.recv_timeout(if Instant::now() < fast_until { LOOK_FAST } else { LOOK }) { Ok(a) => Some(a), Err(RecvTimeoutError::Timeout) => None, Err(_) => return }
        } else { match from.recv() { Ok(a) => Some(a), Err(_) => return } };
        if board.is_none() { board = arboard::Clipboard::new().map_err(|e| log!("Clipboard: {e}")).ok() }
        let Some(b) = board.as_mut() else { if let Some(Ask::Picture(_, tx)) = ask { let _ = tx.send(Err("That computer’s clipboard can’t be used.".into())); } continue };
        match ask {
            Some(Ask::Write(text, done)) => {
                if text.chars().count() <= MAX_CLIPBOARD {
                    known.clone_from(&text);
                    // Another program can hold the clipboard for a moment.
                    for _ in 0..5 { if b.set_text(text.as_str()).is_ok() { break } std::thread::sleep(Duration::from_millis(30)) }
                }
                let _ = done.send(());
            }
            Some(Ask::Picture(data, done)) => { let _ = done.send(picture(b, &data)); }
            Some(Ask::Start) => { known = b.get_text().unwrap_or_default(); stamp = platform::clipboard_stamp(); watching = true }
            Some(Ask::Stop) => watching = false,
            Some(Ask::Hurry) => fast_until = Instant::now() + FAST_FOR,
            None => {
                let now = platform::clipboard_stamp();
                if now.is_some() && now == stamp { continue }
                let Ok(text) = b.get_text() else { stamp = now; continue };
                stamp = now;
                if text.is_empty() || text == known || text.chars().count() > MAX_CLIPBOARD { continue }
                known.clone_from(&text);
                copied(text);
            }
        }
    }
}

fn picture(b: &mut arboard::Clipboard, data: &[u8]) -> Result<(), String> {
    let bad = |_| "That picture can’t be read.".to_string();
    let mut r = image::ImageReader::new(std::io::Cursor::new(data)).with_guessed_format().map_err(|e| e.to_string())?;
    // A tiny file can claim to be an enormous picture.
    let mut limits = image::Limits::default();
    limits.max_alloc = Some(512 * 1024 * 1024);
    r.limits(limits);
    let p = r.decode().map_err(bad)?.into_rgba8();
    let (width, height) = (p.width() as usize, p.height() as usize);
    b.set_image(arboard::ImageData { width, height, bytes: p.into_raw().into() }).map_err(|e| { log!("Clipboard: {e}"); "That picture couldn’t be put on the clipboard.".into() })
}
