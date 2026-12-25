//! The window's side of the talk with Ghost itself (see host/link.rs).
use crate::util::{Locked, data_dir};
use eframe::egui;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::net::TcpStream;
use std::sync::mpsc::{Receiver, Sender, channel};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

pub enum News { State(Value), Focus, Quit, Lost }
pub type Answer = Result<(), String>;
#[derive(Default)]
struct Shared { out: Option<TcpStream>, waiting: HashMap<u64, Sender<Answer>>, next: u64 }
#[derive(Clone)]
pub struct Client { s: Arc<Mutex<Shared>> }

fn dial() -> Option<(TcpStream, String)> {
    let note: Value = serde_json::from_slice(&std::fs::read(data_dir().join("window.json")).ok()?).ok()?;
    let at = ([127, 0, 0, 1], note["port"].as_u64()? as u16).into();
    let s = TcpStream::connect_timeout(&at, Duration::from_millis(700)).ok()?;
    let _ = s.set_nodelay(true);
    Some((s, note["token"].as_str()?.to_string()))
}
/// Asks a running Ghost for one thing ("open" or "quit"). False when there is none.
pub fn ask(what: &str) -> bool {
    let Some((mut s, token)) = dial() else { return false };
    crate::platform::let_others_focus();
    if s.write_all(format!("{}\n", json!({"token": token, what: true})).as_bytes()).is_err() { return false }
    // Ghost hangs up once it has heard it.
    let _ = s.set_read_timeout(Some(Duration::from_secs(3)));
    let _ = std::io::Read::read(&mut s, &mut [0u8; 1]);
    true
}

impl Client {
    pub fn start(ctx: egui::Context, spawn: bool) -> (Self, Receiver<News>) {
        let me = Self { s: Default::default() };
        let (tx, rx) = channel();
        let c = me.clone();
        std::thread::spawn(move || {
            let mut spawned = !spawn;
            let mut lost_at = Instant::now();
            loop {
                if let Some((stream, token)) = dial() { if c.talk(stream, &token, &tx, &ctx).is_err() { return } lost_at = Instant::now() }
                c.s.get().out = None;
                c.s.get().waiting.clear();
                if !spawned { spawned = true; let _ = crate::platform::start_self(&["--hidden"]); }
                if lost_at.elapsed() > Duration::from_secs(8) { if tx.send(News::Lost).is_err() { return } ctx.request_repaint(); lost_at = Instant::now() }
                std::thread::sleep(Duration::from_millis(150));
            }
        });
        (me, rx)
    }
    /// Err when the window itself is gone.
    fn talk(&self, mut s: TcpStream, token: &str, tx: &Sender<News>, ctx: &egui::Context) -> Result<(), ()> {
        if s.write_all(format!("{}\n", json!({"token": token})).as_bytes()).is_err() { return Ok(()) }
        let Ok(r) = s.try_clone() else { return Ok(()) };
        self.s.get().out = Some(s);
        for l in BufReader::new(r).lines() {
            let Ok(l) = l else { break };
            let Ok(v) = serde_json::from_str::<Value>(&l) else { continue };
            let news = if v["focus"] == true { News::Focus } else if v["quit"] == true { News::Quit } else if let Some(n) = v["re"].as_u64() {
                if let Some(w) = self.s.get().waiting.remove(&n) { let _ = w.send(if v["ok"] == true { Ok(()) } else { Err(v["error"].as_str().unwrap_or("").to_string()) }); }
                ctx.request_repaint();
                continue;
            } else { News::State(v["state"].clone()) };
            if tx.send(news).is_err() { return Err(()) }
            ctx.request_repaint();
        }
        Ok(())
    }
    pub fn tell(&self, mut wish: Value) -> Receiver<Answer> {
        let (tx, rx) = channel();
        let mut s = self.s.get();
        s.next += 1;
        let n = s.next;
        wish["n"] = json!(n);
        let sent = s.out.as_mut().is_some_and(|o| o.write_all(format!("{wish}\n").as_bytes()).is_ok());
        if sent { s.waiting.insert(n, tx); } else { let _ = tx.send(Err("Ghost isn’t running right now. Try again in a moment.".into())); }
        rx
    }
}
