// Everybody asks at once: update checks, several windows and devices on the network. Up to 3.9.1
// two parts of Ghost could then wait for each other forever, and the computer was out of reach.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const { start, wait } = require('./harness');

test('Ghost never freezes, however many ask at once', { timeout: 60000 }, async (t) => {
  // Stands in for GitHub: there is no release.
  const github = http.createServer((_, r) => { r.statusCode = 404; r.end(); });
  await new Promise((r) => github.listen(0, '127.0.0.1', r));
  const g = await start({ env: { GHOST_UPDATE_API: `http://127.0.0.1:${github.address().port}` } });
  const open = [];
  t.after(async () => { for (const s of open) s.destroy(); await g.stop(); github.close(); github.closeAllConnections(); });
  const file = path.join(g.dir, 'userData', 'window.json');
  if (!fs.existsSync(file)) return t.skip('Only the native Ghost has this connection');
  const { port, token } = JSON.parse(fs.readFileSync(file, 'utf8'));
  let states = 0;
  const windows = Array.from({ length: 12 }, () => {
    const s = net.connect(port, '127.0.0.1', () => s.write(`${JSON.stringify({ token })}\n`));
    s.on('data', (d) => { states += d.toString().split('\n').length - 1; });
    s.on('error', () => {});
    open.push(s);
    return s;
  });
  await wait(300);
  for (const end = Date.now() + 10000; Date.now() < end; await wait(20)) {
    for (const s of windows.slice(0, 4)) s.write('{"do":"update","action":"check"}\n'.repeat(5));
    await Promise.race([g.info(), wait(4000).then(() => { throw new Error('Ghost froze'); })]);
  }
  const before = states;
  windows[0].write('{"do":"update","action":"check"}\n');
  await wait(1500);
  assert.ok(states > before, 'the windows still hear from Ghost');
});
