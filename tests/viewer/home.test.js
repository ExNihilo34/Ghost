// The Computers screen: going straight to a computer when Ghost opens.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { chromium } = require('playwright');
const { serve } = require('./harness');

const ADDRESS = 'http://10.99.99.99:3000';

// Opens the viewer with one saved computer that says `answer` about itself.
async function openHome(answer, startWith = 'desk') {
  const server = await serve();
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1000, height: 700 } });
  await context.route(`${ADDRESS}/**`, (route) => route.fulfill({
    headers: { 'access-control-allow-origin': '*' }, json: { app: 'ghost', version: '2.0.0', name: 'Desk', platform: 'win32', ...answer }
  }));
  await context.addInitScript(([address, start]) => {
    if (localStorage.getItem('ghost.computers')) return;
    localStorage.setItem('ghost.computers', JSON.stringify([{ id: 'desk', name: 'Desk', addr: address, pin: '246810' }]));
    localStorage.setItem('ghost.settings', JSON.stringify({ startWith: start }));
  }, [ADDRESS, startWith]);
  const page = await context.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  return { page, async close() { await browser.close(); await new Promise((r) => server.close(r)); } };
}

test('“Connect when Ghost opens” goes straight to a computer that is ready', async () => {
  const v = await openHome({ sharing: true, busy: false });
  try {
    await v.page.locator('#connecting').waitFor({ timeout: 5000 });
    assert.equal(await v.page.locator('#connName').textContent(), 'Desk');
  } finally { await v.close(); }
});

test('it never takes over a computer that is in use', async () => {
  const v = await openHome({ sharing: true, busy: true });
  try {
    await v.page.locator('.computer .st-text', { hasText: 'In use' }).first().waitFor();
    await v.page.waitForTimeout(300);
    assert.equal(await v.page.locator('#connecting').isVisible(), false);
  } finally { await v.close(); }
});

test('the menu of a computer switches it on and off', async () => {
  const v = await openHome({ sharing: true, busy: false }, '');
  try {
    const choose = async () => {
      await v.page.locator('.computer[data-id="desk"] .c-menu').click();
      await v.page.getByText('Connect when Ghost opens').click();
      return v.page.evaluate(() => JSON.parse(localStorage.getItem('ghost.settings')).startWith);
    };
    assert.equal(await choose(), 'desk');
    await v.page.locator('.computer[data-id="desk"] .start-with').waitFor();
    assert.equal(await choose(), '');
    assert.equal(await v.page.locator('.start-with').count(), 0);
  } finally { await v.close(); }
});
