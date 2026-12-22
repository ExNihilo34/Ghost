// The connection server, end to end over real sockets: who gets in, who doesn't, and what is passed on.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const zlib = require('node:zlib');
const { WebSocket } = require('ws');
const { startServer, clientAddress } = require('../server');

const TOKEN = 'a'.repeat(48);
const PIN = '482913';

async function make(t, over = {}) {
  const events = [];
  const srv = await startServer({
    port: 0, hostToken: TOKEN, verifyPin: async (p) => { await new Promise((r) => setTimeout(r, 2)); return p === PIN; },
    getInfo: () => ({ name: 'Desk', version: '9.9.9', platform: 'win32', update: '10.0.0', macs: ['aa:bb'] }),
    onEvent: (e) => events.push(e), log: () => {}, ...over
  });
  const port = srv.server.address().port;
  const open = async (from) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/`, from ? { headers: { 'x-forwarded-for': from } } : {});
    const inbox = [];
    const waiters = [];
    ws.on('message', (m) => { inbox.push(JSON.parse(m)); for (const w of waiters.splice(0)) w(); });
    ws.on('error', () => {});
    ws.closed = new Promise((r) => ws.on('close', (code) => { ws.closeCode = code; for (const w of waiters.splice(0)) w(); r(code); }));
    await new Promise((r) => { ws.on('open', r); ws.on('close', r); });
    ws.tell = (o) => ws.send(JSON.stringify(o));
    ws.next = async (type) => {
      const end = Date.now() + 2000;
      for (;;) {
        const i = inbox.findIndex((m) => m.type === type);
        if (i >= 0) return inbox.splice(i, 1)[0];
        if (Date.now() > end) throw new Error(`no "${type}" message; got ${JSON.stringify(inbox)}`);
        await new Promise((r) => { waiters.push(r); setTimeout(r, 50); });
      }
    };
    ws.inbox = inbox;
    return ws;
  };
  const host = async () => { const h = await open(); h.tell({ type: 'host-join', token: TOKEN }); await h.next('host-ready'); return h; };
  const join = async (pin = PIN, name = 'Phone', from = '100.64.0.5') => {
    const v = await open(from);
    v.tell({ type: 'viewer-join', pin, device: { name, kind: 'phone' }, prefs: { quality: 'sharp' } });
    return v;
  };
  t.after(() => srv.close());
  return { srv, port, events, open, host, join };
}

function get(port, path, headers = {}, method = 'GET') {
  return new Promise((resolve, reject) => {
    http.request({ port, path, headers, method, host: '127.0.0.1' }, (res) => {
      const parts = [];
      res.on('data', (d) => parts.push(d));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(parts) }));
    }).on('error', reject).end();
  });
}

test('a device with the right PIN gets in, and set-up messages reach the right side only', async (t) => {
  const s = await make(t);
  const host = await s.host();
  const v = await s.join();
  const ok = await v.next('auth-ok');
  assert.equal(ok.name, 'Desk');
  assert.equal(ok.update, '10.0.0');
  const ready = await host.next('viewer-ready');
  assert.deepEqual(ready.device, { name: 'Phone', kind: 'phone', browser: '', address: '100.64.0.5' });
  assert.equal(ready.prefs.quality, 'sharp');

  host.tell({ type: 'offer', sessionId: ready.sessionId, offer: { sdp: 'x' } });
  assert.equal((await v.next('offer')).offer.sdp, 'x');
  v.tell({ type: 'answer', sessionId: 'forged', answer: { sdp: 'y' } });
  assert.equal((await host.next('answer')).sessionId, ready.sessionId, 'the server fills in the session itself');

  v.close();
  await host.next('viewer-left');
  assert.deepEqual(s.events.map((e) => e.type), ['viewer-joined', 'viewer-left']);
});

test('strangers can neither act as the PC nor use anything before signing in', async (t) => {
  const s = await make(t);
  const host = await s.host();
  const x = await s.open('100.64.0.9');
  x.tell({ type: 'host-join', token: 'b'.repeat(48) });
  assert.equal((await x.next('auth-error')).code, 'not-host');
  x.tell({ type: 'host-join', token: '\u00e9'.repeat(48) });
  assert.equal((await x.next('auth-error')).code, 'not-host');
  for (const type of ['offer', 'answer', 'ice', 'update-now', 'wake', 'kick-viewer']) x.tell({ type, mac: 'aabbccddeeff' });
  x.send('not json');
  x.send('null');
  x.tell({ type: 'hello' });
  await x.next('hello');
  assert.deepEqual(s.events, []);
  assert.deepEqual(host.inbox, []);
});

test('sending many PIN guesses at once gives no extra tries', async (t) => {
  let checks = 0;
  const s = await make(t, { verifyPin: async (p) => { checks += 1; await new Promise((r) => setTimeout(r, 5)); return p === PIN; } });
  await s.host();
  const sockets = await Promise.all(Array.from({ length: 10 }, () => s.open('100.64.0.66')));
  for (const ws of sockets) for (let i = 0; i < 20; i++) ws.tell({ type: 'viewer-join', pin: `guess${i}`, device: { name: 'x' } });
  await new Promise((r) => setTimeout(r, 250));
  assert.ok(checks <= 5, `${checks} PINs were checked`);
  for (let i = 0; i < 6; i++) { sockets[0].tell({ type: 'viewer-join', pin: `again${i}`, device: { name: 'x' } }); await new Promise((r) => setTimeout(r, 15)); }
  assert.equal(checks, 5);
  // The right PIN doesn't get this device in either, but another device still can.
  sockets[1].inbox.length = 0;
  sockets[1].tell({ type: 'viewer-join', pin: PIN, device: { name: 'x' } });
  assert.equal((await sockets[1].next('auth-error')).code, 'locked');
  await (await s.join()).next('auth-ok');
  assert.deepEqual(s.events.filter((e) => e.type === 'pin-locked').map((e) => e.address), ['100.64.0.66']);
});

test('a wrong PIN counts even when the device hangs up before the answer', async (t) => {
  let checks = 0;
  const s = await make(t, { verifyPin: async () => { checks += 1; await new Promise((r) => setTimeout(r, 20)); return false; } });
  await s.host();
  for (let i = 0; i < 6; i++) {
    const v = await s.join(`wrong${i}`);
    await new Promise((r) => setTimeout(r, 10));
    v.terminate();
    await new Promise((r) => setTimeout(r, 30));
  }
  assert.equal(checks, 5);
});

test('a viewer hears why there is no picture, and only reasons Ghost knows', async (t) => {
  const s = await make(t);
  const host = await s.host();
  for (const [reason, heard] of [['no-picture', 'no-picture'], ['<made up>', 'host']]) {
    const v = await s.join(PIN);
    await v.next('auth-ok');
    host.tell({ type: 'kick-viewer', message: 'No screen to show.', reason });
    const kicked = await v.next('kicked');
    assert.deepEqual([kicked.reason, kicked.message], [heard, 'No screen to show.']);
    await v.closed;
  }
});

test('the newest device takes over, and the first one is told', async (t) => {
  const s = await make(t);
  const host = await s.host();
  const a = await s.join(PIN, 'Phone');
  await a.next('auth-ok');
  const b = await s.join(PIN, 'Laptop <b>');
  await b.next('auth-ok');
  const kicked = await a.next('kicked');
  assert.equal(kicked.reason, 'replaced');
  assert.match(kicked.message, /^Laptop b took over/);
  await a.closed;
  await host.next('viewer-left');
  host.close();
  await b.next('host-left');
  await b.closed;
  assert.equal(s.srv.info().busy, false);
});

test('waking another computer: valid addresses only, and not too often', async (t) => {
  const s = await make(t);
  await s.host();
  const v = await s.join();
  await v.next('auth-ok');
  v.tell({ type: 'wake', mac: 'nonsense' });
  v.tell({ type: 'wake', mac: 'AA:BB:CC:DD:EE:FF' });
  v.tell({ type: 'wake', mac: 'AA:BB:CC:DD:EE:00' });
  assert.equal((await v.next('wake-sent')).mac, 'aabbccddeeff');
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(s.events.filter((e) => e.type === 'wake').length, 1);
});

test('one device can’t use up all connections, and silent ones are closed', async (t) => {
  const s = await make(t, { limits: { strangersPerDevice: 3, signInMs: 120 } });
  await s.host();
  const list = [];
  for (let i = 0; i < 5; i++) list.push(await s.open('100.64.0.7'));
  assert.equal(await list[3].closed, 1013);
  assert.equal(await list[4].closed, 1013);
  const other = await s.join(PIN, 'Phone', '100.64.0.8');
  await other.next('auth-ok');
  assert.equal(await list[0].closed, 1000);
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(other.readyState, 1, 'a signed-in device stays');
});

test('pages: compressed, cached, protected, and nothing outside the viewer folder', async (t) => {
  const { port } = await make(t);
  const page = await get(port, '/?local=1', { 'accept-encoding': 'gzip, br' });
  assert.equal(page.status, 200);
  assert.equal(page.headers['content-encoding'], 'br');
  assert.match(zlib.brotliDecompressSync(page.body).toString(), /<title>Ghost/);
  assert.match(page.headers['content-security-policy'], /script-src 'self';/);
  assert.equal(page.headers['x-frame-options'], 'DENY');
  const again = await get(port, '/', { 'if-none-match': page.headers.etag });
  assert.equal(again.status, 304);
  assert.equal(again.body.length, 0);
  assert.equal((await get(port, '/index.html', { 'accept-encoding': 'gzip;q=0, identity' })).headers['content-encoding'], undefined);
  const head = await get(port, '/theme.css', {}, 'HEAD');
  assert.equal(head.body.length, 0);
  assert.ok(Number(head.headers['content-length']) > 100);
  for (const bad of ['/../main.js', '/%2e%2e/main.js', '/..%5cmain.js', '/js/../../settings.js', '/%', '/js', '/nothing']) {
    assert.equal((await get(port, bad)).status, 404, bad);
  }
  assert.equal((await get(port, '/', {}, 'POST')).status, 405);
  const info = await get(port, '/api/info');
  assert.equal(info.headers['access-control-allow-origin'], '*');
  assert.deepEqual(JSON.parse(info.body), { app: 'ghost', version: '9.9.9', name: 'Desk', platform: 'win32', sharing: false, busy: false });
});

test('a forwarded address counts only when it comes from this computer', () => {
  const req = (remoteAddress, fwd) => ({ socket: { remoteAddress }, headers: fwd ? { 'x-forwarded-for': fwd } : {} });
  assert.equal(clientAddress(req('::ffff:192.168.1.7', '1.2.3.4')), '192.168.1.7');
  assert.equal(clientAddress(req('::ffff:127.0.0.1', '9.9.9.9, 100.64.0.3')), '100.64.0.3');
  assert.equal(clientAddress(req('::1')), '::1');
});
