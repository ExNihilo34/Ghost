// PIN guessing protection, with a clock the test can move.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createGuard } = require('../guard');

function make() {
  let t = 1e12;
  const alarms = [];
  const g = createGuard({ verify: async (p) => p === 'right', onAlarm: (e) => alarms.push(e), now: () => t });
  return { g, alarms, later: (min) => { t += min * 60000; } };
}

test('locks a device after 5 wrong PINs, for 15 minutes', async () => {
  const { g, alarms, later } = make();
  for (const left of [4, 3, 2, 1]) assert.deepEqual(await g.try('a', 'no'), { ok: false, code: 'bad-pin', left });
  assert.deepEqual(await g.try('a', 'no'), { ok: false, code: 'locked', minutes: 15 });
  assert.deepEqual(alarms, [{ type: 'locked', address: 'a' }]);
  assert.equal((await g.try('a', 'right')).code, 'locked');
  assert.deepEqual(await g.try('b', 'right'), { ok: true });
  later(14);
  assert.equal(g.lockedFor('a'), 1);
  later(1.01);
  assert.deepEqual(await g.try('a', 'right'), { ok: true });
});

test('the right PIN clears earlier mistakes, and so does an hour', async () => {
  const { g, later } = make();
  for (let i = 0; i < 4; i++) await g.try('a', 'no');
  assert.deepEqual(await g.try('a', 'right'), { ok: true });
  assert.equal((await g.try('a', 'no')).left, 4);
  later(61);
  await g.try('b', 'no');
  assert.equal((await g.try('a', 'no')).left, 4);
});

test('25 wrong PINs from many devices pause everyone for 5 minutes', async () => {
  const { g, alarms, later } = make();
  for (let i = 0; i < 25; i++) await g.try(`d${i}`, 'no');
  assert.equal(alarms.at(-1).type, 'paused');
  assert.equal((await g.try('new', 'right')).code, 'locked');
  later(5.01);
  assert.deepEqual(await g.try('new', 'right'), { ok: true });
});

test('a pile of waiting checks is refused, and an error counts as a wrong PIN', async () => {
  const { g } = make();
  const all = await Promise.all(Array.from({ length: 8 }, () => g.try('a', 'no')));
  assert.equal(all.filter((r) => r.code === 'busy').length, 5);
  const broken = createGuard({ verify: async () => { throw new Error('x'); } });
  assert.equal((await broken.try('a', 'right')).code, 'bad-pin');
});
