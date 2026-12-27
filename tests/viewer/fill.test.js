// A wide PC screen on a small device: one tap fills the screen with the picture, the bar keeps
// every button on screen, and the Computers list shows pictures in the screen's real shape.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { chromium, devices } = require('playwright');
const { openViewer, serve } = require('./harness');

// The controlled screen as the viewer sees it, without a real video.
const screenIs = (v, w, h) => v.page.evaluate(([vw, vh]) => { view.layout.vw = vw; view.layout.vh = vh; view.layout.zoom = 1; view.relayout(); view.toolbar.expand(600000); }, [w, h]);
const fill = (v) => v.page.locator('#toolbar [data-act="fill"]');

test('on a phone, one tap fills the screen with an ultrawide picture, and the next shows all of it', async () => {
  const v = await openViewer('iphone');
  try {
    await screenIs(v, 3440, 1440);
    const before = await v.layout();
    assert.ok(before.vh * before.scale < before.sh * 0.3, 'fitted, the picture is a narrow band');
    assert.equal(await fill(v).getAttribute('title'), 'Fill the screen');
    await fill(v).click();
    const filled = await v.layout();
    assert.ok(Math.abs(filled.vh * filled.scale - filled.sh) < 1.5, `the picture is as tall as the screen (${filled.vh * filled.scale} of ${filled.sh})`);
    assert.ok(Math.abs(filled.ty) < 1.5, 'and starts at the top');
    // The middle of the PC's screen stays in the middle.
    const mid = await v.at(0.5, 0.5);
    assert.ok(Math.abs(mid.x - filled.sw / 2) < 2, `middle at ${mid.x}`);
    assert.equal(await fill(v).getAttribute('title'), 'Show the whole screen');

    // A tap lands on the spot under the finger.
    await v.clear();
    const spot = await v.at(0.52, 0.4);
    await v.page.touchscreen.tap(spot.x, spot.y);
    await v.page.waitForTimeout(350);
    const down = (await v.sent()).find((m) => m.type === 'mousedown');
    assert.ok(down && Math.abs(down.x - 0.52) < 0.004 && Math.abs(down.y - 0.4) < 0.004, JSON.stringify(down));

    await v.page.evaluate(() => view.toolbar.expand(600000));
    await fill(v).click();
    const again = await v.layout();
    assert.equal(again.zoom, 1);
    assert.ok(Math.abs(again.scale - before.scale) < 1e-6);
    assert.deepEqual(v.errors, []);
  } finally { await v.close(); }
});

test('the fill button hides when filling would change next to nothing', async () => {
  const v = await openViewer('iphone');
  try {
    // A screen shaped like the phone itself.
    const size = v.page.viewportSize();
    await screenIs(v, size.width * 3, size.height * 3);
    assert.equal(await fill(v).isVisible(), false);
    await screenIs(v, 1920, 1080);
    assert.equal(await fill(v).isVisible(), true);
  } finally { await v.close(); }
});

test('with two monitors and the fill button, every button of the bar is on screen on small phones', async () => {
  const v = await openViewer('iphone');
  try {
    for (const width of [430, 393, 375, 320]) {
      await v.page.setViewportSize({ width, height: 780 });
      await v.page.evaluate(() => { document.querySelector('#toolbar [data-act="displays"]').hidden = false; });
      await screenIs(v, 3440, 1440);
      const boxes = await v.page.evaluate(() => [...document.querySelectorAll('#toolbar .icon-btn, #tbHandle')].filter((b) => b.offsetParent).map((b) => { const r = b.getBoundingClientRect(); return [b.dataset.act || 'status', Math.round(r.left), Math.round(r.right), Math.round(r.width)]; }));
      assert.ok(boxes.length >= 10, `${boxes.length} buttons at ${width}`);
      for (const [name, left, right, w] of boxes) {
        assert.ok(left >= 0 && right <= width, `${name} is on screen at ${width} (${left} to ${right})`);
        assert.ok(w >= 24, `${name} is wide enough to tap at ${width} (${w})`);
      }
    }
  } finally { await v.close(); }
});

test('on a Mac, the size button goes from fit to fill to actual size and back', async () => {
  const v = await openViewer('mac');
  try {
    await screenIs(v, 3440, 1440);
    const size = v.page.locator('#toolbar [data-act="scale"]');
    const fit = await v.layout();
    assert.ok(Math.abs(fit.vw * fit.scale - fit.sw) < 1.5, 'fitted: as wide as the window');
    await size.click();
    const filled = await v.layout();
    assert.ok(Math.abs(filled.vh * filled.scale - filled.sh) < 1.5, 'filled: as tall as the window');
    assert.equal(await v.page.evaluate(() => settings.scale), 'fill');
    // The view slides with the mouse, and a click lands on the spot under it.
    await v.page.mouse.move(1270, 400);
    await v.page.waitForTimeout(80);
    assert.ok((await v.layout()).tx < -(filled.vw * filled.scale - filled.sw) * 0.9, 'the right end of the screen comes into view');
    await v.clear();
    const under = await v.page.evaluate(() => { const r = document.getElementById('stage').getBoundingClientRect(); return view.toRemote(1270 - r.left, 400 - r.top); });
    assert.ok(under.x > 0.95, `the mouse is over the right end of the screen (${under.x})`);
    await v.page.mouse.down();
    await v.page.mouse.up();
    const down = (await v.sent()).find((m) => m.type === 'mousedown');
    assert.ok(down && Math.abs(down.x - under.x) < 0.003 && Math.abs(down.y - under.y) < 0.003, `${JSON.stringify(down)} for ${JSON.stringify(under)}`);

    await v.page.evaluate(() => view.toolbar.expand(600000));
    await size.click();
    assert.equal((await v.layout()).scale, 1, 'actual size');
    await v.page.evaluate(() => view.toolbar.expand(600000));
    await size.click();
    assert.ok(Math.abs((await v.layout()).scale - fit.scale) < 1e-6, 'fit again');

    // A screen shaped like the window: fit and actual size only, as before.
    await screenIs(v, 2560, 1600);
    await v.page.evaluate(() => saveSettings({ scale: 'fit' }));
    await size.click();
    assert.equal(await v.page.evaluate(() => settings.scale), 'actual');
    assert.deepEqual(v.errors, []);
  } finally { await v.close(); }
});

test('on a phone, the list shows each picture in the shape of its screen', async () => {
  const server = await serve();
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ ...devices['iPhone 15'] });
    await context.route('http://10.99.99.*/**', (route) => route.abort());
    await context.addInitScript(() => {
      if (localStorage.getItem('ghost.computers')) return;
      const picture = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; c.getContext('2d').fillRect(0, 0, w, h); return c.toDataURL('image/jpeg'); };
      localStorage.setItem('ghost.computers', JSON.stringify([
        { id: 'wide', name: 'Ultrawide', addr: 'http://10.99.99.1:3000', shape: 2.39 },
        { id: 'older', name: 'Saved before 3.10', addr: 'http://10.99.99.2:3000' },
        { id: 'none', name: 'No picture yet', addr: 'http://10.99.99.3:3000' }]));
      localStorage.setItem('ghost.thumb.wide', picture(480, 201));
      localStorage.setItem('ghost.thumb.older', picture(480, 270));
    });
    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    const shape = async (id) => { const b = await page.locator(`.computer[data-id="${id}"] .thumb`).boundingBox(); return b.width / b.height; };
    await page.locator('.computer[data-id="older"] img').waitFor();
    await page.waitForFunction(() => document.querySelector('.computer[data-id="older"] .thumb').style.getPropertyValue('--shape'));
    assert.ok(Math.abs(await shape('wide') - 2.39) < 0.05, `ultrawide: ${await shape('wide')}`);
    assert.ok(Math.abs(await shape('older') - 16 / 9) < 0.05, `a picture saved earlier tells its own shape: ${await shape('older')}`);
    assert.ok(Math.abs(await shape('none') - 2.5) < 0.05, `no picture: ${await shape('none')}`);
  } finally { await browser.close(); await new Promise((r) => server.close(r)); }
});
