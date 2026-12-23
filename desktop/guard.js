// Ghost: keeps people from guessing the PIN.
//
// After 5 wrong PINs a device is locked out for 15 minutes; after 25 wrong PINs from
// everyone together, all PIN checks pause for 5 minutes. PINs are checked strictly one
// at a time and the lock is looked at right before each check, so sending many guesses
// at once gets no more tries than sending them one by one.
'use strict';

const MINUTE = 60 * 1000;
const LIMITS = {
  maxFails: 5,                  // wrong PINs allowed per device...
  lockoutMs: 15 * MINUTE,       // ...before it is locked out this long
  forgetMs: 60 * MINUTE,        // a device's old mistakes are forgotten after this
  globalMaxFails: 25,           // wrong PINs from everyone together...
  globalWindowMs: 15 * MINUTE,  // ...within this time...
  globalPauseMs: 5 * MINUTE,    // ...pause all PIN checks this long
  maxWaitingPerDevice: 3,       // checks one device may have waiting
  maxWaiting: 30                // and everyone together
};

/**
 * @param {object} o
 * @param {(pin: string) => Promise<boolean>} o.verify
 * @param {(e: { type: 'locked' | 'paused', address: string }) => void} [o.onAlarm]
 * @param {() => number} [o.now]
 * @param {object} [o.limits]
 */
function createGuard({ verify, onAlarm = () => {}, now = Date.now, limits = {} }) {
  const L = { ...LIMITS, ...limits };
  const devices = new Map();        // address -> { fails, lastFail, lockedUntil }
  const waiting = new Map();        // address -> how many checks it has waiting
  let waitingTotal = 0;
  let recentFails = [];             // when the latest wrong PINs came in, from anyone
  let pausedUntil = 0;
  let line = Promise.resolve();

  const minutesUntil = (t) => Math.max(1, Math.ceil((t - now()) / MINUTE));

  /** Is this device allowed to try now? → null, or how many minutes it has to wait. */
  function lockedFor(address) {
    const t = now();
    if (t < pausedUntil) return minutesUntil(pausedUntil);
    const d = devices.get(address);
    if (d && t < d.lockedUntil) return minutesUntil(d.lockedUntil);
    return null;
  }

  function forgetOld() {
    const t = now();
    for (const [address, d] of devices) if (t >= d.lockedUntil && t - d.lastFail > L.forgetMs) devices.delete(address);
  }

  // → tries left (0 = locked out now)
  function recordWrong(address) {
    const t = now();
    forgetOld();
    const d = devices.get(address) || { fails: 0, lastFail: 0, lockedUntil: 0 };
    d.fails += 1;
    d.lastFail = t;
    let left = L.maxFails - d.fails;
    if (left <= 0) {
      left = 0;
      d.fails = 0;
      d.lockedUntil = t + L.lockoutMs;
      onAlarm({ type: 'locked', address });
    }
    devices.set(address, d);
    recentFails = recentFails.filter((x) => t - x < L.globalWindowMs);
    recentFails.push(t);
    if (recentFails.length >= L.globalMaxFails) {
      recentFails = [];
      pausedUntil = t + L.globalPauseMs;
      onAlarm({ type: 'paused', address });
    }
    return left;
  }

  async function check(address, pin) {
    const minutes = lockedFor(address);
    if (minutes) return { ok: false, code: 'locked', minutes };
    let ok = false;
    try { ok = (await verify(pin)) === true; } catch { /* counts as wrong */ }
    if (ok) { devices.delete(address); return { ok: true }; }
    const left = recordWrong(address);
    return left ? { ok: false, code: 'bad-pin', left } : { ok: false, code: 'locked', minutes: minutesUntil(now() + L.lockoutMs) };
  }

  return {
    lockedFor,
    /** → { ok: true } | { ok: false, code: 'bad-pin', left } | { ok: false, code: 'locked', minutes } | { ok: false, code: 'busy' } */
    async try(address, pin) {
      const mine = waiting.get(address) || 0;
      if (mine >= L.maxWaitingPerDevice || waitingTotal >= L.maxWaiting) return { ok: false, code: 'busy' };
      waiting.set(address, mine + 1);
      waitingTotal += 1;
      const result = line.then(() => check(address, pin));
      line = result.catch(() => {});
      try { return await result; } finally {
        waitingTotal -= 1;
        const n = waiting.get(address) - 1;
        if (n) waiting.set(address, n); else waiting.delete(address);
      }
    }
  };
}

module.exports = { createGuard, LIMITS };
