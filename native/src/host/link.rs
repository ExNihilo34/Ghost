//! How Ghost's window talks to Ghost itself. They are two programs, so that a problem with the
//! window can never stop this computer from being reachable.
//!
//! JSON lines over a connection only this computer can make, with a secret from a file only this
//! user can read (window.json).
use super::{Hub, updater};
use crate::log;
use crate::platform;
use crate::util::{Locked, data_dir, hex, random, received_dir, same_secret, write_atomic};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering::SeqCst};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::mpsc;

#[derive(Default)]
pub struct Link { windows: Mutex<HashMap<u64, mpsc::UnboundedSender<Value>>>, next: AtomicU64 }
impl Link {
    /// Brings the window to the front, or starts it.
    pub fn open_window(&self) {
        let mut asked = false;
        platform::let_others_focus();
        for w in self.windows.get().values() { asked |= w.send(json!({"focus": true})).is_ok() }
        if !asked && let Err(e) = platform::start_self(&["--window"]) { log!("The window didn't start: {e}") }
    }
    pub fn close(&self) {
        for w in self.windows.get().values() { let _ = w.send(json!({"quit": true})); }
        let _ = std::fs::remove_file(data_dir().join("window.json"));
    }
}

pub async fn start(hub: Arc<Hub>) -> std::io::Result<()> {
    let listener = TcpListener::bind(("127.0.0.1", 0)).await?;
    let token = hex(&random::<24>());
    let note = json!({"port": listener.local_addr()?.port(), "token": token, "pid": std::process::id()});
    write_atomic(&data_dir().join("window.json"), note.to_string().as_bytes())?;
    tokio::spawn(async move {
        loop {
            let Ok((s, _)) = listener.accept().await else { tokio::time::sleep(Duration::from_millis(50)).await; continue };
            tokio::spawn(serve(hub.clone(), s, token.clone()));
        }
    });
    Ok(())
}

async fn serve(hub: Arc<Hub>, s: TcpStream, token: String) {
    let _ = s.set_nodelay(true);
    let (rx, mut tx) = s.into_split();
    let mut lines = BufReader::new(rx.take(64 << 20)).lines();
    let Ok(Ok(Some(hello))) = tokio::time::timeout(Duration::from_secs(3), lines.next_line()).await else { return };
    let hello: Value = serde_json::from_str(&hello).unwrap_or_default();
    if !same_secret(hello["token"].as_str().unwrap_or("").as_bytes(), token.as_bytes()) { return }
    if hello["open"] == true { hub.link.open_window(); return }
    if hello["quit"] == true { hub.quit(); return }

    let n = hub.link.next.fetch_add(1, SeqCst);
    let (out, mut outbox) = mpsc::unbounded_channel::<Value>();
    hub.link.windows.get().insert(n, out.clone());
    let mut changed = hub.watch();
    changed.mark_changed();
    loop {
        tokio::select! {
            line = lines.next_line() => { let Ok(Some(l)) = line else { break }; if let Ok(v) = serde_json::from_str(&l) { act(&hub, v, &out) } }
            Some(v) = outbox.recv() => if tx.write_all(format!("{v}\n").as_bytes()).await.is_err() { break },
            Ok(()) = changed.changed() => {
                // Several things often change at once: tell them together.
                tokio::time::sleep(Duration::from_millis(30)).await;
                changed.mark_unchanged();
                if tx.write_all(format!("{}\n", json!({"state": hub.snapshot()})).as_bytes()).await.is_err() { break }
            }
        }
    }
    hub.link.windows.get().remove(&n);
    let hint = { let s = hub.store.get(); s.has_pin() && !s.is("closeHintShown") };
    if hint && hub.public_info()["sharing"] == true {
        hub.store.get().note("closeHintShown", json!(true));
        platform::notify("Ghost is still running", if cfg!(windows) { "This PC stays reachable. Find Ghost by the clock (you may need to click ^)." } else if cfg!(target_os = "macos") { "This Mac stays reachable. Find Ghost in the menu bar." } else { "This computer stays reachable. Open Ghost again to see its window." }, None);
    }
}

/// One wish from the window. Those that carry a number `n` get an answer.
fn act(hub: &Arc<Hub>, v: Value, out: &mpsc::UnboundedSender<Value>) {
    let answer = { let (out, n) = (out.clone(), v["n"].clone()); move |r: Result<(), String>| { if !n.is_null() { let _ = out.send(json!({"re": n, "ok": r.is_ok(), "error": r.err()})); } } };
    let hub = hub.clone();
    match v["do"].as_str().unwrap_or("") {
        "set-pin" => { std::thread::spawn(move || answer(hub.set_pin(v["pin"].as_str().unwrap_or("")))); return }
        "save" => return answer(if hub.save(&v["patch"]) { Ok(()) } else { Err("That couldn’t be saved. Check that the disk isn’t full.".into()) }),
        "share" => hub.set_sharing(v["on"] == true),
        "kick" => hub.kick(None, "host", "That computer ended the session."),
        "release" => hub.input.release_all(),
        "news-seen" => { hub.store.get().note("newsSince", json!("")); hub.changed() }
        "update" => updater::act(&hub, v["action"].as_str().unwrap_or("")),
        "tailscale" => { tokio::spawn(async move { hub.tailscale(v["action"].as_str().unwrap_or("")).await; answer(Ok(())) }); return }
        "open-url" => platform::open_url(v["url"].as_str().unwrap_or("")),
        "open-logs" => platform::open_folder(&data_dir().join("logs")),
        "open-received" => { let d = received_dir(); let _ = std::fs::create_dir_all(&d); platform::open_folder(&d) }
        "viewer" => return answer(platform::start_self(&["--viewer"]).map_err(|e| format!("It didn’t start ({e})."))),
        _ => return,
    }
    answer(Ok(()));
}
