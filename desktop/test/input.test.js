// Mouse and keyboard, with a pretend computer that writes down what would be pressed.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createInput } = require('../input');

function make(platform, over = {}) {
  const did = [];
  const told = [];                  // the extra a Mac needs with every mouse event
  const missing = new Set(over.missing || []);
  const native = {
    move: (x, y, mouse) => { did.push(`move ${x},${y}`); told.push({ what: 'move', ...mouse }); },
    button: (b, down, mouse) => { did.push(`${b} ${down ? 'down' : 'up'}`); told.push({ what: 'button', ...mouse }); },
    scroll: (x, y) => did.push(`scroll ${x},${y}`),
    key: (k, down) => { if (missing.has(k)) throw new Error('no such key'); did.push(`${k} ${down ? 'down' : 'up'}`); },
    type: (s) => did.push(`type ${s}`),
    position: () => over.position || { x: 0, y: 0 }
  };
  const input = createInput({
    native, platform, log: () => {},
    toScreenPoint: (x, y) => ({ x: x * 1000, y: y * 1000 }),
    setClipboard: async (t) => { did.push(`clipboard ${t}`); },
    borrowClipboard: async (t, paste) => { did.push(`borrow ${t}`); await paste(); did.push('give back'); },
    onCopyShortcut: () => did.push('copied')
  });
  return { input, did, told, async run(...events) { did.length = 0; for (const e of events) input.push(e); await input.settled(); return [...did]; } };
}
const down = (code, key = '') => ({ type: 'keydown', code, key });
const up = (code, key = '') => ({ type: 'keyup', code, key });

test('moves only go to the newest spot, and clicks happen where they were made', async () => {
  const c = make('win32');
  const did = await c.run({ type: 'mousemove', x: 0.1, y: 0.1 }, { type: 'mousemove', x: 0.2, y: 0.2 }, { type: 'mousemove', x: 0.3, y: 0.3 },
    { type: 'mousedown', button: 0, x: 0.5, y: 5 }, { type: 'mouseup', button: 0, x: 0.5, y: 1 });
  assert.deepEqual(did, ['move 500,1000', 'left down', 'move 500,1000', 'left up']);
  // A move right behind a press isn't lost, and doesn't overtake it.
  assert.deepEqual(await make('win32').run({ type: 'mousemove', x: 0.1, y: 0.1 }, down('KeyA', 'a'), { type: 'mousedown', button: 0, x: 0.2, y: 0.2 }, { type: 'mousemove', x: 0.4, y: 0.2 }),
    ['move 100,100', 'a down', 'move 200,200', 'left down', 'move 400,200']);
});

test('a stuttering press doesn’t become a double-click, and stray releases are ignored', async () => {
  const c = make('win32');
  const press = [{ type: 'mousedown', button: 0 }, { type: 'mouseup', button: 0 }];
  assert.deepEqual(await c.run(...press, ...press, { type: 'mouseup', button: 2 }), ['left down', 'left up']);
});

test('the back and forward buttons do what they do on each system', async () => {
  assert.deepEqual(await make('win32').run({ type: 'mousedown', button: 3 }), ['alt down', 'left down', 'left up', 'alt up']);
  assert.deepEqual(await make('darwin').run({ type: 'mousedown', button: 4 }), ['meta down', '] down', '] up', 'meta up']);
});

test('scrolling: whole notches on Windows and Linux, pixels on a Mac', async () => {
  const win = make('win32');
  assert.deepEqual(await win.run({ type: 'wheel', deltaY: 60 }), []);
  assert.deepEqual(await win.run({ type: 'wheel', deltaY: 60 }), ['scroll 0,120']);
  assert.deepEqual(await win.run({ type: 'wheel', deltaY: -120 }), ['scroll 0,-120']);
  assert.deepEqual(await make('linux').run({ type: 'wheel', deltaX: 250 }), ['scroll 2,0']);
  assert.deepEqual(await make('darwin').run({ type: 'wheel', deltaY: 7 }), ['scroll 0,7']);
});

test('copy and paste use Ctrl on Windows and ⌘ on a Mac', async () => {
  const paste = { type: 'paste', text: 'hi' };
  assert.deepEqual(await make('win32').run(paste), ['clipboard hi', 'control down', 'v down', 'v up', 'control up']);
  assert.deepEqual(await make('darwin').run(paste), ['clipboard hi', 'meta down', 'v down', 'v up', 'meta up']);
  assert.ok((await make('darwin').run({ type: 'combo', keys: ['MetaLeft', 'KeyC'] })).includes('copied'));
  assert.ok(!(await make('win32').run({ type: 'combo', keys: ['MetaLeft', 'KeyC'] })).includes('copied'));
  // Ctrl is already held by the person: it isn't pressed a second time or let go.
  assert.deepEqual(await make('win32').run(down('ControlLeft'), paste), ['control down', 'clipboard hi', 'v down', 'v up']);
});

test('letters held while ⌘ or Ctrl is let go don’t stay stuck', async () => {
  assert.deepEqual(await make('darwin').run(down('MetaLeft'), down('KeyC', 'c'), up('MetaLeft')), ['meta down', 'c down', 'copied', 'meta up', 'c up']);
});

test('plain text is typed, other text is pasted without losing the clipboard', async () => {
  assert.deepEqual(await make('win32').run({ type: 'text', text: 'a!\nb\tc' }), ['type a!', 'return down', 'return up', 'type b', 'tab down', 'tab up', 'type c']);
  assert.deepEqual(await make('win32').run({ type: 'text', text: 'é' }), ['borrow é', 'control down', 'v down', 'v up', 'control up', 'give back']);
  assert.deepEqual(await make('linux').run({ type: 'text', text: '!' }), ['borrow !', 'control down', 'v down', 'v up', 'control up', 'give back']);
  assert.deepEqual(await make('darwin').run({ type: 'text', text: 'é😀' }), ['type é😀']);
});

test('release-all lets go of everything', async () => {
  const c = make('win32');
  await c.run(down('ShiftLeft'), down('KeyA'), { type: 'mousedown', button: 0 });
  assert.ok(c.input.holding());
  assert.deepEqual((await c.run({ type: 'release-all' })).sort(), ['a up', 'left up', 'shift up']);
  assert.ok(!c.input.holding());
  assert.deepEqual(await c.run(up('KeyA'), { type: 'mouseup', button: 0 }), []);
});

test('a key this computer lacks is skipped, and nonsense does no harm', async () => {
  const c = make('win32', { missing: ['f24'] });
  assert.deepEqual(await c.run(down('F24'), up('F24'), down('KeyB'), up('KeyB')), ['b down', 'b up']);
  c.input.push(null);
  c.input.push({ type: 7 });
  assert.deepEqual(await c.run({ type: 'mousedown', button: 'constructor' }, { type: 'combo', keys: 'KeyA' }, { type: 'text' }, { type: 'wheel', deltaY: 'x' },
    { type: 'mousemove', x: NaN, y: 1 }, { type: 'nope' }, { type: 'keydown' }), []);
});

test('a flood is cut off, but letting go always gets through', async () => {
  const c = make('win32');
  c.input.push(down('ShiftLeft'));
  for (let i = 0; i < 5000; i++) c.input.push({ type: 'tap', code: 'KeyA' });
  c.input.push(up('ShiftLeft'));
  await c.input.settled();
  assert.equal(c.did.at(-1), 'shift up');
  assert.ok(c.did.length < 5000);
});

test('clicks in a row are counted, because a Mac wants to be told', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const c = make('darwin');
  const counts = async (after, x, button = 0) => {
    t.mock.timers.tick(after);
    c.told.length = 0;
    await c.run({ type: 'mousedown', button, x, y: 0.1 }, { type: 'mouseup', button, x, y: 0.1 });
    return c.told.filter((m) => m.what === 'button').map((m) => m.clicks);
  };
  assert.deepEqual(await counts(0, 0.1), [1, 1]);
  assert.deepEqual(await counts(200, 0.102), [2, 2], 'a double-click, though the finger moved a little');
  assert.deepEqual(await counts(200, 0.102), [3, 3], 'three select a paragraph');
  assert.deepEqual(await counts(900, 0.102), [1, 1], 'too slow');
  assert.deepEqual(await counts(200, 0.2), [1, 1], 'another spot');
  assert.deepEqual(await counts(200, 0.2, 2), [1, 1], 'another button');
});

test('a Mac is told the spot, the held button and the held keys', async () => {
  const c = make('darwin');
  await c.run(down('ShiftRight'), down('MetaLeft'), { type: 'mousedown', button: 0, x: 0.1, y: 0.2 }, { type: 'mousemove', x: 0.3, y: 0.2 });
  assert.deepEqual(c.told.at(-2), { what: 'button', x: 100, y: 200, clicks: 1, held: 'left', modifiers: ['shift', 'meta'] });
  assert.deepEqual(c.told.at(-1), { what: 'move', x: 300, y: 200, clicks: 1, held: 'left', modifiers: ['shift', 'meta'] });
  c.told.length = 0;
  await c.run({ type: 'release-all' }, { type: 'mousemove', x: 0.4, y: 0.2 });
  assert.deepEqual(c.told.at(-1), { what: 'move', x: 400, y: 200, clicks: 1, held: null, modifiers: [] });
});

test('a click without a position happens where the pointer already is', async () => {
  const c = make('darwin', { position: { x: 640, y: 360 } });
  await c.run({ type: 'mousedown', button: 0 }, { type: 'mouseup', button: 0 });
  assert.deepEqual(c.told.map((m) => [m.what, m.x, m.y]), [['button', 640, 360], ['button', 640, 360]]);
});
