//! The live link to another computer: knock, sign in, receive its picture and sound, send it mouse,
//! keys, clipboard and files, and keep going through everything a network does.
//!
//! One thread per connection. The window gives `Order`s and hears `News`; pictures go straight to
//! `Shown`, where only the newest one waits.
use super::book::{self, State};
use crate::host::net::stream_ips;
use crate::host::session::Net;
use crate::host::transfers::{self, Done, Incoming};
use crate::log;
use crate::platform;
use crate::util::{Locked, hex, random};
use eframe::egui::{Color32, ColorImage};
use serde_json::{Value, json};
use std::collections::VecDeque;
use std::io::ErrorKind;
use std::net::{SocketAddr, TcpStream, ToSocketAddrs};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, mpsc as std_mpsc};
use std::time::{Duration, Instant};
use str0m::change::SdpOffer;
use str0m::channel::{ChannelId};
use str0m::media::{KeyframeRequestKind, MediaKind, Mid};
use str0m::net::{Protocol, Receive};
use str0m::{Candidate, Event, IceConnectionState, Input, Output, Rtc};
use tokio::sync::mpsc;

const RETRY: [u64; 10] = [400, 1200, 2500, 4000, 6000, 9000, 13_000, 18_000, 25_000, 30_000];
const RETRY_PAUSED: [u64; 3] = [1500, 3000, 4000];
const GIVE_UP: Duration = Duration::from_secs(120);
const GIVE_UP_PAUSED: Duration = Duration::from_secs(15 * 60);
const SILENCE: Duration = Duration::from_secs(10);        // it sends figures every 2 seconds
const DROPPED: Duration = Duration::from_secs(4);         // often just a blip (Wi-Fi roaming)
const FILE_BUFFER: usize = 512 * 1024;
const MAX_AHEAD: u64 = 24 * 1024 * 1024;                  // how much of a file may be unconfirmed

pub enum Order { Say(Value), Move(f32, f32), Signal(Value), Pin(String), Retry, Send(Vec<PathBuf>), Picture(Vec<u8>), StopFile, Sound(bool), Stop }

#[derive(Clone, Copy, PartialEq, Eq, Debug, PartialOrd)]
pub enum Step { Reach, SignIn, Picture }
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Why { Unreachable, NoSignal, Outdated, Paused, Locked, Refused, NoAnswer, NoPicture }

pub enum News {
    Step(Step),
    NeedPin(String),
    /// Signed in: what the computer says about itself.
    Welcome(Value),
    Live { again: bool },
    /// From the computer: names, screens, clipboard, figures.
    Said(Value),
    Lost { paused: bool },
    GaveUp,
    Failed { step: Step, why: Why, text: String },
    Kicked { reason: String, text: String },
    WakeSent,
    File(FileNews),
    /// No sign of life for a few seconds (or again a sign after that).
    Quiet(bool),
    Figures { delay: Option<u32>, kbps: Option<u32>, loss: f32, link: &'static str },
}
#[derive(Clone, PartialEq, Debug)]
pub enum FileNews { Going { name: String, part: f32, inward: bool }, Ended { text: String, good: bool } }

pub struct Start { pub addr: String, pub pin: String, pub device: String, pub quality: String, pub sound: bool }

/// The newest picture, waiting for the window to draw it.
#[derive(Default)]
pub struct Shown { pub image: Mutex<Option<ColorImage>>, pub frames: std::sync::atomic::AtomicU32 }

pub struct Link { orders: mpsc::UnboundedSender<Order>, pub news: std_mpsc::Receiver<News>, pub shown: Arc<Shown> }
impl Link {
    pub fn start(s: Start, wake: impl Fn() + Send + Sync + 'static) -> Self {
        let (orders, inbox) = mpsc::unbounded_channel();
        let (tx, news) = std_mpsc::channel();
        let shown = Arc::new(Shown::default());
        let mut run = Run { s, orders: inbox, news: tx, wake: Arc::new(wake), shown: shown.clone(), ever: false, paused: false };
        let spawned = std::thread::Builder::new().name("link".into()).spawn(move || {
            platform::hurry_thread();
            match tokio::runtime::Builder::new_current_thread().enable_all().build() { Ok(rt) => rt.block_on(run.all()), Err(e) => log!("No link: {e}") }
        });
        if let Err(e) = spawned { log!("No link: {e}") }
        Self { orders, news, shown }
    }
    pub fn order(&self, o: Order) { let _ = self.orders.send(o); }
    pub fn say(&self, v: Value) { self.order(Order::Say(v)) }
    pub fn orders(&self) -> mpsc::UnboundedSender<Order> { self.orders.clone() }
}
impl Drop for Link { fn drop(&mut self) { let _ = self.orders.send(Order::Stop); } }

// ---------- signing in: a WebSocket on its own thread ----------
enum Sig { Open, Said(Value), Closed(bool) }
struct Signal { out: std_mpsc::Sender<Value>, inbox: mpsc::UnboundedReceiver<Sig> }
fn dial(addr: &str) -> Signal {
    let (out, mail) = std_mpsc::channel::<Value>();
    let (tx, inbox) = mpsc::unbounded_channel();
    let addr = addr.to_string();
    std::thread::spawn(move || { let opened = talk(&addr, &mail, &tx).unwrap_or_else(|e| { log!("Signing in: {e}"); false }); let _ = tx.send(Sig::Closed(opened)); });
    Signal { out, inbox }
}
fn talk(addr: &str, mail: &std_mpsc::Receiver<Value>, tx: &mpsc::UnboundedSender<Sig>) -> Result<bool, String> {
    let e = |e: &dyn std::fmt::Display| e.to_string();
    let (secure, rest) = match addr.strip_prefix("https://") { Some(r) => (true, r), None => (false, addr.strip_prefix("http://").ok_or("not an address")?) };
    let at = if rest.rsplit_once(':').is_some_and(|(h, p)| p.parse::<u16>().is_ok() && !h.is_empty() && (!rest.starts_with('[') || h.ends_with(']'))) { rest.to_string() } else { format!("{rest}:{}", if secure { 443 } else { 80 }) };
    let mut last = String::from("no such computer");
    let mut stream = None;
    for a in at.to_socket_addrs().map_err(|x| e(&x))?.take(4) { match TcpStream::connect_timeout(&a, Duration::from_secs(5)) { Ok(s) => { stream = Some(s); break } Err(x) => last = e(&x) } }
    let stream = stream.ok_or(last)?;
    let _ = stream.set_nodelay(true);
    let _ = stream.set_read_timeout(Some(Duration::from_secs(8)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(8)));
    let control = stream.try_clone().map_err(|x| e(&x))?;
    let (mut ws, _) = tungstenite::client_tls(format!("{}://{rest}/", if secure { "wss" } else { "ws" }), stream).map_err(|x| e(&x))?;
    if tx.send(Sig::Open).is_err() { return Ok(true) }
    let mut quick = Instant::now();
    loop {
        loop {
            match mail.try_recv() {
                Ok(v) => { quick = Instant::now(); if ws.send(tungstenite::Message::text(v.to_string())).is_err() { return Ok(true) } }
                Err(std_mpsc::TryRecvError::Empty) => break,
                Err(_) => { let _ = ws.close(None); let _ = ws.flush(); return Ok(true) }
            }
        }
        // Quick answers while signing in; a slow look afterwards, when hardly anything is said here.
        let _ = control.set_read_timeout(Some(Duration::from_millis(if quick.elapsed() < Duration::from_secs(20) { 10 } else { 120 })));
        match ws.read() {
            Ok(tungstenite::Message::Text(t)) => { quick = Instant::now(); if let Ok(v) = serde_json::from_str(&t) && tx.send(Sig::Said(v)).is_err() { return Ok(true) } }
            Ok(tungstenite::Message::Close(_)) => return Ok(true),
            Ok(_) => {}
            Err(tungstenite::Error::Io(x)) if matches!(x.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => {}
            Err(_) => return Ok(true),
        }
    }
}

// ---------- pictures: decoded on their own thread ----------
enum Dec { Shown, Broken }
type Wake = Arc<dyn Fn() + Send + Sync>;
/// H.264 → what the window can draw.
pub struct Decoder { d: openh264::decoder::Decoder }
impl Decoder {
    pub fn new() -> Result<Self, String> { openh264::decoder::Decoder::new().map(|d| Self { d }).map_err(|e| e.to_string()) }
    /// `draw`: false when a newer picture is already waiting behind this one.
    pub fn picture(&mut self, data: &[u8], draw: bool) -> Result<Option<ColorImage>, String> {
        use openh264::formats::YUVSource;
        let Some(p) = self.d.decode(data).map_err(|e| e.to_string())? else { return Ok(None) };
        if !draw { return Ok(None) }
        let ((w, h), (ys, us, vs)) = (p.dimensions(), p.strides());
        let img = yuv::YuvPlanarImage { y_plane: p.y(), y_stride: ys as u32, u_plane: p.u(), u_stride: us as u32, v_plane: p.v(), v_stride: vs as u32, width: w as u32, height: h as u32 };
        let mut px = vec![Color32::BLACK; w * h];
        yuv::yuv420_to_rgba(&img, bytemuck::cast_slice_mut(&mut px), w as u32 * 4, yuv::YuvRange::Limited, yuv::YuvStandardMatrix::Bt709).map_err(|e| e.to_string())?;
        Ok(Some(ColorImage::new([w, h], px)))
    }
}
fn decode(pictures: std_mpsc::Receiver<Vec<u8>>, to: Arc<Shown>, tell: mpsc::UnboundedSender<Dec>, wake: Wake) {
    let mut d = match Decoder::new() { Ok(d) => d, Err(e) => return log!("No decoder: {e}") };
    let mut said = false;
    while let Ok(first) = pictures.recv() {
        let mut list = vec![first];
        list.extend(pictures.try_iter());
        let last = list.len() - 1;
        for (i, p) in list.iter().enumerate() {
            let r = match d.picture(p, i == last) {
                Ok(img) => { to.frames.fetch_add(1, std::sync::atomic::Ordering::Relaxed); if let Some(img) = img { *to.image.get() = Some(img); wake(); } tell.send(Dec::Shown) }
                Err(e) => { if !std::mem::replace(&mut said, true) { log!("A picture couldn't be read: {e}") } tell.send(Dec::Broken) }
            };
            if r.is_err() { return }
        }
    }
}
/// Can a decoder start here? (It holds a whole picture, not just what changed.)
fn is_whole(h264: &[u8]) -> bool { h264.windows(4).any(|w| w[..3] == [0, 0, 1] && w[3] & 31 == 5) }

// ---------- one connection ----------
enum End { Stopped, Failed(Why, String), Lost, Paused, Kicked(String, String) }
struct Run { s: Start, orders: mpsc::UnboundedReceiver<Order>, news: std_mpsc::Sender<News>, wake: Wake, shown: Arc<Shown>, ever: bool, paused: bool }

struct Peer {
    rtc: Rtc, net: Net, video: Option<Mid>, audio: Option<Mid>, control: Option<ChannelId>, pointer: Option<ChannelId>, files: Option<ChannelId>,
    pictures: std_mpsc::Sender<Vec<u8>>, whole: bool, asked_whole: Option<Instant>, seq: u64, dropped: Option<Instant>, heard: Instant,
    speaker: Option<std_mpsc::Sender<Vec<f32>>>, ears: Option<opus::Decoder>, bytes: Option<(u64, Instant)>,
    queue: VecDeque<Outward>, out: Option<Sending>, inward: Option<(Incoming, String, u64, f32)>, answered: bool, early: Vec<Value>,
}
enum Outward { File(PathBuf), Picture(Vec<u8>) }
enum From { File(std::fs::File), Memory(std::io::Cursor<Vec<u8>>) }
impl std::io::Read for From { fn read(&mut self, b: &mut [u8]) -> std::io::Result<usize> { match self { From::File(f) => f.read(b), From::Memory(m) => m.read(b) } } }
struct Sending { id: String, name: String, from: From, size: u64, sent: u64, stored: Option<u64>, go: bool, ended: bool, picture: bool, part: f32, since: Instant }

impl Run {
    fn news(&self, n: News) { let _ = self.news.send(n); (self.wake)() }

    async fn all(&mut self) {
        let (mut tries, mut lost_at) = (0usize, None::<Instant>);
        let mut step = Step::Reach;
        loop {
            let began = Instant::now();
            let end = self.once(&mut step).await;
            match end {
                End::Stopped => return,
                End::Kicked(reason, text) => { self.news(News::Kicked { reason, text }); if !self.wait_for_retry().await { return } lost_at = Some(Instant::now()); tries = 0; self.news(News::Lost { paused: false }); }
                End::Failed(why, text) if !self.ever || matches!(why, Why::Locked | Why::Refused | Why::Outdated) => {
                    let why = if why == Why::Unreachable {
                        let addr = self.s.addr.clone();
                        match tokio::task::spawn_blocking(move || book::probe(&addr, Duration::from_millis(3500))).await.map(|s| s.state) { Ok(State::Outdated) => Why::Outdated, Ok(State::Offline) | Err(_) => Why::Unreachable, Ok(_) => Why::NoSignal }
                    } else { why };
                    // A refused connection fails in an instant: show the try for a moment.
                    tokio::time::sleep(Duration::from_millis(900).saturating_sub(began.elapsed())).await;
                    self.news(News::Failed { step, why, text });
                    if !self.wait_for_retry().await { return }
                    (tries, lost_at) = (0, None);
                }
                End::Failed(..) | End::Lost | End::Paused => {
                    self.paused = self.paused || matches!(end, End::Paused);
                    let first = *lost_at.get_or_insert_with(Instant::now);
                    if first.elapsed() > if self.paused { GIVE_UP_PAUSED } else { GIVE_UP } {
                        self.news(News::GaveUp);
                        if !self.wait_for_retry().await { return }
                        (tries, lost_at) = (0, Some(Instant::now()));
                    }
                    self.news(News::Lost { paused: self.paused });
                    let list: &[u64] = if self.paused { &RETRY_PAUSED } else { &RETRY };
                    let pause = Duration::from_millis(list[tries.min(list.len() - 1)]);
                    tries += 1;
                    let until = tokio::time::Instant::now() + pause;
                    loop { tokio::select! { _ = tokio::time::sleep_until(until) => break, o = self.orders.recv() => match o { None | Some(Order::Stop) => return, Some(Order::Retry) => break, Some(o) => self.aside(o) } } }
                }
            }
            if self.ever && lost_at.is_some() && step == Step::Picture && began.elapsed() > Duration::from_secs(30) { (tries, lost_at) = (0, None) }
        }
    }
    fn aside(&mut self, o: Order) { match o { Order::Pin(p) => self.s.pin = p, Order::Sound(on) => self.s.sound = on, _ => {} } }
    async fn wait_for_retry(&mut self) -> bool {
        loop { match self.orders.recv().await { None | Some(Order::Stop) => return false, Some(Order::Retry) => return true, Some(o) => self.aside(o) } }
    }

    // One attempt, for as long as it lasts.
    async fn once(&mut self, step: &mut Step) -> End {
        *step = Step::Reach;
        self.news(News::Step(Step::Reach));
        let mut sig = dial(&self.s.addr);
        let (tell, mut decoded) = mpsc::unbounded_channel();
        let (pictures, rx) = std_mpsc::channel();
        let (to, wake) = (self.shown.clone(), self.wake.clone());
        let _ = std::thread::Builder::new().name("decode".into()).spawn(move || { platform::hurry_thread(); decode(rx, to, tell, wake) });
        let mut peer: Option<Peer> = None;
        let mut asking = false;
        let mut live = false;
        let mut limit = Some((Instant::now() + Duration::from_secs(8), Why::Unreachable));
        let mut quiet = false;
        let mut tick = tokio::time::interval(Duration::from_secs(1));
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        let mut session = Value::Null;
        loop {
            let mut wake = Instant::now() + Duration::from_secs(1);
            if let Some(p) = &mut peer {
                match p.flush(self) { Ok(t) => wake = t, Err(e) => { log!("Link ended: {e}"); return self.broke(live) } }
                if !p.rtc.is_alive() || p.dropped.is_some_and(|t| t.elapsed() > DROPPED) { return self.broke(live) }
            }
            if let Some((t, why)) = limit { if Instant::now() >= t { return End::Failed(why, String::new()) } wake = wake.min(t) }
            let idle = wake.saturating_duration_since(Instant::now());
            tokio::select! {
                biased;
                o = self.orders.recv() => match o {
                    None | Some(Order::Stop) => {
                        if let Some(p) = &mut peer {
                            p.say(&json!({"type": "release-all"}));
                            let _ = p.flush(self);
                            tokio::time::sleep(Duration::from_millis(60)).await;
                            let _ = p.rtc.close();
                            let _ = p.flush(self);
                        }
                        return End::Stopped;
                    }
                    Some(Order::Pin(pin)) => { self.s.pin = pin; if asking { asking = false; self.join(&sig); limit = Some((Instant::now() + Duration::from_secs(12), Why::NoAnswer)) } }
                    Some(Order::Signal(v)) => { let _ = sig.out.send(v); }
                    Some(Order::Retry) => {}
                    Some(Order::Sound(on)) => { self.s.sound = on; if let Some(p) = &mut peer { p.say(&json!({"type": "audio", "enabled": on})) } }
                    Some(o) => if let Some(p) = &mut peer { p.order(o, self) },
                },
                s = sig.inbox.recv() => match s {
                    Some(Sig::Open) => { *step = Step::SignIn; self.news(News::Step(*step)); self.join(&sig); limit = Some((Instant::now() + Duration::from_secs(12), Why::NoAnswer)) }
                    Some(Sig::Closed(_)) | None => return if live || *step == Step::Picture && self.ever { End::Lost } else { End::Failed(Why::Unreachable, String::new()) },
                    Some(Sig::Said(m)) => match m["type"].as_str().unwrap_or("") {
                        "auth-error" => {
                            let text = m["message"].as_str().unwrap_or("").to_string();
                            match m["code"].as_str().unwrap_or("") {
                                c @ ("pin-required" | "bad-pin") => { asking = true; limit = None; self.news(News::NeedPin(if c == "bad-pin" { text } else { String::new() })) }
                                "not-sharing" => { self.paused = true; return if self.ever { End::Paused } else { End::Failed(Why::Paused, text) } }
                                "locked" => return End::Failed(Why::Locked, text),
                                _ => return End::Failed(Why::Refused, text),
                            }
                        }
                        "auth-ok" => {
                            session = m["sessionId"].clone();
                            self.paused = false;
                            *step = Step::Picture;
                            self.news(News::Welcome(m));
                            self.news(News::Step(*step));
                            limit = Some((Instant::now() + Duration::from_secs(20), Why::NoPicture));
                            peer = Some(Peer::new(pictures.clone()).await);
                        }
                        "offer" if m["sessionId"].is_null() || m["sessionId"] == session => if let Some(p) = &mut peer {
                            match p.answer(m["offer"]["sdp"].as_str().unwrap_or("")) { Ok(sdp) => { let _ = sig.out.send(json!({"type": "answer", "answer": {"type": "answer", "sdp": sdp}})); } Err(e) => { log!("The offer can't be used: {e}"); return End::Failed(Why::NoPicture, e) } }
                        },
                        "ice" if m["sessionId"].is_null() || m["sessionId"] == session => if let Some(p) = &mut peer { p.ice(m["candidate"].clone()) },
                        "wake-sent" => self.news(News::WakeSent),
                        "kicked" => {
                            let reason = m["reason"].as_str().unwrap_or("").to_string();
                            if matches!(reason.as_str(), "paused" | "updating") { self.paused = true; if reason == "updating" { self.news(News::Said(json!({"type": "updating"}))) } return if self.ever { End::Paused } else { End::Failed(Why::Paused, String::new()) } }
                            return End::Kicked(reason, m["message"].as_str().unwrap_or("").into());
                        }
                        "host-left" => return if self.ever { End::Lost } else { End::Failed(Why::NoPicture, String::new()) },
                        _ => {}
                    },
                },
                Some(d) = decoded.recv() => match d {
                    Dec::Shown => if !live { live = true; limit = None; { let again = std::mem::replace(&mut self.ever, true); self.news(News::Live { again }) }; if let Some(p) = &mut peer { p.heard = Instant::now() } }
                    Dec::Broken => if let Some(p) = &mut peer { p.whole = false; p.ask_whole() },
                },
                Some(x) = async { match &mut peer { Some(p) => p.net.packets.recv().await, None => None } } => {
                    let p = peer.as_mut().expect("just received from it");
                    let mut r = p.receive(x);
                    // One at a time: the encryption holds only a few packets.
                    while r.is_ok() { match p.net.packets.try_recv() { Ok(x) => { r = p.flush(self).map(drop); if r.is_ok() { r = p.receive(x) } } Err(_) => break } }
                    if let Err(e) = r { log!("Link ended: {e}"); return self.broke(live) }
                }
                _ = tick.tick() => if let Some(p) = &mut peer {
                    p.say(&json!({"type": "ping"}));
                    if !p.whole && p.video.is_some() { p.ask_whole() }
                    let q = live && p.heard.elapsed() > Duration::from_secs(3);
                    if q != std::mem::replace(&mut quiet, q) { self.news(News::Quiet(q)) }
                    if live && p.heard.elapsed() > SILENCE { log!("The other computer went quiet"); return End::Lost }
                },
                _ = tokio::time::sleep(idle) => if let Some(p) = &mut peer && let Err(e) = p.rtc.handle_input(Input::Timeout(Instant::now())) { log!("Link ended: {e}"); return self.broke(live) },
            }
        }
    }
    fn broke(&self, live: bool) -> End { if live || self.ever { End::Lost } else { End::Failed(Why::NoPicture, String::new()) } }
    fn join(&self, sig: &Signal) {
        let _ = sig.out.send(json!({"type": "viewer-join", "pin": self.s.pin, "device": {"name": self.s.device, "kind": "computer", "browser": "Ghost"}, "prefs": {"quality": self.s.quality, "sound": self.s.sound, "codec": "h264"}}));
    }
}

type Res<T = ()> = Result<T, str0m::error::RtcError>;
impl Peer {
    async fn new(pictures: std_mpsc::Sender<Vec<u8>>) -> Self {
        let net = Net::open(stream_ips(&platform::cards())).await;
        let mut rtc = Rtc::builder().clear_codecs().enable_h264(true).enable_opus(true, false).set_stats_interval(Some(Duration::from_secs(1))).set_sctp_max_buffered_amount(4 * 1024 * 1024).build(Instant::now());
        for (a, _) in &net.sockets { if let Ok(c) = Candidate::host(*a, "udp") { rtc.add_local_candidate(c); } }
        Self { rtc, net, video: None, audio: None, control: None, pointer: None, files: None, pictures, whole: false, asked_whole: None, seq: 0, dropped: None, heard: Instant::now(), speaker: None, ears: None, bytes: None,
            queue: VecDeque::new(), out: None, inward: None, answered: false, early: vec![] }
    }
    fn answer(&mut self, sdp: &str) -> Result<String, String> {
        let offer = SdpOffer::from_sdp_string(sdp).map_err(|e| e.to_string())?;
        let a = self.rtc.sdp_api().accept_offer(offer).map_err(|e| e.to_string())?;
        self.answered = true;
        for c in std::mem::take(&mut self.early) { self.ice(c) }
        Ok(a.to_sdp_string())
    }
    fn ice(&mut self, c: Value) {
        if !self.answered { if self.early.len() < 64 { self.early.push(c) } return }
        if let Some(l) = c["candidate"].as_str().filter(|l| !l.is_empty()) && let Ok(c) = Candidate::from_sdp_string(l) { self.rtc.add_remote_candidate(c) }
    }
    fn receive(&mut self, (local, from, data): (SocketAddr, SocketAddr, Vec<u8>)) -> Res {
        let Ok(contents) = data.as_slice().try_into() else { return Ok(()) };
        self.rtc.handle_input(Input::Receive(Instant::now(), Receive { proto: Protocol::Udp, source: from, destination: local, contents }))
    }
    fn flush(&mut self, run: &Run) -> Res<Instant> {
        loop {
            match self.rtc.poll_output()? {
                Output::Transmit(t) => self.net.send(t.source, t.destination, &t.contents),
                Output::Event(e) => self.event(e, run),
                Output::Timeout(t) => if !self.feed_file(run) { return Ok(t) },
            }
        }
    }
    fn event(&mut self, e: Event, run: &Run) {
        match e {
            Event::IceConnectionStateChange(s) => self.dropped = (s == IceConnectionState::Disconnected).then(Instant::now),
            Event::MediaAdded(m) => match m.kind { MediaKind::Video => self.video = Some(m.mid), MediaKind::Audio => self.audio = Some(m.mid) },
            Event::MediaData(d) if Some(d.mid) == self.video => {
                // After a gap, wait for a whole picture: anything else would show smears.
                if !d.contiguous && !is_whole(&d.data) { if self.whole { self.whole = false; self.asked_whole = None } self.ask_whole(); return }
                if !self.whole { if !is_whole(&d.data) { self.ask_whole(); return } self.whole = true }
                let _ = self.pictures.send(d.data.to_vec());
            }
            Event::MediaData(d) if Some(d.mid) == self.audio && run.s.sound => self.hear(&d.data),
            Event::ChannelOpen(id, label) => match label.as_str() { "control" => self.control = Some(id), "pointer" => self.pointer = Some(id), "files" => { self.files = Some(id); if let Some(mut c) = self.rtc.channel(id) { let _ = c.set_buffered_amount_low_threshold(FILE_BUFFER / 2); } } _ => {} },
            Event::ChannelData(d) => {
                if Some(d.id) == self.files { return self.file_data(d.binary, &d.data, run) }
                if d.binary { return }
                self.heard = Instant::now();
                if let Ok(v) = serde_json::from_slice::<Value>(&d.data) { run.news(News::Said(v)) }
            }
            Event::PeerStats(s) => {
                let pair = s.selected_candidate_pair.as_ref();
                let now = (s.bytes_rx, s.timestamp);
                let kbps = self.bytes.map(|(b, t)| (now.0.saturating_sub(b) * 8 / now.1.duration_since(t).as_millis().max(1) as u64) as u32);
                self.bytes = Some(now);
                let link = pair.map_or("", |p| kind_of(p.remote.addr, p.local.addr));
                run.news(News::Figures { delay: pair.and_then(|p| p.current_round_trip_time).or(s.rtt).map(|d| d.as_millis() as u32), kbps, loss: s.ingress_loss_fraction.unwrap_or(0.0), link });
            }
            _ => {}
        }
    }
    fn ask_whole(&mut self) {
        if self.asked_whole.is_some_and(|t| t.elapsed() < Duration::from_millis(400)) { return }
        self.asked_whole = Some(Instant::now());
        if let Some(m) = self.video && let Some(mut w) = self.rtc.writer(m) { let _ = w.request_keyframe(None, KeyframeRequestKind::Pli); }
    }
    fn hear(&mut self, opus: &[u8]) {
        if self.speaker.is_none() { self.speaker = platform::speaker(); }
        if self.ears.is_none() { self.ears = opus::Decoder::new(48_000, opus::Channels::Stereo).ok() }
        let (Some(s), Some(d)) = (&self.speaker, &mut self.ears) else { return };
        let mut pcm = vec![0f32; 5760 * 2];
        if let Ok(n) = d.decode_float(opus, &mut pcm, false) { pcm.truncate(n * 2); if s.send(pcm).is_err() { self.speaker = None } }
    }

    fn write(&mut self, ch: Option<ChannelId>, v: &Value) -> bool { ch.and_then(|c| self.rtc.channel(c)).is_some_and(|mut c| matches!(c.write(false, v.to_string().as_bytes()), Ok(true))) }
    fn say(&mut self, v: &Value) { self.write(self.control, v); }
    fn order(&mut self, o: Order, run: &Run) {
        match o {
            Order::Say(mut v) => {
                // A click must never be overtaken by an older move.
                if matches!(v["type"].as_str(), Some("mousedown" | "mouseup" | "wheel")) { self.seq += 1; v["seq"] = json!(self.seq) }
                self.say(&v)
            }
            Order::Move(x, y) => {
                self.seq += 1;
                let v = json!({"type": "mousemove", "x": x, "y": y, "seq": self.seq});
                let busy = self.pointer.and_then(|p| self.rtc.channel(p)).is_some_and(|mut c| c.buffered_amount() > 64 * 1024);
                if !busy && !self.write(self.pointer, &v) { self.say(&v) }
            }
            Order::Send(list) => { self.queue.extend(list.into_iter().map(Outward::File)); self.next_out(run) }
            Order::Picture(p) => { self.queue.push_back(Outward::Picture(p)); self.next_out(run) }
            Order::StopFile => {
                if let Some(s) = self.out.take() { self.write(self.files, &json!({"type": "file-abort", "id": s.id})); run.news(News::File(FileNews::Ended { text: format!("Stopped sending {}", s.name), good: true })); self.next_out(run) }
                if self.inward.is_some() { self.say(&json!({"type": "file-pull-cancel"})) }
            }
            _ => {}
        }
    }

    // ---------- files ----------
    fn next_out(&mut self, run: &Run) {
        while self.out.is_none() && let Some(o) = self.queue.pop_front() {
            let (name, size, from, picture) = match o {
                Outward::Picture(p) => ("the picture".to_string(), p.len() as u64, From::Memory(std::io::Cursor::new(p)), true),
                Outward::File(p) => {
                    let name = p.file_name().unwrap_or_default().to_string_lossy().into_owned();
                    match std::fs::File::open(&p).and_then(|f| { let m = f.metadata()?; if m.is_file() { Ok((m.len(), f)) } else { Err(std::io::Error::other("folder")) } }) {
                        Ok((n, f)) => (name, n, From::File(f), false),
                        Err(e) => { run.news(News::File(FileNews::Ended { text: if e.to_string() == "folder" { format!("{name} is a folder. Send files, or zip the folder first.") } else { format!("{name} can’t be opened.") }, good: false })); continue }
                    }
                }
            };
            let id = hex(&random::<8>());
            if !self.write(self.files, &json!({"type": "file-start", "id": id, "name": name, "size": size, "picture": picture})) { run.news(News::File(FileNews::Ended { text: format!("Couldn’t send {name}: not connected"), good: false })); continue }
            run.news(News::File(FileNews::Going { name: name.clone(), part: 0.0, inward: false }));
            self.out = Some(Sending { id, name, from, size, sent: 0, stored: None, go: false, ended: false, picture, part: 0.0, since: Instant::now() });
        }
    }
    // Puts the next piece in the link while there is room. True when it added something.
    fn feed_file(&mut self, run: &Run) -> bool {
        let Some(mut s) = self.out.take() else { return false };
        let ahead = s.stored.is_some_and(|b| s.sent.saturating_sub(b) > MAX_AHEAD);
        let Some(mut ch) = self.files.and_then(|c| self.rtc.channel(c)) else { return false };
        if !s.go || s.ended || ahead || ch.buffered_amount() > FILE_BUFFER {
            if s.since.elapsed() > Duration::from_secs(120) { run.news(News::File(FileNews::Ended { text: format!("Couldn’t send {}: no answer", s.name), good: false })); self.next_out(run); return false }
            self.out = Some(s);
            return false;
        }
        if s.sent == s.size { s.ended = true; self.write(self.files, &json!({"type": "file-end", "id": s.id})); self.out = Some(s); return true }
        match transfers::next_piece(&mut s.from, s.size - s.sent) {
            Ok(p) if !p.is_empty() && matches!(ch.write(true, &p), Ok(true)) => {
                s.sent += p.len() as u64;
                s.since = Instant::now();
                let part = s.sent as f32 / s.size.max(1) as f32;
                if part - s.part > 0.01 { s.part = part; run.news(News::File(FileNews::Going { name: s.name.clone(), part, inward: false })) }
                self.out = Some(s);
            }
            _ => { self.write(self.files, &json!({"type": "file-abort", "id": s.id})); run.news(News::File(FileNews::Ended { text: format!("{} can’t be read any more.", s.name), good: false })); self.next_out(run) }
        }
        true
    }
    fn file_data(&mut self, binary: bool, data: &[u8], run: &Run) {
        self.heard = Instant::now();
        let ended = |text: String, good| run.news(News::File(FileNews::Ended { text, good }));
        if binary {
            let Some((job, name, size, part)) = &mut self.inward else { return };
            if let Err(e) = job.add(data) { ended(format!("{name}: {e}"), false); self.inward = None; self.say(&json!({"type": "file-pull-cancel"})); return }
            let now = job.got as f32 / (*size).max(1) as f32;
            if now - *part > 0.01 { *part = now; run.news(News::File(FileNews::Going { name: name.clone(), part: now, inward: true })) }
            return;
        }
        let Ok(m) = serde_json::from_slice::<Value>(data) else { return };
        let id = match &m["id"] { Value::String(s) => s.clone(), v => v.to_string() };
        let word = |k: &str| m[k].as_str().unwrap_or("").to_string();
        match m["type"].as_str().unwrap_or("") {
            "file-got" => if let Some(s) = self.out.as_mut().filter(|s| s.id == id) { s.stored = m["bytes"].as_u64() },
            "file-ack" if m["ok"] == true => if let Some(s) = self.out.as_mut().filter(|s| s.id == id) { s.go = true; s.since = Instant::now() },
            t @ ("file-ack" | "file-failed" | "file-done") => if let Some(s) = self.out.take_if(|s| s.id == id) {
                if t == "file-done" && m["ok"] == true { ended(if s.picture { "Picture pasted".into() } else { format!("{} is in Downloads › Ghost there", if word("savedAs").is_empty() { s.name } else { word("savedAs") }) }, true) }
                else { ended(if word("error").is_empty() { format!("{} couldn’t be saved there.", s.name) } else { word("error") }, false) }
                self.next_out(run);
            },
            "pull-none" => { let e = word("error"); if !e.is_empty() { ended(e, false) } else { ended("No files were picked".into(), true) } }
            "pull-skip" => ended(format!("{}: {}", word("name"), word("error")), false),
            "pull-start" => match Incoming::start(&crate::util::received_dir(), &id, &word("name"), m["size"].as_u64(), false) {
                Ok((job, saved)) => { let name = saved.unwrap_or_default(); run.news(News::File(FileNews::Going { name: name.clone(), part: 0.0, inward: true })); self.inward = Some((job, name, m["size"].as_u64().unwrap_or(0), 0.0)) }
                Err(e) => { self.say(&json!({"type": "file-pull-cancel"})); ended(e, false) }
            },
            "pull-end" => if let Some((job, ..)) = self.inward.take() { match job.end() { Ok(Done::File { name, .. }) => ended(format!("{name} is in Downloads › Ghost on this computer"), true), Ok(_) => {} Err(e) => ended(e, false) } },
            "pull-abort" => if let Some((_, name, ..)) = self.inward.take() { ended(format!("Stopped getting {name}"), true) },
            _ => {}
        }
    }
}
fn kind_of(remote: SocketAddr, local: SocketAddr) -> &'static str {
    let std::net::IpAddr::V4(ip) = remote.ip() else { return "Direct" };
    if remote.ip() == local.ip() || ip.is_loopback() { "This computer" } else if crate::host::net::is_tailscale(ip, "") { "Tailscale" } else if ip.is_private() || ip.is_link_local() { "Home network" } else { "Direct" }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn knows_a_whole_picture() {
        assert!(is_whole(&[0, 0, 0, 1, 0x67, 1, 0, 0, 0, 1, 0x68, 2, 0, 0, 1, 0x65, 9]));
        assert!(!is_whole(&[0, 0, 0, 1, 0x41, 1, 2, 3]));
    }
    #[test]
    fn says_where_the_other_computer_is() {
        let k = |r: &str, l: &str| kind_of(format!("{r}:1").parse().unwrap(), format!("{l}:2").parse().unwrap());
        assert_eq!((k("100.80.1.2", "10.0.0.2"), k("192.168.1.9", "192.168.1.2"), k("10.0.0.2", "10.0.0.2"), k("8.8.8.8", "10.0.0.2")), ("Tailscale", "Home network", "This computer", "Direct"));
    }
}
