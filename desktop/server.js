// NeonJump 1.0.4 — signaling server.
// Runs inside the desktop app on the PC being controlled. It only introduces
// the two devices to each other; the screen video then flows directly between
// them over WebRTC (encrypted).
const express = require('express');
const { WebSocketServer } = require('ws');
const http = require('http');
const path = require('path');
const crypto = require('crypto');

const MAX_FAILS = 5;                    // wrong PINs allowed per device...
const LOCKOUT_MS = 15 * 60 * 1000;      // ...before it is locked out for 15 minutes
const MIN_PIN_LENGTH = 6;

function hashPin(pin) {
  return crypto.createHash('sha256').update(String(pin || '')).digest();
}

function safeSend(ws, payload) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(payload));
}

// Message fields come straight from the network: accept only real strings.
function str(v) {
  return typeof v === 'string' ? v : '';
}

function clientAddress(req) {
  return String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
}

function isLoopback(addr) {
  return addr === '127.0.0.1' || addr === '::1';
}

/**
 * @param {object} opts
 * @param {number} [opts.port=3000]
 * @param {string} [opts.hostToken] secret that must accompany host-join. When
 *   omitted (stand-alone `node server.js`), only connections from this same
 *   computer may host.
 */
function startServer(opts = {}) {
  const { port = 3000, hostToken = null } = typeof opts === 'number' ? { port: opts } : opts;

  return new Promise((resolve) => {
    const app = express();
    app.disable('x-powered-by');
    app.use(express.static(path.join(__dirname, 'public')));
    const server = http.createServer(app);
    const wss = new WebSocketServer({ server, maxPayload: 1024 * 1024 });
    wss.on('error', () => {}); // ws repeats the server's errors here; server.on('error') below handles them

    const rooms = new Map();          // roomId -> { host, pinHash, viewer }
    const failures = new Map();       // ip -> { count, lockedUntil }

    function lockState(ip) {
      const f = failures.get(ip);
      if (!f) return { locked: false };
      if (f.lockedUntil && Date.now() < f.lockedUntil) {
        return { locked: true, minutes: Math.ceil((f.lockedUntil - Date.now()) / 60000) };
      }
      if (f.lockedUntil) failures.delete(ip); // lockout expired
      return { locked: false };
    }

    function recordFailure(ip) {
      const f = failures.get(ip) || { count: 0, lockedUntil: 0 };
      f.count += 1;
      if (f.count >= MAX_FAILS) { f.lockedUntil = Date.now() + LOCKOUT_MS; f.count = 0; }
      failures.set(ip, f);
      return f;
    }

    // Heartbeat: every 5 s ask each device "are you there?". A device that doesn't
    // answer twice in a row (Mac went to sleep, Wi-Fi dropped) is disconnected, so
    // the PC finds out within ~15 s instead of minutes.
    const heartbeat = setInterval(() => {
      for (const client of wss.clients) {
        if (client.missedPongs >= 2) { client.terminate(); continue; }
        client.missedPongs = (client.missedPongs || 0) + 1;
        try { client.ping(); } catch {}
      }
    }, 5000);
    wss.on('close', () => clearInterval(heartbeat));
    server.on('close', () => clearInterval(heartbeat));

    wss.on('connection', (ws, req) => {
      const ip = clientAddress(req);
      ws.missedPongs = 0;
      ws.on('pong', () => { ws.missedPongs = 0; });
      // A frame that breaks the WebSocket rules (bad text, too big, unmasked...)
      // ends up here; ws closes that connection itself, the server keeps going.
      ws.on('error', (err) => console.error('Dropped a bad connection:', err.message));

      const onMessage = (raw) => {
        let data;
        try { data = JSON.parse(raw); } catch { return; }
        if (!data || typeof data !== 'object') return;

        if (data.type === 'host-join') {
          const given = Buffer.from(str(data.token));
          const tokenOk = hostToken
            ? given.length === Buffer.byteLength(hostToken) && crypto.timingSafeEqual(given, Buffer.from(hostToken))
            : isLoopback(ip);
          if (!tokenOk) {
            return safeSend(ws, { type: 'auth-error', message: 'Only the NeonJump app on this PC can share its screen.' });
          }
          const room = str(data.room).trim();
          const pin = str(data.pin).trim();
          if (!room || !pin) {
            return safeSend(ws, { type: 'auth-error', message: 'Machine ID and PIN are required.' });
          }
          if (pin.length < MIN_PIN_LENGTH || pin === '4242') {
            return safeSend(ws, { type: 'auth-error', message: `Choose a PIN of at least ${MIN_PIN_LENGTH} characters.` });
          }
          const old = rooms.get(room);
          if (old && old.host !== ws) {
            safeSend(old.viewer, { type: 'host-disconnected' });
            if (old.host) { old.host.room = null; safeSend(old.host, { type: 'auth-error', message: 'Hosting was taken over by another window.' }); }
          }
          ws.role = 'host';
          ws.room = room;
          ws.authenticated = true;
          rooms.set(room, { host: ws, pinHash: hashPin(pin), viewer: null });
          return safeSend(ws, { type: 'host-ready', room });
        }

        if (data.type === 'viewer-join') {
          const lock = lockState(ip);
          if (lock.locked) {
            return safeSend(ws, { type: 'auth-error', message: `Too many wrong PINs. Try again in ${lock.minutes} min.` });
          }
          const room = rooms.get(str(data.room).trim());
          if (!room) {
            return safeSend(ws, { type: 'auth-error', code: 'not-found', message: 'PC not found. Check the Machine ID, and that NeonJump is sharing on the PC.' });
          }
          if (!crypto.timingSafeEqual(room.pinHash, hashPin(str(data.pin).trim()))) {
            const f = recordFailure(ip);
            const msg = f.lockedUntil
              ? 'Too many wrong PINs. Locked for 15 min.'
              : `Wrong PIN (${MAX_FAILS - f.count} tries left).`;
            return safeSend(ws, { type: 'auth-error', message: msg });
          }
          failures.delete(ip);

          // Only one viewer at a time: the newest one wins.
          if (room.viewer && room.viewer !== ws) {
            safeSend(room.viewer, { type: 'kicked', message: 'Another device connected to this PC.' });
            room.viewer.authenticated = false;
            room.viewer.room = null;
            try { room.viewer.close(); } catch {}
          }

          ws.role = 'viewer';
          ws.room = str(data.room).trim();
          ws.authenticated = true;
          room.viewer = ws;

          safeSend(ws, { type: 'auth-ok' });
          safeSend(room.host, { type: 'viewer-ready' });
          return;
        }

        // Everything else is WebRTC set-up, relayed between the two sides.
        if (!ws.authenticated || !ws.room) return;
        if (!['offer', 'answer', 'ice'].includes(data.type)) return;
        const room = rooms.get(ws.room);
        if (!room) return;
        if (ws.role === 'host' && room.host !== ws) return;
        if (ws.role === 'viewer' && room.viewer !== ws) return;
        const target = ws.role === 'host' ? room.viewer : room.host;
        safeSend(target, data);
      };

      // A malformed message must never stop the server: ignore it and carry on.
      ws.on('message', (raw) => {
        try { onMessage(raw); } catch (err) { console.error('Ignored a bad message:', err.message); }
      });

      ws.on('close', () => {
        if (!ws.room || !rooms.has(ws.room)) return;
        const room = rooms.get(ws.room);
        if (ws.role === 'host' && room.host === ws) {
          safeSend(room.viewer, { type: 'host-disconnected' });
          rooms.delete(ws.room);
        } else if (ws.role === 'viewer' && room.viewer === ws) {
          room.viewer = null;
          safeSend(room.host, { type: 'viewer-disconnected' });
        }
      });
    });

    server.on('error', (err) => {
      // Only stop the heartbeat if the server never started; a later error
      // (e.g. too many connections at once) doesn't stop it serving.
      if (!server.listening) clearInterval(heartbeat);
      if (err.code === 'EADDRINUSE') {
        console.log(`Port ${port} already in use.`);
      } else {
        console.error('Server error:', err);
      }
      resolve(null);
    });

    server.listen(port, '0.0.0.0', () => {
      console.log(`NeonJump signaling server live on http://0.0.0.0:${port}`);
      resolve(server);
    });
  });
}

if (require.main === module) {
  startServer({ port: Number(process.env.PORT) || 3000 }).then((server) => {
    if (!server) process.exitCode = 1; // could not start (e.g. port already in use)
  });
}

module.exports = { startServer, MIN_PIN_LENGTH };
