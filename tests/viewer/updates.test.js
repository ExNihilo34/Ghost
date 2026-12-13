// Ghost viewer: telling you when the PC has updated itself, with a "What's new" button.
// Run: cd tests && npm ci && npx playwright install chromium && npm test
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { openViewer } = require('./harness');

// Runs the viewer's own "say what's new" step for a pretend PC and returns what it showed.
async function connectTo(v, { seen, version, wasLost = false, updating = false, before = '' }) {
  return v.page.evaluate(({ seen, version, wasLost, updating, before }) => {
    /* global Session */
    document.querySelectorAll('#toasts .toast').forEach((t) => t.remove());
    const c = { id: 'test-pc', name: 'Study PC', addr: 'http://127.0.0.1:9', seen };
    const s = { c, pcVersion: version, pcUpdate: null, updatingPc: updating, versionBeforeUpdate: before, updatePc() {} };
    Session.prototype.mentionUpdates.call(s, wasLost);
    const toasts = [...document.querySelectorAll('#toasts .toast')].map((t) => ({
      text: t.querySelector('.toast-text').textContent,
      action: (t.querySelector('.toast-action') || {}).textContent || ''
    }));
    return { seen: c.seen, toasts };
  }, { seen, version, wasLost, updating, before });
}

test('says the PC updated itself while you were away, with What’s new', async () => {
  const v = await openViewer('iphone');
  try {
    const r = await connectTo(v, { seen: '1.3.0', version: '1.3.1' });
    assert.equal(r.seen, '1.3.1', 'remembers the new version');
    const t = r.toasts.find((x) => /updated itself/.test(x.text));
    assert.ok(t, `toasts: ${JSON.stringify(r.toasts)}`);
    assert.match(t.text, /Study PC updated itself to Ghost 1\.3\.1/);
    assert.equal(t.action, 'What’s new');
    // The button opens that version's notes on GitHub.
    const opened = await v.page.evaluate(() => {
      let href = '';
      const orig = HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click = function () { href = this.href; };
      document.querySelector('#toasts .toast-action').click();
      HTMLAnchorElement.prototype.click = orig;
      return href;
    });
    assert.equal(opened, 'https://github.com/ExNihilo34/Ghost/releases/tag/v1.3.1');
    assert.deepEqual(v.errors, []);
  } finally { await v.close(); }
});

test('stays quiet the first time and when nothing changed', async () => {
  const v = await openViewer('mac');
  try {
    let r = await connectTo(v, { seen: '', version: '1.3.0' });
    assert.equal(r.seen, '1.3.0', 'first visit only remembers the version');
    assert.equal(r.toasts.filter((x) => /updated/.test(x.text)).length, 0);
    r = await connectTo(v, { seen: '1.3.0', version: '1.3.0' });
    assert.equal(r.toasts.filter((x) => /updated/.test(x.text)).length, 0);
    // Saved with the computer list, so it survives closing the page.
    const saved = await v.page.evaluate(() => { /* global cleanComputer */ return cleanComputer({ addr: 'x', seen: '1.3.0' }).seen + '|' + cleanComputer({ addr: 'x', seen: 'junk' }).seen; });
    assert.equal(saved, '1.3.0|');
  } finally { await v.close(); }
});

test('after Update now, the "now runs" message offers What’s new too', async () => {
  const v = await openViewer('iphone');
  try {
    const r = await connectTo(v, { seen: '1.3.0', version: '1.3.1', wasLost: true, updating: true, before: '1.3.0' });
    const t = r.toasts.find((x) => /now runs Ghost 1\.3\.1/.test(x.text));
    assert.ok(t, `toasts: ${JSON.stringify(r.toasts)}`);
    assert.equal(t.action, 'What’s new');
    assert.equal(r.toasts.filter((x) => /updated itself/.test(x.text)).length, 0, 'one message, not two');
  } finally { await v.close(); }
});
