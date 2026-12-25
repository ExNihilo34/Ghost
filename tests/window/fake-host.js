// Stands in for Ghost itself, so its window can be opened in every state without sharing anything.
'use strict';
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');

const now = Date.now();
const base = {
  version: '3.0.0', platform: 'win32', canShareSound: true, port: 3000, name: 'Studio PC', hasPin: true,
  prefs: { autoShare: true, startAtLogin: true, keepAwake: true, shareSound: true, clipboardSync: true, notifyOnConnect: false, autoUpdate: true },
  update: { phase: 'up-to-date', checkedAt: now - 25 * 60000, latest: null, error: '', page: '', progress: 0, skipped: null },
  serverError: null, trouble: null, wantSharing: true, sharing: true, locked: false,
  recent: [
    { name: 'iPhone', kind: 'phone', address: '100.90.1.2', at: now - 3 * 3600000, until: now - 3 * 3600000 + 33 * 60000 },
    { name: 'MacBook Air', kind: 'computer', address: '192.168.1.20', at: now - 27 * 3600000, until: now - 27 * 3600000 + 17 * 60000 }
  ],
  session: null, job: null, tailscale: { installed: true, running: true, serveUrl: null },
  addresses: [{ kind: 'tailscale', url: 'http://100.101.102.103:3000' }, { kind: 'lan', url: 'http://192.168.1.5:3000' }]
};
const live = { device: { name: 'iPhone', kind: 'phone', browser: 'Safari', address: '100.90.1.2' }, since: now - 8 * 60000, stats: { width: 3440, height: 1440, fps: 58, kbps: 8200, rtt: 14 } };
const states = {
  ready: base,
  live: { ...base, session: live },
  locked: { ...base, session: live, locked: true },
  paused: { ...base, wantSharing: false, sharing: false },
  setup: { ...base, hasPin: false, wantSharing: false, sharing: false, recent: [] },
  error: { ...base, serverError: 'Port 3000 is already used by another program on this PC. Close it, or restart this PC, then open Ghost again.', sharing: false },
  offline: { ...base, addresses: [], tailscale: { installed: false, running: false, serveUrl: null }, recent: [] },
  update: { ...base, update: { ...base.update, phase: 'ready', latest: '3.1.0', page: 'https://github.com/' }, job: { phase: 'needs-approval', enableUrl: 'https://login.tailscale.com/' } },
  updated: { ...base, version: '3.8.0', news: { more: 4, list: ['Ghost for Windows and Linux is now one small native program.', 'Ghost tells you what changed after it updates itself.', 'Read small text on a big screen from a small window.', 'Safer in rare moments, and saved files are one click away.', 'Wake a sleeping computer from the list.'] } },
  long: { ...base, name: 'The very long name of a computer upstairs', session: { ...live, device: { ...live.device, name: 'A tablet with a rather long name of its own' } } }
};

/** Starts it in `dir` (used as GHOST_TEST_DIR). Returns what the window asked for, as it comes in. */
async function start(dir, name = 'ready', answer = () => ({ ok: true })) {
  const asked = [];
  let state = structuredClone(states[name]);
  const windows = new Set();
  const server = net.createServer((s) => {
    let rest = '';
    let known = false;
    s.on('error', () => {});
    s.on('close', () => windows.delete(s));
    s.on('data', (d) => {
      rest += d;
      const lines = rest.split('\n');
      rest = lines.pop();
      for (const l of lines) {
        const v = JSON.parse(l);
        if (!known) { if (v.token !== 'test') { s.destroy(); return; } known = true; windows.add(s); s.write(`${JSON.stringify({ state })}\n`); continue; }
        asked.push(v);
        if (v.do === 'save') for (const [k, x] of Object.entries(v.patch)) { if (k === 'machineName') state.name = x; else state.prefs[k] = x; }
        if (v.do === 'share') state.wantSharing = state.sharing = v.on;
        const a = answer(v);
        if (v.do === 'set-pin' && a.ok) state.hasPin = true;
        s.write(`${JSON.stringify({ re: v.n, ...a })}\n${JSON.stringify({ state })}\n`);
      }
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  fs.mkdirSync(path.join(dir, 'userData'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'userData', 'window.json'), JSON.stringify({ port: server.address().port, token: 'test', pid: process.pid }));
  const send = (v) => { for (const w of windows) w.write(`${JSON.stringify(v)}\n`); };
  let beat = 0;
  const timer = setInterval(() => { if (!state.session) return; beat += 1; state.session.stats.rtt = Math.round(14 + 6 * Math.sin(beat / 3) + (beat % 11 === 0 ? 24 : 0)); send({ state }); }, 1000);
  return { asked, send, set: (n) => { state = structuredClone(states[n]); send({ state }); }, get state() { return state; }, connected: () => windows.size, stop: () => { clearInterval(timer); for (const w of windows) w.destroy(); server.close(); } };
}
module.exports = { start, states };
