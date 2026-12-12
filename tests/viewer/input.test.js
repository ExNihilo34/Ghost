// Ghost viewer: keys, touch gestures and pinch, checked in a real browser.
// Run: cd tests && npm ci && npx playwright install chromium && npm test
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { openViewer, touchSequence } = require('./harness');

const near = (a, b, tol = 0.02) => Math.abs(a - b) <= tol;
const types = (list) => list.map((m) => m.type);

test('iPhone: a tap clicks exactly where the finger landed', async () => {
  const v = await openViewer('iphone');
  try {
    const p = await v.at(0.25, 0.4);
    await touchSequence(v.page, [{ type: 'touchStart', points: [p] }, { type: 'touchEnd', points: [] }]);
    await v.page.waitForTimeout(450);     // a tap waits a moment in case it becomes a double-tap
    const sent = await v.sent();
    const downs = sent.filter((m) => m.type === 'mousedown');
    const ups = sent.filter((m) => m.type === 'mouseup');
    assert.equal(downs.length, 1, `one press, got ${JSON.stringify(types(sent))}`);
    assert.equal(ups.length, 1);
    assert.equal(downs[0].button, 0);
    assert.ok(near(downs[0].x, 0.25) && near(downs[0].y, 0.4), `clicked at ${downs[0].x}, ${downs[0].y}`);
    assert.deepEqual(v.errors, []);
  } finally { await v.close(); }
});

test('iPhone: a double-tap is a double-click in one spot', async () => {
  const v = await openViewer('iphone');
  try {
    const p = await v.at(0.6, 0.5);
    const tap = [{ type: 'touchStart', points: [p] }, { type: 'touchEnd', points: [], wait: 90 }];
    await touchSequence(v.page, [...tap, ...tap]);
    await v.page.waitForTimeout(450);
    const downs = (await v.sent()).filter((m) => m.type === 'mousedown');
    assert.equal(downs.length, 2);
    // Windows only counts a double-click when both land on the same pixel.
    assert.ok(Math.abs(downs[0].x - downs[1].x) < 0.004 && Math.abs(downs[0].y - downs[1].y) < 0.004);
  } finally { await v.close(); }
});

test('iPhone: press and hold is a right-click', async () => {
  const v = await openViewer('iphone');
  try {
    const p = await v.at(0.5, 0.5);
    await touchSequence(v.page, [{ type: 'touchStart', points: [p], wait: 700 }, { type: 'touchEnd', points: [] }]);
    await v.page.waitForTimeout(100);
    const downs = (await v.sent()).filter((m) => m.type === 'mousedown');
    assert.equal(downs.length, 1);
    assert.equal(downs[0].button, 2);
  } finally { await v.close(); }
});

test('iPhone: a two-finger tap is a right-click', async () => {
  const v = await openViewer('iphone');
  try {
    const a = await v.at(0.45, 0.5);
    const b = await v.at(0.55, 0.5);
    await touchSequence(v.page, [{ type: 'touchStart', points: [a, b], wait: 60 }, { type: 'touchEnd', points: [] }]);
    await v.page.waitForTimeout(200);
    const downs = (await v.sent()).filter((m) => m.type === 'mousedown');
    assert.equal(downs.length, 1);
    assert.equal(downs[0].button, 2);
  } finally { await v.close(); }
});

test('iPhone: two fingers moving together scroll the PC', async () => {
  const v = await openViewer('iphone');
  try {
    const a = await v.at(0.45, 0.3);
    const b = await v.at(0.55, 0.3);
    const frames = [{ type: 'touchStart', points: [a, b] }];
    for (let i = 1; i <= 10; i++) frames.push({ type: 'touchMove', points: [{ x: a.x, y: a.y + i * 6 }, { x: b.x, y: b.y + i * 6 }] });
    frames.push({ type: 'touchEnd', points: [] });
    await touchSequence(v.page, frames);
    await v.page.waitForTimeout(200);
    const sent = await v.sent();
    const wheels = sent.filter((m) => m.type === 'wheel');
    assert.ok(wheels.length > 0, `expected scrolling, got ${JSON.stringify(types(sent))}`);
    assert.ok(wheels.some((w) => Math.abs(w.dy || w.deltaY || 0) > 0));
    assert.equal(sent.filter((m) => m.type === 'mousedown').length, 0, 'scrolling must not click');
    assert.ok((await v.layout()).zoom < 1.05, 'scrolling must not zoom');
  } finally { await v.close(); }
});

test('iPhone: pinching out zooms in, and does not click or scroll', async () => {
  const v = await openViewer('iphone');
  try {
    const c = await v.at(0.5, 0.5);
    const frames = [{ type: 'touchStart', points: [{ x: c.x - 20, y: c.y }, { x: c.x + 20, y: c.y }] }];
    for (let i = 1; i <= 12; i++) frames.push({ type: 'touchMove', points: [{ x: c.x - 20 - i * 8, y: c.y }, { x: c.x + 20 + i * 8, y: c.y }] });
    frames.push({ type: 'touchEnd', points: [] });
    await touchSequence(v.page, frames);
    await v.page.waitForTimeout(200);
    const L = await v.layout();
    assert.ok(L.zoom > 1.5, `zoom is ${L.zoom}`);
    const sent = await v.sent();
    assert.equal(sent.filter((m) => m.type === 'mousedown').length, 0);
    // After zooming, a tap still lands on the right spot of the PC.
    await v.clear();
    const p = await v.at(0.5, 0.5);
    await touchSequence(v.page, [{ type: 'touchStart', points: [p] }, { type: 'touchEnd', points: [] }]);
    await v.page.waitForTimeout(450);
    const d = (await v.sent()).find((m) => m.type === 'mousedown');
    assert.ok(d && near(d.x, 0.5) && near(d.y, 0.5), `after zoom, clicked at ${d && d.x}, ${d && d.y}`);
  } finally { await v.close(); }
});

test('iPhone: zoom and position are remembered for each PC', async () => {
  const v = await openViewer('iphone', { computer: { view: { zoom: 2.5, cx: 0.75, cy: 0.25 } } });
  try {
    const L = await v.layout();
    assert.ok(Math.abs(L.zoom - 2.5) < 0.01, `restored zoom is ${L.zoom}`);
    const centre = await v.page.evaluate(() => view.toRemote(view.layout.sw / 2, view.layout.availH / 2));
    assert.ok(near(centre.x, 0.75, 0.03), `centre x ${centre.x}`);
    // Zooming somewhere else is saved for next time.
    await v.page.evaluate(() => view.setZoom(1.8));
    await v.page.waitForTimeout(900);
    const saved = await v.page.evaluate(() => window.__fake.c.view);
    assert.ok(saved && Math.abs(saved.zoom - 1.8) < 0.01, `saved ${JSON.stringify(saved)}`);
    // Zooming all the way out forgets it.
    await v.page.evaluate(() => view.setZoom(1));
    await v.page.waitForTimeout(900);
    assert.equal(await v.page.evaluate(() => window.__fake.c.view), null);
  } finally { await v.close(); }
});

test('iPhone trackpad mode: dragging moves the pointer without clicking', async () => {
  const v = await openViewer('iphone');
  try {
    await v.page.evaluate(() => { saveSettings({ inputMode: 'trackpad' }); window.ghostInput.onModeChange(); });
    const p = await v.at(0.5, 0.5);
    const frames = [{ type: 'touchStart', points: [p] }];
    for (let i = 1; i <= 10; i++) frames.push({ type: 'touchMove', points: [{ x: p.x + i * 5, y: p.y + i * 3 }] });
    frames.push({ type: 'touchEnd', points: [] });
    await touchSequence(v.page, frames);
    await v.page.waitForTimeout(450);
    const sent = await v.sent();
    assert.ok(sent.some((m) => m.type === 'mousemove'), 'the pointer should move');
    assert.equal(sent.filter((m) => m.type === 'mousedown').length, 0, 'a drag in trackpad mode is not a click');
  } finally { await v.close(); }
});

test('computer: the mouse moves, clicks and right-clicks on the PC', async () => {
  const v = await openViewer('pc');
  try {
    const p = await v.at(0.3, 0.7);
    await v.page.mouse.move(p.x, p.y);
    await v.page.mouse.down();
    await v.page.mouse.up();
    await v.page.mouse.click(p.x, p.y, { button: 'right' });
    await v.page.waitForTimeout(100);
    const sent = await v.sent();
    const downs = sent.filter((m) => m.type === 'mousedown');
    assert.deepEqual(downs.map((d) => d.button), [0, 2]);
    assert.ok(near(downs[0].x, 0.3) && near(downs[0].y, 0.7));
    assert.ok(sent.some((m) => m.type === 'mousemove'));
  } finally { await v.close(); }
});

test('computer: keys go to the PC as real keys, and are let go', async () => {
  const v = await openViewer('pc');
  try {
    await v.page.keyboard.press('KeyA');
    await v.page.keyboard.down('ControlLeft');
    await v.page.keyboard.press('KeyC');
    await v.page.keyboard.up('ControlLeft');
    await v.page.keyboard.press('F5');
    await v.page.waitForTimeout(80);
    const keys = (await v.sent()).filter((m) => m.type === 'keydown' || m.type === 'keyup').map((m) => `${m.type === 'keydown' ? '+' : '-'}${m.code}`);
    assert.deepEqual(keys, ['+KeyA', '-KeyA', '+ControlLeft', '+KeyC', '-KeyC', '-ControlLeft', '+F5', '-F5']);
  } finally { await v.close(); }
});

test('Mac: ⌘C becomes Ctrl+C for Windows, and Ctrl is let go with ⌘', async () => {
  const v = await openViewer('mac');
  try {
    await v.page.keyboard.down('MetaLeft');
    await v.page.keyboard.press('KeyC');
    await v.page.keyboard.up('MetaLeft');
    await v.page.waitForTimeout(80);
    const sent = (await v.sent()).filter((m) => ['keydown', 'keyup', 'combo'].includes(m.type));
    const flat = sent.map((m) => (m.type === 'combo' ? `combo:${m.keys.join('+')}` : `${m.type === 'keydown' ? '+' : '-'}${m.code}`));
    assert.ok(flat.includes('+ControlLeft'), `expected Ctrl to go down: ${flat}`);
    assert.ok(flat.includes('+KeyC'), `expected C: ${flat}`);
    assert.ok(!flat.includes('+MetaLeft'), 'the Windows key must not be pressed');
    assert.equal(flat[flat.length - 1], '-ControlLeft', `Ctrl must be let go last: ${flat}`);
  } finally { await v.close(); }
});

test('Mac: ⌘← jumps to the start of the line (Home)', async () => {
  const v = await openViewer('mac');
  try {
    await v.page.keyboard.down('MetaLeft');
    await v.page.keyboard.press('ArrowLeft');
    await v.page.keyboard.up('MetaLeft');
    await v.page.waitForTimeout(80);
    const codes = (await v.sent()).filter((m) => m.type === 'keydown').map((m) => m.code);
    assert.ok(codes.includes('Home'), `got ${codes}`);
    assert.ok(!codes.includes('ArrowLeft'));
  } finally { await v.close(); }
});

test('losing focus lets go of every held key', async () => {
  const v = await openViewer('pc');
  try {
    await v.page.keyboard.down('ShiftLeft');
    await v.page.evaluate(() => window.dispatchEvent(new Event('blur')));
    await v.page.waitForTimeout(80);
    const sent = await v.sent();
    assert.ok(sent.some((m) => m.type === 'release-all' || (m.type === 'keyup' && m.code === 'ShiftLeft')), `got ${JSON.stringify(types(sent))}`);
  } finally { await v.close(); }
});
