// Ghost: optional Tailscale helpers.
// Finds this computer's Tailscale name, and can turn on a "secure link" with
// `tailscale serve`: an https:// address (with a real certificate) that only
// your own Tailscale devices can open. Browsers allow more on https pages:
// automatic clipboard sync and keeping a phone's screen awake.
'use strict';

const { execFile, spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

function findCli() {
  const list = [];
  if (process.platform === 'win32') {
    for (const base of [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], 'C:\\Program Files']) {
      if (base) list.push(path.join(base, 'Tailscale', 'tailscale.exe'));
    }
  } else if (process.platform === 'darwin') {
    list.push('/Applications/Tailscale.app/Contents/MacOS/Tailscale', '/usr/local/bin/tailscale', '/opt/homebrew/bin/tailscale');
  } else {
    list.push('/usr/bin/tailscale', '/usr/local/bin/tailscale', '/usr/sbin/tailscale');
  }
  return list.find((p) => { try { return fs.statSync(p).isFile(); } catch { return false; } }) || null;
}

// On a Mac, Tailscale's program is its window and its command line in one. Started by another
// app it opens the window, unless told to be the command line.
const CLI_ENV = { ...process.env, TAILSCALE_BE_CLI: '1' };

function run(cli, args, timeout = 8000) {
  return new Promise((resolve) => {
    execFile(cli, args, { env: CLI_ENV, timeout, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({ ok: !err, code: err ? err.code : 0, stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

function parseJson(text) { try { return JSON.parse(text); } catch { return null; } }

// The https address that already forwards to Ghost, if any.
function findServeUrl(serveStatus, port) {
  const web = serveStatus && serveStatus.Web;
  if (!web || typeof web !== 'object') return null;
  const target = new RegExp(`^https?://(127\\.0\\.0\\.1|localhost|\\[::1\\]):${port}/?$`, 'i');
  for (const [hostPort, cfg] of Object.entries(web)) {
    const root = cfg && cfg.Handlers && cfg.Handlers['/'];
    if (root && typeof root.Proxy === 'string' && target.test(root.Proxy)) {
      const [hostName, p] = hostPort.split(':');
      return p && p !== '443' ? `https://${hostName}:${p}` : `https://${hostName}`;
    }
  }
  return null;
}

function httpsPortsInUse(serveStatus) {
  const tcp = (serveStatus && serveStatus.TCP) || {};
  return new Set(Object.keys(tcp).map(Number));
}

async function getState(port) {
  const cli = findCli();
  if (!cli) return { installed: false };
  const st = await run(cli, ['status', '--json']);
  const status = parseJson(st.stdout) || {};
  const self = status.Self || {};
  const running = status.BackendState === 'Running';
  const dnsName = String(self.DNSName || '').replace(/\.$/, '');
  const ips = Array.isArray(self.TailscaleIPs) ? self.TailscaleIPs.filter((ip) => /^\d+\.\d+\.\d+\.\d+$/.test(ip)) : [];
  let serveUrl = null;
  if (running) {
    const ss = await run(cli, ['serve', 'status', '--json']);
    serveUrl = findServeUrl(parseJson(ss.stdout), port);
  }
  return { installed: true, running, state: status.BackendState || 'Unknown', dnsName, ips, serveUrl };
}

let serveJob = null;

/**
 * Turn the secure link on. Calls onUpdate({ phase, url?, enableUrl?, error? }).
 * Tailscale may first ask the tailnet owner to allow HTTPS in the browser; the
 * command then waits until that's done.
 */
async function enableServe(port, onUpdate) {
  const cli = findCli();
  if (!cli) return onUpdate({ phase: 'error', error: 'Tailscale is not installed on this computer.' });
  if (serveJob) return onUpdate({ phase: 'waiting', enableUrl: serveJob.enableUrl || null });

  const ss = await run(cli, ['serve', 'status', '--json']);
  const status = parseJson(ss.stdout) || {};
  const existing = findServeUrl(status, port);
  if (existing) return onUpdate({ phase: 'on', url: existing });
  // Don't take over an https port that's already serving something else.
  const used = httpsPortsInUse(status);
  const httpsPort = [443, 8443, 10000].find((p) => !used.has(p));
  if (!httpsPort) return onUpdate({ phase: 'error', error: 'Tailscale Serve is already using its https ports for other things.' });

  const args = ['serve', '--bg', `--https=${httpsPort}`, `http://127.0.0.1:${port}`];
  const child = spawn(cli, args, { env: CLI_ENV, windowsHide: true });
  serveJob = { child, enableUrl: null, output: '' };
  const killTimer = setTimeout(() => { try { child.kill(); } catch { /* ignore */ } }, 10 * 60 * 1000);
  const onData = (buf) => {
    serveJob.output += String(buf);
    const m = serveJob.output.match(/https:\/\/login\.tailscale\.com\/\S+/);
    if (m && !serveJob.enableUrl) {
      serveJob.enableUrl = m[0].replace(/[.,)]+$/, '');
      onUpdate({ phase: 'needs-approval', enableUrl: serveJob.enableUrl });
    }
  };
  child.stdout.on('data', onData);
  child.stderr.on('data', onData);
  child.on('error', (err) => {
    clearTimeout(killTimer);
    serveJob = null;
    onUpdate({ phase: 'error', error: err.message });
  });
  child.on('close', async (code) => {
    clearTimeout(killTimer);
    const out = serveJob ? serveJob.output : '';
    serveJob = null;
    const after = await getState(port);
    if (after.serveUrl) return onUpdate({ phase: 'on', url: after.serveUrl });
    const firstLine = out.split('\n').map((l) => l.trim()).find(Boolean) || `Tailscale stopped (code ${code}).`;
    onUpdate({ phase: 'error', error: firstLine.slice(0, 200) });
  });
  onUpdate({ phase: 'starting' });
}

async function disableServe(port) {
  const cli = findCli();
  if (!cli) return { ok: false, error: 'Tailscale is not installed.' };
  const ss = await run(cli, ['serve', 'status', '--json']);
  const url = findServeUrl(parseJson(ss.stdout), port);
  if (!url) return { ok: true };
  const p = (url.match(/:(\d+)$/) || [])[1] || '443';
  const res = await run(cli, ['serve', `--https=${p}`, 'off']);
  return res.ok ? { ok: true } : { ok: false, error: (res.stderr || res.stdout).trim().slice(0, 200) };
}

module.exports = { getState, enableServe, disableServe, findServeUrl };
