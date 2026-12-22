// Opens Ghost's real viewer page in a browser with a pretend PC behind it, so tests
// can touch, type and pinch like a person and see exactly what would be sent to the PC.
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { chromium, devices } = require('playwright');

const PUBLIC = path.join(__dirname, '..', '..', 'desktop', 'public');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };

function serve() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const rel = decodeURIComponent(req.url.split('?')[0]);
      if (rel === '/api/info') { res.writeHead(404); return res.end(); }
      const file = path.join(PUBLIC, rel === '/' ? 'index.html' : rel);
      if (!file.startsWith(PUBLIC) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' });
      fs.createReadStream(file).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

/**
 * @param {'iphone'|'mac'|'pc'} kind  the device in your hands
 * @param {{ computer?: object, platform?: 'win32'|'darwin'|'linux' }} [options]  the computer it controls
 * @returns {Promise<{ page, sent: () => Promise<object[]>, clear: () => Promise<void>, layout: () => Promise<object>, close: () => Promise<void> }>}
 */
async function openViewer(kind, { computer, platform = 'win32' } = {}) {
  const server = await serve();
  const browser = await chromium.launch();
  const context = await browser.newContext(kind === 'iphone'
    ? { ...devices['iPhone 15'] }
    : { viewport: { width: 1280, height: 800 }, userAgent: kind === 'mac'
      ? 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15'
      : 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36' });
  if (kind === 'mac') await context.addInitScript(() => Object.defineProperty(navigator, 'platform', { get: () => 'MacIntel' }));
  if (kind === 'pc') await context.addInitScript(() => Object.defineProperty(navigator, 'platform', { get: () => 'Win32' }));
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForFunction(() => !!window.ghostInput);
  // A pretend session: live, with a 1600×900 PC screen. Everything the viewer would
  // send to the PC is collected in window.__sent instead.
  await page.evaluate(([c, hostPlatform]) => {
    window.__sent = [];
    const push = (o) => { window.__sent.push(JSON.parse(JSON.stringify(o))); return true; };
    const fake = {
      live: true, everLive: true, ended: false, retry: 0,
      c: { id: 'test-pc', name: 'Test PC', addr: 'http://127.0.0.1:9', pin: '', macs: [], view: null, ...(c || {}) },
      hostInfo: { name: 'Test PC', platform: hostPlatform, files: true, pull: true, picture: true, lock: true },
      hostStats: {}, localStats: {}, displays: null,
      send: push, sendPointer: push, signal: push,
      files: { add(list) { push({ type: 'files', names: [...list].map((f) => f.name) }); }, addPicture(f) { push({ type: 'picture', kind: f.type }); }, requestFromPc() { push({ type: 'file-pull' }); }, abortAll() {} },
      end() { this.ended = true; }
    };
    window.__fake = fake;
    /* global view, saveSettings, remote */
    remote.set(hostPlatform);
    saveSettings({ inputMode: 'touch', macShortcuts: true });
    document.getElementById('home').hidden = true;
    view.open(fake);
    view.layout.vw = 1600;
    view.layout.vh = 900;
    view.onLive(false);
    view.toolbar.collapse();
  }, [computer || null, platform]);
  await page.waitForTimeout(150);
  return {
    page,
    errors,
    sent: () => page.evaluate(() => window.__sent.slice()),
    clear: () => page.evaluate(() => { window.__sent.length = 0; }),
    layout: () => page.evaluate(() => ({ ...view.layout })),
    // Where a point of the PC's screen (0..1) is on this device's screen.
    at: (nx, ny) => page.evaluate(([x, y]) => {
      const r = document.getElementById('stage').getBoundingClientRect();
      const p = view.toStage(x, y);
      return { x: r.left + p.x, y: r.top + p.y };
    }, [nx, ny]),
    async close() { await browser.close(); await new Promise((r) => server.close(r)); }
  };
}

/** Real multi-finger touches, through the browser's own input pipeline. */
async function touchSequence(page, frames, gapMs = 16) {
  const cdp = await page.context().newCDPSession(page);
  for (const f of frames) {
    await cdp.send('Input.dispatchTouchEvent', {
      type: f.type,
      touchPoints: (f.points || []).map((p, i) => ({ x: Math.round(p.x), y: Math.round(p.y), id: p.id != null ? p.id : i, radiusX: 4, radiusY: 4, force: 1 }))
    });
    await page.waitForTimeout(f.wait != null ? f.wait : gapMs);
  }
  await cdp.detach();
}

module.exports = { openViewer, touchSequence, serve };
