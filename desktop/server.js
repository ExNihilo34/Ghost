// Ghost: signaling server.
//
// Runs inside the Ghost app on the computer being controlled. It serves the viewer web
// app, answers "is this computer online?", checks PINs, and introduces a viewer to this
// computer's streaming engine. The screen itself then flows directly between the two
// devices over WebRTC (encrypted end to end), never through this server.
'use strict';

const { WebSocketServer } = require('ws');
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const { createGuard, LIMITS } = require('./guard');
const { createStatic, COMMON_HEADERS } = require('./static');

const HEARTBEAT_MS = 5000;
const SIGN_IN_MS = 3 * 60 * 1000;     // a connection that hasn't signed in by then is closed
const MAX_STRANGERS = 64;             // connections that haven't signed in: from everyone...
const MAX_STRANGERS_PER_DEVICE = 12;  // ...and from one device
const MAX_MESSAGE = 256 * 1024;       // the largest set-up message is a few KB
const WAKE_EVERY_MS = 3000;
const SIGNAL_TYPES = new Set(['offer', 'answer', 'ice']);

function safeSend(ws, payload) {
  if (ws && ws.readyState === 1) {
    try { ws.send(JSON.stringify(payload)); } catch { /* socket closing */ }
  }
}

const plainAddress = (a) => String(a || '').trim().replace(/^::ffff:/, '');
const isLoopback = (a) => a === '127.0.0.1' || a === '::1';

// The real address of a device. Connections that arrive through Tailscale's secure link
// come from this computer itself, so trust the forwarded address only then. Tailscale puts
// the address it saw itself last; anything before that is only what the device claims.
function clientAddress(req) {
  const direct = plainAddress(req.socket.remoteAddress);
  if (!isLoopback(direct)) return direct;
  return plainAddress(String(req.headers['x-forwarded-for'] || '').split(',').pop()) || direct;
}

const cleanText = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, max);

function cleanDevice(d) {
  const o = d && typeof d === 'object' ? d : {};
  return { name: cleanText(o.name, 40) || 'A device', kind: cleanText(o.kind, 16) || 'other', browser: cleanText(o.browser, 24) };
}

function cleanPrefs(p) {
  const o = p && typeof p === 'object' ? p : {};
  return { quality: cleanText(o.quality, 16), sound: o.sound !== false, codec: cleanText(o.codec, 8) };
}

function sameSecret(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/**
 * @param {object} opts
 * @param {number} opts.port
 * @param {string} opts.hostToken   secret the streaming engine must present to act as host
 * @param {(pin: string) => Promise<boolean>} opts.verifyPin
 * @param {() => object} opts.getInfo  { name, version, platform, update, macs }
 * @param {(event: object) => void} [opts.onEvent]  viewer-joined, viewer-left, update-now, wake, pin-locked, pin-paused
 * @param {string} [opts.publicDir]
 * @param {(msg: string) => void} [opts.log]
 * @param {object} [opts.limits]  shorter times for the tests
 */
function startServer(opts) {
  const {
    port = 3000,
    hostToken,
    verifyPin,
    getInfo = () => ({}),
    onEvent = () => {},
    publicDir = path.join(__dirname, 'public'),
    log = (m) => console.log(m),
    limits = {}
  } = opts;
  if (!hostToken) throw new Error('hostToken is required');

  let host = null;            // the streaming engine's socket
  let viewer = null;          // the one connected viewer
  let sessionSeq = 0;

  const guard = createGuard({
    verify: verifyPin,
    limits: limits.guard,
    onAlarm: ({ type, address }) => {
      log(type === 'locked' ? `Too many wrong PINs from ${address}: locked out for 15 minutes` : 'Many wrong PINs from several devices: pausing PIN checks for 5 minutes');
      onEvent({ type: type === 'locked' ? 'pin-locked' : 'pin-paused', address });
    }
  });

  const isOpen = (ws) => !!ws && ws.readyState === 1;

  // What the computer list shows. Readable by any page, so nothing private goes in here.
  function publicInfo() {
    const i = getInfo() || {};
    return {
      app: 'ghost',
      version: i.version || '',
      name: i.name || 'PC',
      platform: i.platform || process.platform,
      sharing: isOpen(host),
      busy: isOpen(viewer)
    };
  }

  // ---------- pages ----------
  const serveFile = createStatic(publicDir);
  const server = http.createServer((req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { ...COMMON_HEADERS, Allow: 'GET, HEAD' });
      res.end();
      return;
    }
    if (req.url.split('?')[0] === '/api/info') {
      res.writeHead(200, { ...COMMON_HEADERS, 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json; charset=utf-8' });
      res.end(req.method === 'HEAD' ? undefined : JSON.stringify(publicInfo()));
      return;
    }
    if (serveFile(req, res)) return;
    res.writeHead(404, { ...COMMON_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
  });
  server.headersTimeout = 10000;
  server.requestTimeout = 15000;

  // ---------- sockets ----------
  const wss = new WebSocketServer({ server, maxPayload: MAX_MESSAGE });

  // Every 5 s ask each device "are you there?". One that doesn't answer twice in a row
  // (laptop went to sleep, Wi-Fi dropped) is disconnected, so this computer finds out
  // within about 15 s instead of minutes.
  const heartbeat = setInterval(() => {
    for (const client of wss.clients) {
      if (client.missedPongs >= 2) { client.terminate(); continue; }
      client.missedPongs += 1;
      try { client.ping(); } catch { /* closing */ }
    }
  }, HEARTBEAT_MS);
  server.on('close', () => clearInterval(heartbeat));

  // Forgets the current viewer. Returns it, or null when there was none.
  function clearViewer() {
    const ws = viewer;
    if (!ws) return null;
    viewer = null;
    ws.role = null;
    safeSend(host, { type: 'viewer-left', sessionId: ws.sessionId });
    onEvent({ type: 'viewer-left', sessionId: ws.sessionId });
    return ws;
  }

  function dropViewer(lastWords) {
    const ws = clearViewer();
    if (!ws) return;
    safeSend(ws, lastWords);
    ws.close();
  }
  const kickViewer = (message, reason) => dropViewer({ type: 'kicked', reason: reason || 'host', message: message || 'That computer ended this session.' });

  function hostJoin(ws, data) {
    // Checked against the real socket, never a forwarded address.
    if (!sameSecret(data.token, hostToken) || !isLoopback(ws.directAddress)) {
      safeSend(ws, { type: 'auth-error', code: 'not-host', message: 'Only the Ghost app on this computer can share its screen.' });
      return;
    }
    if (host) {
      const old = host;
      host = null;
      dropViewer({ type: 'host-left' });
      safeSend(old, { type: 'replaced' });
      old.close();
    }
    host = ws;
    ws.role = 'host';
    clearTimeout(ws.signInTimer);
    safeSend(ws, { type: 'host-ready' });
  }

  async function viewerJoin(ws, data) {
    const refuse = (code, message, more) => safeSend(ws, { type: 'auth-error', code, message, ...more });
    if (ws.role) return;
    // A page from NeonJump (Ghost's old name) that was left open can't drive Ghost.
    if (!data.device && 'room' in data) {
      refuse('outdated', 'This PC now runs Ghost, the new version of NeonJump. Reload this page to get the new viewer.');
      return;
    }
    const wait = guard.lockedFor(ws.address);
    if (wait) { refuse('locked', `Too many wrong PINs. Try again in ${wait} min.`, { minutes: wait }); return; }
    const pin = String(data.pin || '').trim().slice(0, 200);
    if (!pin) { refuse('pin-required', 'Enter the PIN for this computer.'); return; }

    const res = await guard.try(ws.address, pin);
    if (!res.ok) {
      if (res.code === 'busy') refuse('busy', 'Too many tries at once. Wait a moment and try again.');
      else if (res.code === 'locked') refuse('locked', `Too many wrong PINs. Try again in ${res.minutes} min.`, { minutes: res.minutes, triesLeft: 0 });
      else refuse('bad-pin', `Wrong PIN. ${res.left} ${res.left === 1 ? 'try' : 'tries'} left.`, { triesLeft: res.left });
      return;
    }
    if (!isOpen(ws) || ws.role) return;
    if (!isOpen(host)) { refuse('not-sharing', 'Ghost is running on this computer, but sharing is paused.'); return; }

    // One viewer at a time: the newest device takes over.
    const device = cleanDevice(data.device);
    if (viewer) kickViewer(`${device.name} took over this computer.`, 'replaced');

    clearTimeout(ws.signInTimer);
    ws.role = 'viewer';
    ws.sessionId = `${Date.now().toString(36)}-${++sessionSeq}`;
    viewer = ws;
    const info = getInfo() || {};
    const pub = publicInfo();
    device.address = ws.address;
    safeSend(ws, { type: 'auth-ok', sessionId: ws.sessionId, name: pub.name, version: pub.version, platform: pub.platform, update: info.update || null, macs: info.macs || [] });
    safeSend(host, { type: 'viewer-ready', sessionId: ws.sessionId, device, prefs: cleanPrefs(data.prefs) });
    onEvent({ type: 'viewer-joined', sessionId: ws.sessionId, device });
  }

  function fromHost(data) {
    if (data.type === 'kick-viewer') kickViewer(data.message, data.reason === 'no-picture' ? data.reason : undefined);
    else if (SIGNAL_TYPES.has(data.type) && viewer && data.sessionId === viewer.sessionId) safeSend(viewer, data);
  }

  function fromViewer(ws, data) {
    if (SIGNAL_TYPES.has(data.type)) {
      safeSend(host, { ...data, sessionId: ws.sessionId });
    } else if (data.type === 'update-now') {
      onEvent({ type: 'update-now', sessionId: ws.sessionId });
    } else if (data.type === 'wake') {
      const mac = String(data.mac || '').replace(/[^0-9a-f]/gi, '').toLowerCase();
      const now = Date.now();
      if (mac.length !== 12 || now - (ws.lastWake || 0) < WAKE_EVERY_MS) return;
      ws.lastWake = now;
      onEvent({ type: 'wake', sessionId: ws.sessionId, mac });
      safeSend(ws, { type: 'wake-sent', mac });
    }
  }

  function onMessage(ws, raw) {
    let data;
    try { data = JSON.parse(raw); } catch { return undefined; }
    if (!data || typeof data !== 'object' || typeof data.type !== 'string') return undefined;
    if (data.type === 'hello') return safeSend(ws, { type: 'hello', ...publicInfo() });
    if (ws === host) return fromHost(data);
    if (ws === viewer) return fromViewer(ws, data);
    if (data.type === 'host-join') return hostJoin(ws, data);
    if (data.type === 'viewer-join') return viewerJoin(ws, data);
    return undefined;
  }

  function tooManyStrangers(address) {
    let all = 0;
    let same = 0;
    for (const c of wss.clients) {
      if (c.role) continue;
      all += 1;
      if (c.address === address) same += 1;
    }
    // The connection being looked at is in the list already.
    return all > (limits.strangers || MAX_STRANGERS) || same > (limits.strangersPerDevice || MAX_STRANGERS_PER_DEVICE);
  }

  wss.on('connection', (ws, req) => {
    ws.directAddress = plainAddress(req.socket.remoteAddress);
    ws.address = clientAddress(req);
    ws.role = null;
    ws.missedPongs = 0;
    ws.on('error', () => { /* 'close' follows */ });
    // The engine on this computer always gets in, however busy it is out there.
    if (ws.address !== ws.directAddress || !isLoopback(ws.directAddress)) {
      if (tooManyStrangers(ws.address)) { ws.close(1013, 'Too many connections'); return; }
    }
    ws.signInTimer = setTimeout(() => ws.close(1000, 'Not signed in'), limits.signInMs || SIGN_IN_MS);
    ws.on('pong', () => { ws.missedPongs = 0; });
    ws.on('message', (raw) => {
      Promise.resolve(onMessage(ws, raw)).catch((err) => log(`Message failed: ${err.message}`));
    });
    ws.on('close', () => {
      clearTimeout(ws.signInTimer);
      if (ws === host) {
        host = null;
        // The engine stopped (sharing paused or the app is restarting): the viewer
        // reconnects by itself once sharing is back.
        dropViewer({ type: 'host-left' });
      } else if (ws === viewer) clearViewer();
    });
  });

  return new Promise((resolve) => {
    server.on('error', (err) => {
      clearInterval(heartbeat);
      log(err.code === 'EADDRINUSE' ? `Port ${port} is already in use.` : `Server error: ${err.message}`);
      resolve({ server: null, error: err.code || err.message });
    });
    server.listen(port, '0.0.0.0', () => {
      log(`Ghost server listening on port ${server.address().port}`);
      resolve({ server, error: null, info: publicInfo, kickViewer, close: () => { for (const c of wss.clients) c.terminate(); server.close(); } });
    });
  });
}

module.exports = { startServer, clientAddress, PIN_LIMITS: LIMITS };
