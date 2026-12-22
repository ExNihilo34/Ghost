// Ghost from end to end: the real app shares a real screen, the real viewer controls it.
// Linux: `cd tests && xvfb-run -a npm run e2e`. Windows and Mac: `cd tests && npm run e2e`.
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { start, connect, live, until, wait, PIN } = require('./harness');

const onMac = process.platform === 'darwin';
const COMMAND = onMac ? 'Meta' : 'Control';

let g;
let page;
test.before(async () => { g = await start(); });
test.after(async () => { if (g) await g.stop(); });
// Without a connection nothing after it can work: say so at once.
test.beforeEach((t) => { if (g.broken && !t.name.startsWith('quitting')) throw new Error('No connection (see the first failure).'); });
test.afterEach(async (t) => {
  if (t.passed !== false) return;
  if (!g.told) { g.told = true; console.error(g.log().split('\n').slice(-12).join('\n')); }
  const got = await events().catch(() => []);
  console.error(`What the controlled window got before "${t.name}" failed:\n${got.slice(-14).map((e) => JSON.stringify(e)).join('\n') || 'nothing'}\nand its box holds: ${JSON.stringify(await box().catch(() => null))}`);
});

const events = (type) => g.target.evaluate((t) => log.filter((e) => !t || e.type === t), type);
const fresh = async () => { await wait(120); await g.target.evaluate(() => { log.length = 0; }); };
const box = () => g.target.evaluate(() => document.getElementById('box').value);
const emptyBox = () => g.target.evaluate(() => { document.getElementById('box').value = ''; });
// A spot on the controlled screen (0..1) as a spot in the viewer's window.
const at = (x, y) => page.evaluate(([nx, ny]) => { const p = view.toStage(nx, ny); const r = document.getElementById('stage').getBoundingClientRect(); return { x: r.left + p.x, y: r.top + p.y }; }, [x, y]);
const goTo = async (x, y) => { const p = await at(x, y); await page.mouse.move(p.x, p.y); };
const clickAt = async (x, y, o) => { const p = await at(x, y); await page.mouse.click(p.x, p.y, o); };

// Types like a person: Shift goes down for capitals and signs.
async function type(text) {
  for (const ch of text) await page.keyboard.press(/[A-Z~!@#$%^&*()_+{}|:"<>?]/.test(ch) ? `Shift+${ch}` : ch === ' ' ? 'Space' : ch);
}

test('a wrong PIN is refused, the right one connects, and the picture is the real screen', async () => {
  g.broken = true;
  page = await connect(g, { pin: '' });
  const pin = page.getByPlaceholder('PIN').last();
  await pin.fill('000111');
  await pin.press('Enter');
  await page.getByText('Wrong PIN. 4 tries left.').waitFor({ timeout: 5000 });
  await pin.fill(PIN);
  await pin.press('Enter');
  await live(page);
  g.broken = false;
  const color = await until('the blue test window in the picture', () => page.evaluate(() => {
    const v = document.getElementById('screen');
    const c = Object.assign(document.createElement('canvas'), { width: 64, height: 36 });
    c.getContext('2d').drawImage(v, 0, 0, 64, 36);
    const [r, gr, b] = c.getContext('2d').getImageData(8, 18, 1, 1).data;
    return b > 150 && r < 70 && gr < 140 ? [r, gr, b] : null;
  }));
  assert.ok(color);
  assert.equal((await g.info()).busy, true);
});

// TEMPORARY-MAC
if (onMac) {
  test('TEMP what right-clicks do', async () => {
    const { execSync } = require('node:child_process');
    for (let i = 1; i <= 5; i++) {
      await fresh();
      await clickAt(0.2, 0.2 + i * 0.03, { button: i === 4 ? 'middle' : 'right', delay: i === 3 ? 120 : 0 });
      await wait(900);
      console.error(`TEMP try ${i}: ${(await events()).map((e) => `${e.type}/${e.button}`).join(' ')}`);
    }
    await clickAt(0.0522, 0.96, { button: 'right' });
    await wait(1300);
    execSync('screencapture -x -t jpg /tmp/s.jpg && sips -Z 900 -s formatOptions 45 /tmp/s.jpg');
    console.error(`SHOT ${fs.readFileSync('/tmp/s.jpg').toString('base64')}`);
    await page.keyboard.press('Escape');
    await wait(500);
    await clickAt(0.2, 0.25);
    await wait(900);
  });
}
// END-TEMPORARY-MAC

test('clicks land on the right spot, with every button', async () => {
  await fresh();
  await clickAt(0.25, 0.25);
  const size = await g.target.evaluate(() => ({ w: screen.width, h: screen.height }));
  const down = await until('the click', async () => (await events('mousedown'))[0]);
  assert.ok(Math.abs(down.sx - size.w / 4) <= 2 && Math.abs(down.sy - size.h / 4) <= 2, JSON.stringify({ down, size }));
  await until('the release', async () => (await events('click')).length === 1);
  await clickAt(0.25, 0.25, { button: 'right' });
  await until('the right-click', async () => (await events('contextmenu')).length === 1);
  await clickAt(0.2, 0.7, { button: 'middle' });
  await until('the middle click', async () => (await events('mousedown')).some((e) => e.button === 1));
});

test('a double-click is one double-click, and dragging holds the button', async () => {
  await wait(700);
  await fresh();
  const p = await at(0.3, 0.8);
  await page.mouse.dblclick(p.x, p.y, { delay: 40 });
  await until('the double-click', async () => (await events('dblclick')).length === 1);
  await wait(700);
  await fresh();
  await goTo(0.1, 0.8);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) { await goTo(0.1 + i * 0.02, 0.8); await wait(16); }
  await page.mouse.up();
  await until('the drop', async () => (await events('mouseup')).length === 1);
  const all = await events();
  assert.equal(all.filter((e) => e.type === 'mousedown').length, 1);
  assert.ok(all.filter((e) => e.type === 'mousemove' && e.buttons === 1).length >= 3, 'moves arrive while the button is down');
});

test('scrolling goes the way the wheel turns, both ways', async () => {
  await goTo(0.2, 0.8);
  for (const [dx, dy] of [[0, 300], [0, -300], [300, 0], [-300, 0]]) {
    await fresh();
    await page.mouse.wheel(dx, dy);
    const w = await until(`scroll ${dx},${dy}`, async () => (await events('wheel'))[0]);
    assert.deepEqual({ dx: w.dx, dy: w.dy }, { dx: Math.sign(dx), dy: Math.sign(dy) });
  }
});

test('typing, shortcuts, accents and emoji arrive as typed', async () => {
  await clickAt(0.5, 0.5);
  await emptyBox();
  const plain = 'Hello, World! (2+2=4) #ghost_~ "ok" <a>/b\\c|{d}';
  await type(plain);
  await until('the typed text', async () => (await box()).length >= plain.length);
  assert.equal(await box(), plain);
  await page.keyboard.press(`${COMMAND}+a`);
  await wait(150);          // a Mac's browser selects through its menu, which takes a moment
  await page.keyboard.press('Backspace');
  await until('an empty box', async () => (await box()) === '');
  await fresh();
  for (const k of ['F8', 'ArrowLeft', 'Home', 'PageDown', 'Tab']) await page.keyboard.press(k);
  const wanted = ['F8', 'ArrowLeft', 'Home', 'PageDown', 'Tab'];
  await until('the special keys', async () => {
    const up = new Set((await events('keyup')).map((e) => e.code));
    return wanted.every((k) => up.has(k)) || Promise.reject(new Error(`so far: ${[...up]}`));
  });
  assert.ok((await events('keydown')).every((e) => !e.ctrl && !e.shift && !e.alt && !e.meta), 'nothing stays held');
});

test('text with accents and emoji is typed without losing the clipboard', async () => {
  await g.target.reload();
  await wait(600);          // a page that has only just appeared ignores clicks
  await clickAt(0.5, 0.5);
  await page.evaluate(() => session.send({ type: 'clipboard', text: 'keep me' }));
  await wait(200);
  await page.evaluate(() => session.send({ type: 'text', text: 'Café 😀 1€' }));
  await until('the text', async () => (await box()) === 'Café 😀 1€');
  await wait(600);
  await page.evaluate(() => session.send({ type: 'combo', keys: [remote.command, 'KeyV'] }));
  await until('the old clipboard', async () => (await box()) === 'Café 😀 1€keep me');
});

test('copy and paste work in both directions', async () => {
  await emptyBox();
  await page.evaluate(() => navigator.clipboard.writeText('from the viewer ✓'));
  await clickAt(0.5, 0.5);
  await page.keyboard.press(`${COMMAND}+v`);
  await until('the pasted text', async () => (await box()) === 'from the viewer ✓');
  await g.target.evaluate(() => { const b = document.getElementById('box'); b.value = 'from the computer ✓'; b.select(); });
  await page.keyboard.press(`${COMMAND}+c`);
  await until('the copied text', () => page.evaluate(async () => (await navigator.clipboard.readText()) === 'from the computer ✓'));
});

test('a picture can be pasted on the computer', async () => {
  await fresh();
  await clickAt(0.5, 0.5);
  await page.evaluate(async () => {
    const c = Object.assign(document.createElement('canvas'), { width: 40, height: 30 });
    c.getContext('2d').fillRect(0, 0, 40, 30);
    session.files.addPicture(await new Promise((r) => c.toBlob(r, 'image/png')));
  });
  const p = await until('the picture', async () => (await events('paste')).at(-1));
  assert.deepEqual(p.files, ['image/png']);
});

test('a picture of the screen can be saved, in full size', async () => {
  await page.evaluate(() => view.toolbar.expand(0));
  await page.locator('#toolbar [data-act="files"]').click();
  const saved = page.waitForEvent('download', { timeout: 5000 });
  await page.getByText('Save a picture of the screen').click();
  const file = await saved;
  assert.match(file.suggestedFilename(), /^.+ \d{4}-\d\d-\d\d \d\d\.\d\d\.\d\d\.png$/);
  const png = fs.readFileSync(await file.path());
  const size = await page.evaluate(() => [document.getElementById('screen').videoWidth, document.getElementById('screen').videoHeight]);
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], size);
});

test('files go both ways without a byte changed', async () => {
  const data = Buffer.alloc(9 * 1024 * 1024 + 123);
  for (let i = 0; i < data.length; i += 4) data.writeUInt32LE((i * 2654435761) >>> 0, Math.min(i, data.length - 4));
  const big = { name: 'big file é.bin', mimeType: 'application/octet-stream', buffer: data };
  await page.locator('#filePick').setInputFiles([big, { name: '../../CON.txt', mimeType: 'text/plain', buffer: Buffer.from('small') }, { name: 'empty.txt', mimeType: 'text/plain', buffer: Buffer.alloc(0) }]);
  await until('the files', () => fs.existsSync(path.join(g.downloads, 'empty.txt')), 30000);
  assert.ok(fs.readFileSync(path.join(g.downloads, 'big file é.bin')).equals(data));
  assert.equal(fs.readdirSync(g.downloads).length, 3);

  await page.locator('#filePick').setInputFiles([big]);
  await until('the second copy', () => fs.existsSync(path.join(g.downloads, 'big file é (2).bin')) && fs.statSync(path.join(g.downloads, 'big file é (2).bin')).size === data.length, 30000);
});

test('files can be fetched from the computer', async () => {
  const file = path.join(g.dir, 'pick me.bin');
  const data = Buffer.alloc(3 * 1024 * 1024 + 7, 0x5a);
  fs.writeFileSync(file, data);
  fs.writeFileSync(path.join(g.dir, 'picks.txt'), file);
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 20000 }), page.evaluate(() => session.files.requestFromPc())]);
  assert.equal(download.suggestedFilename(), 'pick me.bin');
  assert.ok(fs.readFileSync(await download.path()).equals(data));
});

test('losing the connection lets go of held keys, and the viewer comes back by itself', async () => {
  await clickAt(0.5, 0.5);
  await fresh();
  await page.keyboard.down('Shift');
  await until('Shift down', async () => (await events('keydown')).some((e) => e.key === 'Shift'));
  await page.evaluate(() => session.pc.close());
  await until('Shift up', async () => (await events('keyup')).some((e) => e.key === 'Shift'), 10000);
  await page.keyboard.up('Shift');
  await page.evaluate(() => session.lose('test'));
  assert.doesNotMatch(await page.locator('#notice').innerText(), /null|undefined/);
  await wait(300);
  await live(page);
});

test('a second device takes over, and the first can take back control', async () => {
  const phone = await connect(g, { takeOver: true, context: { viewport: { width: 393, height: 760 }, isMobile: true, hasTouch: true } });
  await page.getByText('Another device took over').waitFor();
  await fresh();
  const p = await phone.evaluate(() => view.toStage(0.25, 0.75));
  await phone.touchscreen.tap(p.x, p.y);
  await until('the tap', async () => (await events('click')).length === 1);
  await page.getByRole('button', { name: 'Take back control' }).click();
  await live(page);
  assert.deepEqual(phone.errors, []);
  await phone.context().close();
});

test('one tap switches to another computer, and one that is off changes nothing', async () => {
  // The same Ghost under another address stands in for a second computer; the third isn't there.
  await page.evaluate((port) => {
    computers.push(cleanComputer({ id: 'two', name: 'Second', addr: `http://localhost:${port}`, pin: computers[0].pin }), cleanComputer({ id: 'off', name: 'Switched off', addr: 'http://127.0.0.1:59999' }));
  }, g.port);
  const pick = async (name) => { await page.evaluate(() => view.toolbar.expand(0)); await page.locator('#tbHandle').click(); await page.getByText(`Switch to ${name}`).click(); };
  await pick('Switched off');
  await page.getByText('Switched off can’t be reached right now').waitFor({ timeout: 6000 });
  assert.equal(await page.evaluate(() => session.live && session.c.id), 'e2e');
  page.errors = page.errors.filter((e) => !e.includes('Failed to load resource'));   // the browser's own note about it
  await pick('Second');
  await page.getByRole('button', { name: 'Take over' }).click();
  await until('the second computer', () => page.evaluate(() => session && session.live && session.c.id === 'two'), 10000);
});

// Only where the sound can be heard and someone answers macOS's question about it.
if (process.env.GHOST_E2E_SOUND) {
  test('a Mac sends its sound along', async () => {
    await until('the sound', () => page.evaluate(() => session.hostInfo.sound), 12000);
    const got = () => page.evaluate(async () => [...(await session.pc.getStats()).values()].find((s) => s.type === 'inbound-rtp' && s.kind === 'audio')?.packetsReceived || 0);
    const before = await got();
    await until('sound arriving', async () => (await got()) > before + 20);
  });
}

test('disconnecting frees the computer, and nothing went wrong on the way', async () => {
  await page.evaluate(() => session.end('user'));
  await until('the computer to be free', async () => !(await g.info()).busy);
  assert.deepEqual(page.errors, []);
  assert.doesNotMatch(g.log(), /Uncaught|Unhandled|Input error|failed/i);
});

test('quitting is quick and clean', { skip: process.platform === 'win32' && 'Windows has no polite way to ask from a test' }, async () => {
  g.app.kill('SIGTERM');
  const end = await Promise.race([g.gone, wait(6000)]);
  assert.ok(end, 'Ghost quit');
  assert.ok(os.tmpdir());
});
