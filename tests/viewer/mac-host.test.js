// Controlling a Mac: its own keys, words and warnings.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { openViewer } = require('./harness');

const keys = (sent) => sent.filter((m) => /^(key|combo|paste)/.test(m.type)).map((m) => (m.type === 'combo' ? `combo ${m.keys.join('+')}` : m.type === 'paste' ? 'paste' : `${m.type} ${m.code}`));

test('Mac to Mac: ⌘C stays ⌘C, and ⌘← stays ⌘←', async () => {
  const v = await openViewer('mac', { platform: 'darwin' });
  try {
    await v.page.keyboard.down('Meta');
    await v.page.keyboard.press('c');
    await v.page.keyboard.press('ArrowLeft');
    await v.page.keyboard.up('Meta');
    assert.deepEqual(keys(await v.sent()), ['keydown MetaLeft', 'keydown KeyC', 'keyup KeyC', 'keydown ArrowLeft', 'keyup ArrowLeft', 'keyup MetaLeft']);
    assert.deepEqual(v.errors, []);
  } finally { await v.close(); }
});

test('Windows to Mac: Ctrl+C becomes ⌘C, and Ctrl+← jumps a word with ⌥←', async () => {
  const v = await openViewer('pc', { platform: 'darwin' });
  try {
    await v.page.keyboard.down('Control');
    await v.page.keyboard.press('c');
    await v.page.keyboard.press('ArrowLeft');
    await v.page.keyboard.up('Control');
    await v.page.keyboard.press('Home');
    assert.deepEqual(keys(await v.sent()), [
      'keydown MetaLeft', 'keydown KeyC', 'keyup KeyC',
      'keyup MetaLeft', 'combo AltLeft+ArrowLeft', 'keydown MetaLeft', 'keyup MetaLeft',
      'combo MetaLeft+ArrowLeft'
    ]);
  } finally { await v.close(); }
});

test('Mac to Windows: ⌘+click is Ctrl+click', async () => {
  const v = await openViewer('mac');
  try {
    const p = await v.at(0.5, 0.5);
    await v.page.mouse.move(p.x, p.y);
    await v.page.keyboard.down('Meta');
    await v.page.mouse.click(p.x, p.y);
    await v.page.keyboard.up('Meta');
    const order = (await v.sent()).filter((m) => m.type !== 'mousemove').map((m) => `${m.type}${m.code ? ` ${m.code}` : ''}`);
    assert.deepEqual(order, ['keydown ControlLeft', 'mousedown', 'mouseup', 'keyup ControlLeft']);
  } finally { await v.close(); }
});

test('iPhone to Mac: the key bar has ⌘, and ⌘ then c copies', async () => {
  const v = await openViewer('iphone', { platform: 'darwin' });
  try {
    await v.page.evaluate(() => window.ghostInput.toggleKeybar());
    const labels = await v.page.locator('#keybarKeys .key.mod').allTextContents();
    assert.deepEqual(labels, ['⌘', '⌥', '⌃', '⇧']);
    await v.page.locator('#keybarKeys .key.mod').first().dispatchEvent('pointerdown');
    await v.page.evaluate(() => window.ghostInput.toggleKeyboard());
    await v.page.keyboard.insertText('c');
    assert.deepEqual(keys(await v.sent()), ['combo MetaLeft+KeyC']);
  } finally { await v.close(); }
});

test('a Mac that ignores Ghost’s clicks says so, and “Just watch” puts the message away', async () => {
  const v = await openViewer('iphone', { platform: 'darwin' });
  try {
    await v.page.evaluate(() => view.onHostState({ locked: false, input: false, guide: { page: 'X', steps: ['First step', 'Second step'] } }));
    const notice = v.page.locator('#notice');
    await notice.getByText('Your taps and keys aren’t getting through').waitFor();
    assert.deepEqual(await notice.locator('li').allTextContents(), ['First step', 'Second step']);
    await notice.getByRole('button', { name: 'Just watch' }).click();
    assert.equal(await notice.isVisible(), false);
    // Fixed at the Mac: the next problem would be told again.
    await v.page.evaluate(() => { view.onHostState({ locked: false, input: true }); view.onHostState({ locked: false, input: false }); });
    assert.equal(await notice.isVisible(), true);
  } finally { await v.close(); }
});

test('the wording follows the computer', async () => {
  const v = await openViewer('mac', { platform: 'darwin' });
  try {
    await v.page.evaluate(() => { view.toolbar.expand(0); });
    await v.page.locator('#toolbar [data-act="keys"]').click();
    const menu = v.page.locator('#menu');
    await menu.getByText('Spotlight search').waitFor();
    assert.match(await menu.textContent(), /Send to the Mac/);
    assert.doesNotMatch(await menu.textContent(), /\bPC\b/);
    await menu.getByText('Lock the Mac…').click();
    await v.page.getByRole('button', { name: 'Lock it' }).click();
    assert.ok((await v.sent()).some((m) => m.type === 'lock'));
  } finally { await v.close(); }
});

test('pasting a picture sends it, pasting copied files sends the files', async () => {
  const v = await openViewer('pc');
  try {
    const paste = (name, type, text) => v.page.evaluate(([n, t, txt]) => {
      const data = new DataTransfer();
      data.items.add(new File(['x'], n, { type: t }));
      if (txt) data.setData('text/plain', txt);
      document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    }, [name, type, text]);
    await paste('image.png', 'image/png');
    await paste('report.pdf', 'application/pdf', 'report.pdf');
    await paste('image.png', 'image/png', 'cells copied from a spreadsheet');
    const sent = (await v.sent()).filter((m) => ['picture', 'files', 'paste'].includes(m.type));
    assert.deepEqual(sent.map((m) => m.type), ['picture', 'files', 'paste']);
  } finally { await v.close(); }
});
