//! The web page for your devices, and the first contact with them: "is this computer online?", the
//! PIN check, and introducing the two sides of the live link. The screen itself then flows directly
//! between the two devices, encrypted, never through this server.
use super::guard::Verdict;
use super::session::Tell;
use super::{Device, Hub, net, settings};
use crate::util::{Locked, clean_text};
use axum::body::Body;
use axum::extract::ws::{CloseFrame, Message, WebSocket, WebSocketUpgrade};
use axum::extract::{ConnectInfo, FromRequestParts, Request, State};
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode, header as h};
use axum::response::Response;
use futures_util::{SinkExt, StreamExt};
use hyper_util::rt::{TokioIo, TokioTimer};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::net::TcpListener;
use tokio::sync::mpsc;
use tower_service::Service;

const HEARTBEAT: Duration = Duration::from_secs(5);
const SIGN_IN: Duration = Duration::from_secs(3 * 60);   // a connection that hasn't signed in by then is closed
const STRANGERS: usize = 64;                             // connections that haven't signed in: from everyone...
const STRANGERS_PER_DEVICE: usize = 12;                  // ...and from one device
const MAX_MESSAGE: usize = 256 * 1024;                   // the largest set-up message is a few KB
const WAKE_EVERY: Duration = Duration::from_secs(3);

struct File { name: &'static str, kind: &'static str, tag: &'static str, html: bool, body: &'static [u8], br: &'static [u8], gz: &'static [u8] }
include!(concat!(env!("OUT_DIR"), "/files.rs"));

// What the viewer page may do. It runs only its own scripts, no other site can put it in a frame,
// and it may connect to any address, because it lists and controls other computers.
const PAGE_POLICY: &str = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data: blob:; media-src 'self' data: blob: mediastream:; \
manifest-src 'self'; connect-src http: https: ws: wss:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/// What goes to a device that is signing in or connected.
pub enum Out { Json(Value), Close(u16, &'static str) }

#[derive(Default)]
struct Strangers(Mutex<HashMap<String, usize>>);
#[derive(Clone)]
struct Ctx { hub: Arc<Hub>, strangers: Arc<Strangers> }

pub async fn start(hub: Arc<Hub>) -> std::io::Result<()> {
    let listener = TcpListener::bind(("0.0.0.0", hub.port)).await?;
    let app = axum::Router::new().fallback(answer).with_state(Ctx { hub, strangers: Arc::default() });
    let room = Arc::new(tokio::sync::Semaphore::new(512));
    tokio::spawn(async move {
        loop {
            let Ok(permit) = room.clone().acquire_owned().await else { return };
            let (stream, from) = match listener.accept().await { Ok(x) => x, Err(_) => { tokio::time::sleep(Duration::from_millis(50)).await; continue } };
            let _ = stream.set_nodelay(true);
            let app = app.clone();
            tokio::spawn(async move {
                let _permit = permit;
                let service = hyper::service::service_fn(move |mut req: hyper::Request<hyper::body::Incoming>| { req.extensions_mut().insert(ConnectInfo(from)); app.clone().call(req) });
                // A device that connects and says nothing is hung up on.
                let _ = hyper::server::conn::http1::Builder::new().timer(TokioTimer::new()).header_read_timeout(Duration::from_secs(10)).serve_connection(TokioIo::new(stream), service).with_upgrades().await;
            });
        }
    });
    Ok(())
}

fn plain(a: &str) -> String { let a = a.trim(); a.strip_prefix("::ffff:").unwrap_or(a).to_string() }
/// The real address of a device. Connections that arrive through Tailscale's secure link come from
/// this computer itself, so the forwarded address is trusted only then. Tailscale puts the address
/// it saw itself last; anything before that is only what the device claims.
fn client_address(from: SocketAddr, headers: &HeaderMap) -> (String, bool) {
    let direct = plain(&from.ip().to_string());
    if !from.ip().is_loopback() { return (direct, false) }
    let last = headers.get_all("x-forwarded-for").iter().next_back().and_then(|v| v.to_str().ok()).and_then(|v| v.split(',').next_back()).map(plain).filter(|v| !v.is_empty());
    match last { Some(a) => (clean_text(&a, 64), false), None => (direct, true) }
}

fn reply(status: StatusCode, more: &[(h::HeaderName, &'static str)], body: impl Into<Body>) -> Response {
    let mut r = Response::new(body.into());
    *r.status_mut() = status;
    let common = [(h::CACHE_CONTROL, "no-cache"), (h::X_CONTENT_TYPE_OPTIONS, "nosniff"), (h::X_FRAME_OPTIONS, "DENY"), (h::REFERRER_POLICY, "no-referrer")];
    for (k, v) in common.iter().chain(more) { r.headers_mut().insert(k.clone(), HeaderValue::from_static(v)); }
    r
}

fn accepts(headers: &HeaderMap, coding: &str) -> bool {
    headers.get(h::ACCEPT_ENCODING).and_then(|v| v.to_str().ok()).unwrap_or("").split(',').any(|part| {
        let mut p = part.split(';');
        p.next().is_some_and(|n| n.trim() == coding) && !p.any(|q| q.trim().strip_prefix("q=").is_some_and(|n| n.trim().parse::<f32>() == Ok(0.0)))
    })
}
// "%2e" and friends; None when it isn't text.
fn decode(path: &str) -> Option<String> {
    let b = path.as_bytes();
    let (mut out, mut i) = (Vec::with_capacity(b.len()), 0);
    while i < b.len() {
        if b[i] == b'%' { out.push(u8::from_str_radix(path.get(i + 1..i + 3)?, 16).ok()?); i += 3 } else { out.push(b[i]); i += 1 }
    }
    String::from_utf8(out).ok()
}
fn file(path: &str, headers: &HeaderMap) -> Option<Response> {
    let name = decode(path)?;
    let name = if name == "/" { "/index.html" } else { &name };
    let f = FILES.iter().find(|f| f.name == name)?;
    let mut more = vec![(h::CONTENT_TYPE, f.kind), (h::ETAG, f.tag), (h::VARY, "Accept-Encoding")];
    if f.html { more.push((h::CONTENT_SECURITY_POLICY, PAGE_POLICY)) }
    if headers.get(h::IF_NONE_MATCH).and_then(|v| v.to_str().ok()).is_some_and(|v| v.split(',').any(|t| t.trim().trim_start_matches("W/") == f.tag)) { return Some(reply(StatusCode::NOT_MODIFIED, &more, Body::empty())) }
    let body = if !f.br.is_empty() && accepts(headers, "br") { more.push((h::CONTENT_ENCODING, "br")); f.br } else if !f.gz.is_empty() && accepts(headers, "gzip") { more.push((h::CONTENT_ENCODING, "gzip")); f.gz } else { f.body };
    Some(reply(StatusCode::OK, &more, body))
}

async fn answer(State(ctx): State<Ctx>, ConnectInfo(from): ConnectInfo<SocketAddr>, req: Request) -> Response {
    if req.method() != Method::GET && req.method() != Method::HEAD { return reply(StatusCode::METHOD_NOT_ALLOWED, &[(h::ALLOW, "GET, HEAD")], Body::empty()) }
    if req.headers().get(h::UPGRADE).and_then(|v| v.to_str().ok()).is_some_and(|v| v.eq_ignore_ascii_case("websocket")) {
        let (address, own) = client_address(from, req.headers());
        let (mut parts, _) = req.into_parts();
        return match WebSocketUpgrade::from_request_parts(&mut parts, &()).await {
            Ok(up) => up.max_message_size(MAX_MESSAGE).max_frame_size(MAX_MESSAGE).on_upgrade(move |ws| talk(ctx, ws, address, own)),
            Err(_) => reply(StatusCode::BAD_REQUEST, &[], Body::empty()),
        };
    }
    if req.uri().path() == "/api/info" {
        return reply(StatusCode::OK, &[(h::CACHE_CONTROL, "no-store"), (h::ACCESS_CONTROL_ALLOW_ORIGIN, "*"), (h::CONTENT_TYPE, "application/json; charset=utf-8")], ctx.hub.public_info().to_string());
    }
    file(req.uri().path(), req.headers()).unwrap_or_else(|| reply(StatusCode::NOT_FOUND, &[(h::CONTENT_TYPE, "text/plain; charset=utf-8")], "Not found"))
}

/// Counts a connection as a stranger until it signs in or leaves.
struct Stranger(Arc<Strangers>, String);
impl Stranger {
    fn admit(all: &Arc<Strangers>, address: &str, own: bool) -> Option<Self> {
        let mut m = all.0.get();
        // This computer itself always gets in, however busy it is out there.
        if !own && (m.values().sum::<usize>() >= STRANGERS || m.get(address).copied().unwrap_or(0) >= STRANGERS_PER_DEVICE) { return None }
        *m.entry(address.into()).or_default() += 1;
        Some(Stranger(all.clone(), address.into()))
    }
}
impl Drop for Stranger {
    fn drop(&mut self) {
        let mut m = self.0.0.get();
        if let Some(n) = m.get_mut(&self.1) { *n -= 1; if *n == 0 { m.remove(&self.1); } }
    }
}

struct Talk { ctx: Ctx, address: String, out: mpsc::UnboundedSender<Out>, session: Option<String>, checking: bool, last_wake: Option<Instant> }

async fn talk(ctx: Ctx, ws: WebSocket, address: String, own: bool) {
    let (mut tx, mut rx) = ws.split();
    let close = |code, reason: &'static str| Message::Close(Some(CloseFrame { code, reason: reason.into() }));
    let Some(stranger) = Stranger::admit(&ctx.strangers, &address, own) else { let _ = tx.send(close(1013, "Too many connections")).await; return };
    let mut stranger = Some(stranger);
    let (out, mut outbox) = mpsc::unbounded_channel();
    let (joined_tx, mut joined) = mpsc::unbounded_channel::<Option<String>>();
    let mut me = Talk { ctx, address, out, session: None, checking: false, last_wake: None };
    // Every 5 s ask "are you there?". A device that doesn't answer twice in a row (laptop went to
    // sleep, Wi-Fi dropped) is disconnected, so this computer finds out within about 15 s.
    let mut beat = tokio::time::interval(HEARTBEAT);
    let mut missed = 0;
    let deadline = tokio::time::sleep(SIGN_IN);
    tokio::pin!(deadline);
    loop {
        tokio::select! {
            got = rx.next() => match got {
                Some(Ok(Message::Text(t))) => me.heard(t.as_str(), &joined_tx),
                Some(Ok(Message::Pong(_))) => missed = 0,
                Some(Ok(Message::Close(_)) | Err(_)) | None => break,
                Some(Ok(_)) => {}
            },
            Some(o) = outbox.recv() => {
                let last = matches!(o, Out::Close(..));
                let m = match o { Out::Json(v) => Message::Text(v.to_string().into()), Out::Close(c, r) => close(c, r) };
                if !matches!(tokio::time::timeout(Duration::from_secs(10), tx.send(m)).await, Ok(Ok(()))) || last { break }
            }
            Some(j) = joined.recv() => { me.checking = false; if j.is_some() { me.session = j; stranger = None } }
            _ = beat.tick() => {
                if missed >= 2 { break }
                missed += 1;
                if tx.send(Message::Ping(Default::default())).await.is_err() { break }
            }
            () = &mut deadline, if me.session.is_none() => { let _ = tx.send(close(1000, "Not signed in")).await; break }
        }
    }
    drop(stranger);
    if let Some(id) = &me.session { me.ctx.hub.leave(id) }
    // It hung up while its PIN was being checked: don't keep a session nobody watches.
    joined.close();
    while let Some(j) = joined.recv().await { if let Some(id) = j { me.ctx.hub.leave(&id) } }
}

impl Talk {
    fn say(&self, v: Value) { let _ = self.out.send(Out::Json(v)); }

    fn heard(&mut self, raw: &str, joined: &mpsc::UnboundedSender<Option<String>>) {
        let Ok(msg) = serde_json::from_str::<Value>(raw) else { return };
        let Some(kind) = msg.get("type").and_then(Value::as_str) else { return };
        let hub = &self.ctx.hub;
        if kind == "hello" { let mut v = hub.public_info(); v["type"] = json!("hello"); return self.say(v) }
        let Some(id) = &self.session else { if kind == "viewer-join" { self.join(&msg, joined.clone()) } return };
        match kind {
            "answer" => if let Some(sdp) = msg["answer"]["sdp"].as_str() { hub.tell(id, Tell::Answer(sdp.into())) },
            "ice" => if msg["candidate"].is_object() { hub.tell(id, Tell::Ice(msg["candidate"].clone())) },
            "update-now" => if let Some(u) = hub.updater.get().filter(|u| u.state().phase == "ready") { u.install("asked for from a device"); },
            "wake" => {
                let Some(mac) = net::parse_mac(msg["mac"].as_str().unwrap_or("")) else { return };
                if self.last_wake.is_some_and(|t| t.elapsed() < WAKE_EVERY) { return }
                self.last_wake = Some(Instant::now());
                hub.wake(mac);
                self.say(json!({"type": "wake-sent", "mac": crate::util::hex(&mac)}));
            }
            _ => {}
        }
    }

    fn refuse(out: &mpsc::UnboundedSender<Out>, code: &str, message: &str, more: Value) {
        let mut v = json!({"type": "auth-error", "code": code, "message": message});
        for (k, x) in more.as_object().into_iter().flatten() { v[k] = x.clone() }
        let _ = out.send(Out::Json(v));
    }
    fn join(&mut self, msg: &Value, joined: mpsc::UnboundedSender<Option<String>>) {
        if self.checking { return Self::refuse(&self.out, "busy", "Too many tries at once. Wait a moment and try again.", json!({})) }
        let d = &msg["device"];
        // A page from NeonJump (Ghost's old name) that was left open can't drive Ghost.
        if !d.is_object() && msg.get("room").is_some() { return Self::refuse(&self.out, "outdated", "This PC now runs Ghost, the new version of NeonJump. Reload this page to get the new viewer.", json!({})) }
        let locked = |minutes: u64| format!("Too many wrong PINs. Try again in {minutes} min.");
        if let Some(m) = self.ctx.hub.guard.locked_for(&self.address) { return Self::refuse(&self.out, "locked", &locked(m), json!({"minutes": m})) }
        let pin: String = match &msg["pin"] { Value::String(s) => s.trim().chars().take(200).collect(), Value::Number(n) => n.to_string(), _ => String::new() };
        if pin.is_empty() { return Self::refuse(&self.out, "pin-required", "Enter the PIN for this computer.", json!({})) }
        let word = |v: &Value, max| clean_text(v.as_str().unwrap_or(""), max);
        let or = |s: String, other: &str| if s.is_empty() { other.to_string() } else { s };
        let device = Device { name: or(word(&d["name"], 40), "A device"), kind: or(word(&d["kind"], 16), "other"), browser: word(&d["browser"], 24), address: self.address.clone() };
        let (quality, sound) = (word(&msg["prefs"]["quality"], 16), msg["prefs"]["sound"] != false);
        let (hub, out, address) = (self.ctx.hub.clone(), self.out.clone(), self.address.clone());
        self.checking = true;
        tokio::spawn(async move {
            let mut id = None;
            // The PIN counts as it is when this device's turn comes, not when it asked.
            let (store, checked) = (hub.clone(), Arc::new(Mutex::new(String::new())));
            let used = checked.clone();
            let verify = move || { let hash = store.store.get().pin_hash(); let ok = settings::check_pin(&pin, &hash); *used.get() = hash; ok };
            match hub.guard.attempt(&address, verify).await {
                Verdict::Busy => Self::refuse(&out, "busy", "Too many tries at once. Wait a moment and try again.", json!({})),
                Verdict::Locked { minutes } => Self::refuse(&out, "locked", &locked(minutes), json!({"minutes": minutes, "triesLeft": 0})),
                Verdict::Wrong { left } => Self::refuse(&out, "bad-pin", &format!("Wrong PIN. {left} {} left.", if left == 1 { "try" } else { "tries" }), json!({"triesLeft": left})),
                Verdict::Right if joined.is_closed() => {}
                Verdict::Right if hub.store.get().pin_hash() != *checked.get() => Self::refuse(&out, "pin-required", "The PIN was just changed. Enter the new one.", json!({})),
                Verdict::Right => { id = hub.join(device, quality, sound, &out, &checked.get().clone()); if id.is_none() { Self::refuse(&out, "not-sharing", "Ghost is running on this computer, but sharing is paused.", json!({})) } }
            }
            if let Err(e) = joined.send(id) && let Some(id) = e.0 { hub.leave(&id) }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn headers(list: &[(&'static str, &str)]) -> HeaderMap { list.iter().map(|(k, v)| (h::HeaderName::from_static(k), HeaderValue::from_str(v).unwrap())).collect() }

    #[test]
    fn the_viewer_is_built_in_and_safe() {
        let r = file("/", &headers(&[("accept-encoding", "gzip, br")])).unwrap();
        assert_eq!(r.headers()["content-encoding"], "br");
        assert!(r.headers()["content-security-policy"].to_str().unwrap().contains("frame-ancestors 'none'"));
        assert_eq!(r.headers()["x-content-type-options"], "nosniff");
        let tag = r.headers()["etag"].to_str().unwrap().to_string();
        assert_eq!(file("/index.html", &headers(&[("if-none-match", &format!("\"x\", W/{tag}"))])).unwrap().status(), 304);
        assert_eq!(file("/", &headers(&[("accept-encoding", "br;q=0, gzip")])).unwrap().headers()["content-encoding"], "gzip");
        assert!(!file("/", &headers(&[])).unwrap().headers().contains_key("content-encoding"));
        for bad in ["/../main.js", "/%2e%2e/settings.json", "/%zz", "/nope", "/%"] { assert!(file(bad, &headers(&[])).is_none(), "{bad}") }
    }
    #[test]
    fn a_forwarded_address_counts_only_from_this_computer() {
        let (here, there): (SocketAddr, SocketAddr) = ("127.0.0.1:5".parse().unwrap(), "192.168.1.9:5".parse().unwrap());
        let f = headers(&[("x-forwarded-for", "1.2.3.4, 100.70.1.2")]);
        assert_eq!(client_address(here, &f), ("100.70.1.2".into(), false));
        assert_eq!(client_address(there, &f), ("192.168.1.9".into(), false));
        assert_eq!(client_address(here, &headers(&[])), ("127.0.0.1".into(), true));
    }
    #[test]
    fn strangers_are_limited() {
        let all = Arc::<Strangers>::default();
        let mine: Vec<_> = (0..12).map(|_| Stranger::admit(&all, "a", false).unwrap()).collect();
        assert!(Stranger::admit(&all, "a", false).is_none());
        let others: Vec<_> = (0..52).map(|i| Stranger::admit(&all, &format!("b{i}"), false).unwrap()).collect();
        assert!(Stranger::admit(&all, "c", false).is_none());
        assert!(Stranger::admit(&all, "127.0.0.1", true).is_some());
        drop((mine, others));
        assert!(all.0.get().is_empty());
    }
}
