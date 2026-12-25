//! Optional Tailscale helpers. Finds this computer's Tailscale name, and can turn on a "secure
//! link" with `tailscale serve`: an https:// address (with a real certificate) that only your own
//! Tailscale devices can open. Browsers allow more on https pages: automatic clipboard sync and
//! keeping a phone's screen awake.
use crate::util::Locked;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::Mutex;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct State { pub installed: bool, pub running: bool, #[serde(rename = "serveUrl")] pub serve_url: Option<String> }
/// Progress of switching the secure link on: starting, needs-approval, waiting or error.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Job { pub phase: String, #[serde(rename = "enableUrl")] pub enable_url: Option<String>, pub error: Option<String> }

fn cli() -> Option<PathBuf> {
    #[cfg(windows)]
    let list = ["ProgramFiles", "ProgramFiles(x86)"].iter().filter_map(std::env::var_os).map(|b| PathBuf::from(b).join("Tailscale").join("tailscale.exe"));
    #[cfg(target_os = "macos")]
    let list = ["/Applications/Tailscale.app/Contents/MacOS/Tailscale", "/usr/local/bin/tailscale", "/opt/homebrew/bin/tailscale"].iter().map(PathBuf::from);
    #[cfg(not(any(windows, target_os = "macos")))]
    let list = ["/usr/bin/tailscale", "/usr/local/bin/tailscale", "/usr/sbin/tailscale"].iter().map(PathBuf::from);
    if crate::util::testing() { return None }      // tests never touch the real one
    list.into_iter().find(|p| p.is_file())
}
fn command(cli: &PathBuf, args: &[&str]) -> Command {
    let mut c = Command::new(cli);
    c.args(args).stdin(Stdio::null()).kill_on_drop(true);
    #[cfg(windows)]
    c.creation_flags(0x0800_0000);      // no console window
    c
}
async fn run(cli: &PathBuf, args: &[&str]) -> (bool, String, String) {
    let done = tokio::time::timeout(Duration::from_secs(8), command(cli, args).output()).await;
    let Ok(Ok(o)) = done else { return (false, String::new(), "Tailscale didn’t answer.".into()) };
    (o.status.success(), String::from_utf8_lossy(&o.stdout).into(), String::from_utf8_lossy(&o.stderr).into())
}
async fn ask(cli: &PathBuf, args: &[&str]) -> Value { serde_json::from_str(&run(cli, args).await.1).unwrap_or_default() }

/// The https address that already forwards to Ghost, if any.
fn serve_url(status: &Value, port: u16) -> Option<String> {
    status["Web"].as_object()?.iter().find_map(|(at, cfg)| {
        let to = cfg["Handlers"]["/"]["Proxy"].as_str()?.trim_end_matches('/').to_lowercase();
        let to = to.strip_prefix("http://").or(to.strip_prefix("https://"))?;
        if !["127.0.0.1", "localhost", "[::1]"].iter().any(|h| to == format!("{h}:{port}")) { return None }
        Some(match at.rsplit_once(':') { Some((host, "443")) => format!("https://{host}"), _ => format!("https://{at}") })
    })
}

pub async fn state(port: u16) -> State {
    let Some(cli) = cli() else { return State::default() };
    let running = ask(&cli, &["status", "--json"]).await["BackendState"] == "Running";
    let serve_url = if running { serve_url(&ask(&cli, &["serve", "status", "--json"]).await, port) } else { None };
    State { installed: true, running, serve_url }
}

static BUSY: Mutex<bool> = Mutex::new(false);
struct Free;
impl Drop for Free { fn drop(&mut self) { *BUSY.get() = false } }

/// Turns the secure link on. Tailscale may first ask its owner to allow HTTPS in the browser; the
/// command then waits until that's done.
pub async fn enable(port: u16, tell: impl Fn(Job)) -> Result<(), String> {
    let cli = cli().ok_or("Tailscale is not installed on this computer.")?;
    if std::mem::replace(&mut *BUSY.get(), true) { return Ok(()) }
    let _free = Free;
    tell(Job { phase: "starting".into(), ..Default::default() });
    let now = ask(&cli, &["serve", "status", "--json"]).await;
    if serve_url(&now, port).is_some() { return Ok(()) }
    // Don't take over an https port that's already serving something else.
    let used = |p: &str| now["TCP"].get(p).is_some();
    let https = ["443", "8443", "10000"].into_iter().find(|p| !used(p)).ok_or("Tailscale Serve is already using its https ports for other things.")?;
    let mut child = command(&cli, &["serve", "--bg", &format!("--https={https}"), &format!("http://127.0.0.1:{port}")]).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().map_err(|e| e.to_string())?;
    let (Some(a), Some(b)) = (child.stdout.take(), child.stderr.take()) else { return Err("Tailscale didn’t start.".into()) };
    let (mut a, mut b) = (BufReader::new(a).lines(), BufReader::new(b).lines());
    let (mut first, mut told) = (None, false);
    let work = async {
        let (mut more_a, mut more_b) = (true, true);
        while more_a || more_b {
            let line = tokio::select! { l = a.next_line(), if more_a => { more_a = matches!(l, Ok(Some(_))); l }, l = b.next_line(), if more_b => { more_b = matches!(l, Ok(Some(_))); l } };
            let Some(l) = line.ok().flatten().map(|l| l.trim().to_string()).filter(|l| !l.is_empty()) else { continue };
            if let Some(i) = l.find("https://login.tailscale.com/") && !told {
                told = true;
                let url = l[i..].split_whitespace().next().unwrap_or("").trim_end_matches(['.', ',', ')']).to_string();
                tell(Job { phase: "needs-approval".into(), enable_url: Some(url), error: None });
            }
            first.get_or_insert(l);
        }
        let _ = child.wait().await;
    };
    let _ = tokio::time::timeout(Duration::from_secs(10 * 60), work).await;
    if state(port).await.serve_url.is_some() { return Ok(()) }
    Err(first.unwrap_or_else(|| "Tailscale stopped.".into()).chars().take(200).collect())
}

pub async fn disable(port: u16) -> Result<(), String> {
    let cli = cli().ok_or("Tailscale is not installed.")?;
    let Some(url) = serve_url(&ask(&cli, &["serve", "status", "--json"]).await, port) else { return Ok(()) };
    let https = url.rsplit_once(':').map(|(_, p)| p).filter(|p| p.bytes().all(|b| b.is_ascii_digit())).unwrap_or("443").to_string();
    let (ok, out, err) = run(&cli, &["serve", &format!("--https={https}"), "off"]).await;
    if ok { Ok(()) } else { Err(if err.trim().is_empty() { out } else { err }.trim().chars().take(200).collect()) }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn finds_only_the_link_that_leads_to_ghost() {
        let s = json!({"Web": {"other.ts.net:443": {"Handlers": {"/": {"Proxy": "http://127.0.0.1:8080"}}}, "pc.ts.net:8443": {"Handlers": {"/": {"Proxy": "http://127.0.0.1:3000"}}}}});
        assert_eq!(serve_url(&s, 3000).as_deref(), Some("https://pc.ts.net:8443"));
        assert_eq!(serve_url(&s, 300), None);
        let s = json!({"Web": {"pc.ts.net:443": {"Handlers": {"/": {"Proxy": "http://localhost:3000/"}}}}});
        assert_eq!(serve_url(&s, 3000).as_deref(), Some("https://pc.ts.net"));
        assert_eq!(serve_url(&Value::Null, 3000), None);
    }
}
