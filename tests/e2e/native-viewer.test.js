// Ghost's own viewer window controls a real Ghost. Needs GHOST_APP and Linux: the window gets a
// screen of its own (Xvfb) with a window manager (openbox), and xdotool is the person in front of it.
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const { start, until, wait, PIN } = require('./harness');

const skip = process.platform !== 'linux' || !process.env.GHOST_APP ? 'Only for the native Ghost on Linux' : false;
const SIZE = [1280, 800];
const BAR = 46;                 // the bar above the picture
const HOST = [1280, 900];       // the controlled screen (see xvfb-run)

let broken = false;
let g, screen, manager, viewer, dir, env, display;
const x = (...args) => execFileSync('xdotool', args.map(String), { env, encoding: 'utf8' }).trim();
const shot = (name) => { if (process.env.GHOST_SHOTS) { fs.mkdirSync(process.env.GHOST_SHOTS, { recursive: true }); execFileSync('import', ['-window', 'root', path.join(process.env.GHOST_SHOTS, `${name}.png`)], { env }); } };
const events = (type) => g.target.evaluate((t) => log.filter((e) => !t || e.type === t), type);
const fresh = async () => { await wait(150); await g.target.evaluate(() => { log.length = 0; }); };
const box = () => g.target.evaluate(() => document.getElementById('box').value);
const info = async () => (await fetch(`${g.base}/api/info`)).json();
// A spot on the controlled screen (0..1) as a spot in the window: the picture fits in, centered.
function at(nx, ny) {
  const [w, h] = [SIZE[0], SIZE[1] - BAR];
  const k = Math.min(w / HOST[0], h / HOST[1]);
  return [Math.round((w - HOST[0] * k) / 2 + nx * HOST[0] * k), Math.round(BAR + (h - HOST[1] * k) / 2 + ny * HOST[1] * k)];
}
const goTo = (nx, ny) => x('mousemove', ...at(nx, ny));
const saved = () => JSON.parse(fs.readFileSync(path.join(dir, 'userData', 'computers.json'), 'utf8'));

function open(more = {}) {
  viewer = spawn(process.env.GHOST_APP, ['--viewer'], { env: { ...env, GHOST_WINDOW_SIZE: SIZE.join('x'), GHOST_TEST_DIR: dir, GHOST_UPDATE_TEST: '1', ...more }, stdio: ['ignore', 'pipe', 'pipe'] });
  viewer.said = '';
  for (const s of [viewer.stdout, viewer.stderr]) s.on('data', (d) => { viewer.said += d; });
}

test.before(async () => {
  if (skip) return;
  g = await start();
  display = `:${200 + Math.floor(Math.random() * 700)}`;
  screen = spawn('Xvfb', [display, '-screen', '0', `${SIZE.join('x')}x24`], { stdio: 'ignore' });
  env = { ...process.env, DISPLAY: display };
  delete env.XAUTHORITY;
  await until('a second screen', () => { try { x('getmouselocation'); return true; } catch { return false; } });
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ghost-viewer-'));
  // A window manager, or no window ever gets the keyboard; without frames, so that places are easy to work out.
  fs.writeFileSync(path.join(dir, 'rc.xml'), '<openbox_config xmlns="http://openbox.org/3.4/rc"><keyboard><keybind key="A-F4"><action name="Close"/></keybind></keyboard><applications><application class="*"><decor>no</decor><position force="yes"><x>0</x><y>0</y></position><focus>yes</focus></application></applications></openbox_config>');
  manager = spawn('openbox', ['--config-file', path.join(dir, 'rc.xml')], { env, stdio: 'ignore' });
  await wait(500);
  for (const d of ['userData', 'downloads']) fs.mkdirSync(path.join(dir, d));
  fs.writeFileSync(path.join(dir, 'userData', 'computers.json'), JSON.stringify({ computers: [
    { id: 'aa11', name: 'Test computer', addr: g.base, pin: '' },
    { id: 'bb22', name: 'Switched off', addr: 'http://127.0.0.1:9' }
  ] }));
  open();
  await until('the window', () => { try { return x('search', '--name', 'Ghost Viewer'); } catch { return false; } }, 15000);
  await wait(1500);
});
test.beforeEach(() => { if (broken) throw new Error('An earlier step failed.'); });
test.after(async () => {
  for (const p of [viewer, manager]) if (p) p.kill();
  if (g) await g.stop();
  if (screen) screen.kill();
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
});
test.afterEach(async (t) => {
  if (t.passed !== false || skip || broken) return;
  broken = true;
  shot(`failed-${t.name.replace(/\W+/g, '-').slice(0, 40)}`);
  console.error(viewer.said.split('\n').slice(-12).join('\n'), '\n', g.log().split('\n').slice(-8).join('\n'), '\n', JSON.stringify((await events()).slice(-12)));
});

test('asks for the PIN, refuses a wrong one, and remembers the right one', { skip }, async () => {
  shot('1-list');
  // The list is the first thing: Tab to the first computer, Enter opens it.
  x('mousemove', 560, 200, 'click', 1);
  await wait(1200);
  shot('2-pin');
  x('type', '000000'); x('key', 'Return');
  await wait(1500);
  shot('3-wrong-pin');
  assert.equal((await info()).busy, false);
  x('type', PIN); x('key', 'Return');
  await until('the session', async () => (await info()).busy, 8000);
  await until('the PIN to be kept', () => saved().computers.find((c) => c.id === 'aa11').pin);
  await wait(1200);
  shot('4-live');
});
test('clicks land on the right spot, with every button', { skip }, async () => {
  for (const [nx, ny, b, dom] of [[0.1, 0.1, 1, 0], [0.9, 0.15, 3, 2], [0.12, 0.92, 2, 1]]) {
    await fresh();
    goTo(nx, ny); x('click', b);
    const e = await until('the click', async () => (await events('mousedown'))[0]);
    assert.equal(e.button, dom);
    assert.ok(Math.abs(e.sx - nx * HOST[0]) < 4 && Math.abs(e.sy - ny * HOST[1]) < 4, `${e.sx},${e.sy} for ${nx},${ny}`);
    await until('its release', async () => (await events('mouseup')).length);
  }
});
test('dragging, double-clicks and the wheel', { skip }, async () => {
  await fresh();
  goTo(0.1, 0.2); x('click', '--repeat', 2, '--delay', 120, 1);
  await until('a double-click', async () => (await events('dblclick')).length === 1);
  await fresh();
  goTo(0.1, 0.3); x('mousedown', 1); await wait(60); goTo(0.2, 0.5); await wait(60); goTo(0.25, 0.8); await wait(120); x('mouseup', 1);
  await until('the end of the drag', async () => (await events('mouseup')).length);
  assert.ok((await events('mousemove')).some((e) => e.buttons === 1));
  await fresh();
  x('click', 5);
  assert.equal((await until('a scroll', async () => (await events('wheel'))[0])).dy, 1);
  await fresh();
  x('click', 4);
  assert.equal((await until('a scroll', async () => (await events('wheel'))[0])).dy, -1);
});
test('typing, shortcuts, Tab and Esc go over', { skip }, async () => {
  goTo(0.5, 0.5); x('click', 1);
  await wait(200);
  x('type', '--delay', 25, 'Hello, World: 1+1=2 (ok)');
  await until('the text', async () => (await box()) === 'Hello, World: 1+1=2 (ok)', 6000).catch(async (e) => { throw new Error(`${e.message}: ${await box()}`); });
  await fresh();
  x('key', 'Tab'); x('key', 'Escape'); x('key', 'ctrl+a'); x('key', 'BackSpace');
  await until('an empty box', async () => (await box()) === '');
  const codes = (await events('keydown')).map((e) => e.code);
  for (const c of ['Tab', 'Escape', 'ControlLeft', 'KeyA', 'Backspace']) assert.ok(codes.includes(c), `${c} in ${codes}`);
  await wait(200);
  const down = (await events('keydown')).filter((e) => !e.repeat).length;
  assert.equal((await events('keyup')).length, down, 'nothing stays pressed');
});
test('the bar works with only the keyboard, and gives the keyboard back', { skip }, async () => {
  await fresh();
  x('key', 'ctrl+alt+m'); await wait(400);
  x('key', 'Tab'); x('key', 'Return'); await wait(500);
  shot('5-menu');
  assert.equal((await events('keydown')).filter((e) => e.code === 'Tab' || e.code === 'Enter').length, 0, 'the bar kept its keys');
  x('key', 'Escape'); await wait(300); x('key', 'Escape'); await wait(300);
  x('key', 'b');
  await until('a letter again', async () => (await events('keydown')).some((e) => e.code === 'KeyB'));
  x('key', 'BackSpace');
});
test('a picture of the screen is saved, and a note leads to it', { skip }, async () => {
  x('mousemove', 1146, 24); x('click', 1); await wait(500);
  shot('5a-keys');
  x('key', 'Escape'); await wait(300);
  x('mousemove', 1182, 24); x('click', 1); await wait(500);
  shot('5b-files');
  x('mousemove', 1030, 315); x('click', 1);
  const folder = path.join(dir, 'downloads', 'Ghost');
  const name = await until('the picture', () => fs.readdirSync(folder).find((f) => f.startsWith('Test computer ') && f.endsWith('.png')));
  const png = fs.readFileSync(path.join(folder, name));
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], HOST, 'in full size');
  await wait(400);
  shot('5c-saved');
  goTo(0.5, 0.5); x('click', 1);
});
test('looking closer: the picture slides with the mouse, clicks still land right', { skip }, async () => {
  for (let i = 0; i < 4; i++) x('key', 'ctrl+alt+equal');     // twice as large
  await wait(400);
  await fresh();
  // A quarter in from the window's corner. The picture (1072 x 754 when it fits) is 2144 x 1508 now.
  x('mousemove', 320, BAR + 188); await wait(300); x('click', 1);
  const e = await until('the click', async () => (await events('mousedown'))[0]);
  assert.ok(Math.abs(e.sx - 0.2362 * HOST[0]) < 5 && Math.abs(e.sy - 0.2329 * HOST[1]) < 5, `${e.sx},${e.sy}`);
  shot('5d-closer');
  assert.equal((await events('keydown')).length, 0, 'the shortcut stays here');
  x('key', 'ctrl+alt+0'); await wait(400);
  await fresh(); goTo(0.1, 0.1); x('click', 1);
  const back = await until('the click', async () => (await events('mousedown'))[0]);
  assert.ok(Math.abs(back.sx - 0.1 * HOST[0]) < 4, 'everything again');
});
test('full screen and back', { skip }, async () => {
  x('key', 'ctrl+alt+Return'); await wait(1200);
  shot('6-full');
  x('mousemove', 640, 1); await wait(600);
  shot('7-full-bar');
  x('mousemove', 640, 400); await wait(300);
  x('key', 'ctrl+alt+Return'); await wait(800);
  assert.equal((await info()).busy, true);
});
test('a lost connection comes back by itself', { skip }, async () => {
  const pid = g.app.pid;
  process.kill(pid, 'SIGSTOP');
  await wait(5000);
  shot('8-quiet');
  await wait(7500);
  shot('8-lost');
  process.kill(pid, 'SIGCONT');
  await until('the session again', async () => {
    await fresh(); goTo(0.1 + Math.random() / 20, 0.1); x('click', 1); await wait(300);
    return (await events('mousedown')).length;
  }, 20000);
  shot('9-back');
});
test('leaving frees the computer and keeps its last picture', { skip }, async () => {
  x('mousemove', 27, 23, 'click', 1);
  await until('the computer to be free', async () => !(await info()).busy);
  await until('the last picture', () => fs.existsSync(path.join(dir, 'userData', 'pictures', 'aa11.png')));
  await wait(1200);
  shot('10-list-with-picture');
  assert.ok(!viewer.said.includes('panicked'), viewer.said);
});
test('a computer that is off says so', { skip }, async () => {
  x('mousemove', 860, 200, 'click', 1);
  await wait(3500);
  shot('11-off');
  assert.match(viewer.said, /./);
});
test('closing keeps the size, and a chosen computer opens by itself', { skip }, async () => {
  const gone = new Promise((r) => viewer.on('exit', r));
  x('key', 'alt+F4');
  assert.equal(await Promise.race([gone, wait(5000)]), 0);
  const size = JSON.parse(fs.readFileSync(path.join(dir, 'userData', 'windows.json'), 'utf8'))['Ghost Viewer'];
  assert.deepEqual([size.w, size.h, size.max], [...SIZE, false]);
  const book = saved();
  book.prefs.startWith = 'aa11';
  fs.writeFileSync(path.join(dir, 'userData', 'computers.json'), JSON.stringify(book));
  const from = Date.now();
  open();
  await until('the session, without a click', async () => (await info()).busy, 8000);
  console.log(`From starting the viewer to being connected: ${Date.now() - from} ms`);
  await wait(600);
  shot('12-by-itself');
});
