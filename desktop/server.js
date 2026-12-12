// Ghost: signaling server.
//
// Runs inside the Ghost app on the PC being controlled. It serves the Ghost
// viewer web app, answers "is this PC online?" questions, checks PINs, and
// introduces a viewer to this PC's streaming engine. The screen itself then
// flows directly between the two devices over WebRTC (encrypted end to end),
// never through this server.
'use strict';

const express = require('express');
const { WebSocketServer } = require('ws');
const http = require('http');
const path = require('path');
const crypto = require('crypto');

const MAX_FAILS = 5;                    // wrong PINs allowed per device...
const LOCKOUT_MS = 15 * 60 * 1000;      // ...before it is locked out for 15 minutes
const GLOBAL_MAX_FAILS = 25;            // wrong PINs from everyone together...
const GLOBAL_WINDOW_MS = 15 * 60 * 1000; // ...per 15 minutes before all PIN checks pause
const GLOBAL_PAUSE_MS = 5 * 60 * 1000;
const HEARTBEAT_MS = 5000;
const SIGNAL_TYPES = new Set(['offer', 'answer', 'ice']);

function safeSend(ws, payload) {
  if (ws && ws.readyState === 1) {
    try { ws.send(JSON.stringify(payload)); } catch { /* socket closing */ }
  }
}

function isLoopback(addr) {
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

// The real address of a device. Connections that arrive through Tailscale's
// secure link come from this PC itself, so trust the forwarded address only then.
function clientAddress(req) {
  const direct = String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  if (isLoopback(direct)) {
    const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    if (fwd) return fwd.replace(/^::ffff:/, '');
  }
  return direct;
}

function cleanDevice(d) {
  const o = d && typeof d === 'object' ? d : {};
  const str = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, n);
  return {
    name: str(o.name, 40) || 'A device',
    kind: str(o.kind, 16) || 'other',
    browser: str(o.browser, 24)
  };
}

/**
 * @param {object} opts
 * @param {number} opts.port
 * @param {string} opts.hostToken   secret the streaming engine must present to act as host
 * @param {(pin: string) => Promise<boolean>} opts.verifyPin
 * @param {() => object} opts.getInfo  { name, version, platform }
 * @param {(event: object) => void} [opts.onEvent]  viewer connected/left notifications
 * @param {string} [opts.publicDir]
 * @param {(msg: string) => void} [opts.log]
 */
function startServer(opts) {
  const {
    port = 3000,
    hostToken,
    verifyPin,
    getInfo = () => ({}),
    onEvent = () => {},
    publicDir = path.join(__dirname, 'public'),
    log = (m) => console.log(m)
  } = opts;
  if (!hostToken) throw new Error('hostToken is required');

  return new Promise((resolve) => {
    const app = express();
    app.disable('x-powered-by');

    // Always fetch fresh copies so an updated PC app updates every viewer.
    app.use((req, res, next) => {
      res.set('Cache-Control', 'no-cache');
      res.set('X-Content-Type-Options', 'nosniff');
      res.set('Referrer-Policy', 'no-referrer');
      next();
    });

    let host = null;            // the streaming engine's socket
    let viewer = null;          // the one connected viewer
    let sessionSeq = 0;

    function infoPayload() {
      const i = getInfo() || {};
      return {
        app: 'ghost',
        version: i.version || '',
        name: i.name || 'PC',
        platform: i.platform || process.platform,
        sharing: !!(host && host.readyState === 1),
        busy: !!(viewer && viewer.readyState === 1)
      };
    }

    // "Is this PC online?" for the computer list. Readable from any page, and
    // shows only what the viewer page served here already shows.
    app.get('/api/info', (req, res) => {
      res.set('Access-Control-Allow-Origin', '*');
      res.json(infoPayload());
    });

    app.use(express.static(publicDir, { extensions: ['html'], index: 'index.html' }));

    const server = http.createServer(app);
    const wss = new WebSocketServer({ server, maxPayload: 2 * 1024 * 1024 });

    const failures = new Map();     // ip -> { count, lockedUntil }
    let globalFails = [];           // timestamps of recent wrong PINs (any device)
    let globalPauseUntil = 0;

    function lockState(ip) {
      const now = Date.now();
      if (now < globalPauseUntil) {
        return { locked: true, minutes: Math.ceil((globalPauseUntil - now) / 60000) };
      }
      const f = failures.get(ip);
      if (!f) return { locked: false };
      if (f.lockedUntil && now < f.lockedUntil) {
        return { locked: true, minutes: Math.ceil((f.lockedUntil - now) / 60000) };
      }
      if (f.lockedUntil) failures.delete(ip); // lockout expired
      return { locked: false };
    }

    function recordFailure(ip) {
      const now = Date.now();
      const f = failures.get(ip) || { count: 0, lockedUntil: 0 };
      f.count += 1;
      if (f.count >= MAX_FAILS) { f.lockedUntil = now + LOCKOUT_MS; f.count = 0; }
      failures.set(ip, f);
      globalFails = globalFails.filter((t) => now - t < GLOBAL_WINDOW_MS);
      globalFails.push(now);
      if (globalFails.length >= GLOBAL_MAX_FAILS) {
        globalPauseUntil = now + GLOBAL_PAUSE_MS;
        globalFails = [];
        log('Many wrong PINs from several devices: pausing PIN checks for 5 minutes');
      }
      return f;
    }

    // Heartbeat: every 5 s ask each device "are you there?". A device that doesn't
    // answer twice in a row (laptop went to sleep, Wi-Fi dropped) is disconnected,
    // so the PC finds out within ~15 s instead of minutes.
    const heartbeat = setInterval(() => {
      for (const client of wss.clients) {
        if (client.missedPongs >= 2) { client.terminate(); continue; }
        client.missedPongs = (client.missedPongs || 0) + 1;
        try { client.ping(); } catch { /* ignore */ }
      }
    }, HEARTBEAT_MS);
    wss.on('close', () => clearInterval(heartbeat));
    server.on('close', () => clearInterval(heartbeat));

    function dropViewer(ws, reason, message) {
      if (!ws) return;
      if (reason) safeSend(ws, { type: 'kicked', reason, message });
      ws.role = null;
      ws.authenticated = false;
      if (viewer === ws) {
        viewer = null;
        safeSend(host, { type: 'viewer-left', sessionId: ws.sessionId });
        onEvent({ type: 'viewer-left', sessionId: ws.sessionId });
      }
      setTimeout(() => { try { ws.close(); } catch { /* ignore */ } }, 50);
    }

    wss.on('connection', (ws, req) => {
      const ip = clientAddress(req);
      ws.missedPongs = 0;
      ws.on('pong', () => { ws.missedPongs = 0; });
      ws.on('error', () => {});

      ws.on('message', async (raw) => {
        let data;
        try { data = JSON.parse(raw); } catch { return; }
        if (!data || typeof data !== 'object' || typeof data.type !== 'string') return;

        // ----- status probe from a computer list -----
        if (data.type === 'hello') {
          return safeSend(ws, { type: 'hello', ...infoPayload() });
        }

        // ----- the streaming engine on this PC -----
        if (data.type === 'host-join') {
          const tokenOk = typeof data.token === 'string' && data.token.length === hostToken.length &&
            crypto.timingSafeEqual(Buffer.from(data.token), Buffer.from(hostToken));
          if (!tokenOk || !isLoopback(String(req.socket.remoteAddress || ''))) {
            return safeSend(ws, { type: 'auth-error', code: 'not-host', message: 'Only the Ghost app on this PC can share its screen.' });
          }
          if (host && host !== ws) {
            safeSend(host, { type: 'replaced' });
            try { host.close(); } catch { /* ignore */ }
          }
          host = ws;
          ws.role = 'host';
          safeSend(ws, { type: 'host-ready' });
          return;
        }

        if (ws.role === 'host' && ws === host) {
          if (data.type === 'kick-viewer') {
            if (viewer) dropViewer(viewer, 'host', data.message || 'The PC ended this session.');
            return;
          }
          if (SIGNAL_TYPES.has(data.type) && viewer && data.sessionId === viewer.sessionId) {
            safeSend(viewer, data);
          }
          return;
        }

        // ----- a device that wants to connect -----
        if (data.type === 'viewer-join') {
          if (ws.authenticated) return;
          // A page from NeonJump (Ghost's old name) that was left open: it can't drive Ghost, so ask for a reload.
          if (!data.device && 'room' in data) {
            return safeSend(ws, { type: 'auth-error', code: 'outdated', message: 'This PC now runs Ghost, the new version of NeonJump. Reload this page to get the new viewer.' });
          }
          const lock = lockState(ip);
          if (lock.locked) {
            return safeSend(ws, { type: 'auth-error', code: 'locked', minutes: lock.minutes, message: `Too many wrong PINs. Try again in ${lock.minutes} min.` });
          }
          const pin = String(data.pin || '').trim();
          if (!pin) {
            return safeSend(ws, { type: 'auth-error', code: 'pin-required', message: 'Enter the PIN for this PC.' });
          }
          let ok = false;
          try { ok = await verifyPin(pin); } catch { ok = false; }
          if (ws.readyState !== 1) return;
          if (!ok) {
            const f = recordFailure(ip);
            const left = MAX_FAILS - f.count;
            const message = f.lockedUntil && Date.now() < f.lockedUntil
              ? 'Too many wrong PINs. Locked for 15 min.'
              : `Wrong PIN. ${left} ${left === 1 ? 'try' : 'tries'} left.`;
            return safeSend(ws, { type: 'auth-error', code: f.lockedUntil ? 'locked' : 'bad-pin', triesLeft: left, message });
          }
          failures.delete(ip);

          if (!host || host.readyState !== 1) {
            return safeSend(ws, { type: 'auth-error', code: 'not-sharing', message: 'Ghost is running on this PC, but sharing is paused.' });
          }

          // One viewer at a time: the newest device takes over.
          if (viewer && viewer !== ws) {
            const taker = cleanDevice(data.device).name;
            dropViewer(viewer, 'replaced', `${taker} took over this PC.`);
          }

          ws.role = 'viewer';
          ws.authenticated = true;
          ws.sessionId = `${Date.now().toString(36)}-${++sessionSeq}`;
          ws.device = { ...cleanDevice(data.device), address: ip };
          ws.prefs = data.prefs && typeof data.prefs === 'object' ? {
            quality: String(data.prefs.quality || '').slice(0, 16),
            sound: data.prefs.sound !== false,
            codec: String(data.prefs.codec || '').slice(0, 8)
          } : {};
          viewer = ws;

          const info = infoPayload();
          safeSend(ws, { type: 'auth-ok', sessionId: ws.sessionId, name: info.name, version: info.version, platform: info.platform, update: (getInfo() || {}).update || null, macs: (getInfo() || {}).macs || [] });
          safeSend(host, { type: 'viewer-ready', sessionId: ws.sessionId, device: ws.device, prefs: ws.prefs });
          onEvent({ type: 'viewer-joined', sessionId: ws.sessionId, device: ws.device });
          return;
        }

        // ----- the signed-in device asks this PC to install a waiting update -----
        if (data.type === 'update-now' && ws.role === 'viewer' && ws.authenticated && ws === viewer) {
          onEvent({ type: 'update-now', sessionId: ws.sessionId });
          return;
        }

        // ----- the signed-in device asks this PC to wake another computer on its network -----
        if (data.type === 'wake' && ws.role === 'viewer' && ws.authenticated && ws === viewer) {
          const mac = String(data.mac || '').replace(/[^0-9a-f]/gi, '').toLowerCase();
          const now = Date.now();
          // At most one wake-up every 3 seconds.
          if (mac.length === 12 && now - (ws.lastWake || 0) > 3000) {
            ws.lastWake = now;
            onEvent({ type: 'wake', sessionId: ws.sessionId, mac });
            safeSend(ws, { type: 'wake-sent', mac });
          }
          return;
        }

        // ----- WebRTC set-up from the viewer, relayed to the engine -----
        if (ws.role === 'viewer' && ws.authenticated && ws === viewer && SIGNAL_TYPES.has(data.type)) {
          safeSend(host, { ...data, sessionId: ws.sessionId });
        }
      });

      ws.on('close', () => {
        if (ws === host) {
          host = null;
          // The engine stopped (sharing paused or the app is restarting): the viewer
          // reconnects by itself once sharing is back.
          if (viewer) {
            const v = viewer;
            safeSend(v, { type: 'host-left' });
            dropViewer(v, null);
          }
        } else if (ws === viewer) {
          viewer = null;
          safeSend(host, { type: 'viewer-left', sessionId: ws.sessionId });
          onEvent({ type: 'viewer-left', sessionId: ws.sessionId });
        }
      });
    });

    server.on('error', (err) => {
      log(err.code === 'EADDRINUSE' ? `Port ${port} is already in use.` : `Server error: ${err.message}`);
      resolve({ server: null, error: err.code || err.message });
    });

    server.listen(port, '0.0.0.0', () => {
      log(`Ghost server listening on port ${port}`);
      resolve({
        server,
        error: null,
        info: infoPayload,
        kickViewer(message, reason) { if (viewer) dropViewer(viewer, reason || 'host', message || 'The PC ended this session.'); }
      });
    });
  });
}

module.exports = { startServer };
