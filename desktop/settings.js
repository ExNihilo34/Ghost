// Ghost: settings saved on this PC, the PIN (stored only as a salted hash),
// and a one-time move of settings from NeonJump, Ghost's former name.
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const MIN_PIN_LENGTH = 6;
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 32 };

function prettyHostname() {
  const h = String(os.hostname() || '').trim() || 'My PC';
  // "STUDY" reads better as "Study"; leave names like "DESKTOP-4F2A" alone.
  if (/^[A-Z]+$/.test(h) && h.length > 2) return h[0] + h.slice(1).toLowerCase();
  return h;
}

function cleanName(v) {
  return String(v == null ? '' : v).replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 40);
}

function scryptAsync(pin, salt) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(String(pin), salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, maxmem: 64 * 1024 * 1024 },
      (err, key) => (err ? reject(err) : resolve(key)));
  });
}

async function hashPin(pin) {
  const salt = crypto.randomBytes(16);
  const key = await scryptAsync(pin, salt);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${key.toString('base64')}`;
}

async function checkPin(pin, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, N, r, p, saltB64, keyB64] = parts;
  const expected = Buffer.from(keyB64, 'base64');
  const key = await new Promise((resolve, reject) => {
    crypto.scrypt(String(pin), Buffer.from(saltB64, 'base64'), expected.length,
      { N: Number(N), r: Number(r), p: Number(p), maxmem: 64 * 1024 * 1024 },
      (err, k) => (err ? reject(err) : resolve(k)));
  });
  return key.length === expected.length && crypto.timingSafeEqual(key, expected);
}

function validatePin(pin) {
  const p = String(pin == null ? '' : pin).trim();
  if (p.length < MIN_PIN_LENGTH) return `Use at least ${MIN_PIN_LENGTH} characters.`;
  if (p.length > 64) return 'Use 64 characters or fewer.';
  if (/^(.)\1+$/.test(p)) return 'Avoid repeating one character.';
  if ('01234567890123456789'.includes(p) || '98765432109876543210'.includes(p)) return 'Avoid simple sequences like 123456.';
  return null;
}

function createStore({ app, log = console.log }) {
  const file = () => path.join(app.getPath('userData'), 'settings.json');
  const spare = () => `${file()}.bak`;      // a second copy, in case the first gets damaged
  const defaults = () => ({
    machineName: prettyHostname(),
    pinHash: '',
    autoShare: true,
    startAtLogin: process.platform === 'win32',
    keepAwake: true,
    shareSound: process.platform === 'win32',
    clipboardSync: true,
    notifyOnConnect: true,
    autoUpdate: true,
    lastVersion: '',
    macSoundIn: '',          // the version of Ghost that macOS last let hear this Mac's sound
    recent: [],              // the last devices that connected: { name, kind, address, at, until }
    migratedFromNeonJump: false
  });
  let settings = defaults();

  function writeFileAtomic(target, text) {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const tmp = `${target}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, text);
    fs.renameSync(tmp, target);
  }

  // True when the settings are safely on disk.
  function persist() {
    const text = JSON.stringify(settings, null, 2);
    try { writeFileAtomic(file(), text); } catch (err) { log(`Could not save settings: ${err.message}`); return false; }
    try { writeFileAtomic(spare(), text); } catch (err) { log(`Could not save the spare settings: ${err.message}`); }
    return true;
  }

  // → the settings in a file, or null when it is missing or damaged (a power cut can do that).
  function read(name) {
    try {
      const o = JSON.parse(fs.readFileSync(name, 'utf8'));
      return o && typeof o === 'object' && !Array.isArray(o) ? o : null;
    } catch (err) {
      if (err.code !== 'ENOENT') log(`${path.basename(name)} is damaged: ${err.message}`);
      return null;
    }
  }

  // NeonJump kept its settings (including the PIN, in plain text) in another folder.
  async function migrateFromNeonJump() {
    if (settings.migratedFromNeonJump) return null;
    const appData = app.getPath('appData');
    const candidates = ['neonjump-desktop', 'NeonJump', 'neonjump'].map((d) => path.join(appData, d, 'settings.json'));
    for (const oldFile of candidates) {
      let old;
      try { old = JSON.parse(fs.readFileSync(oldFile, 'utf8')); } catch { continue; }
      const result = { from: oldFile, name: false, pin: false };
      const oldDefaultId = (os.hostname() || 'my-pc').toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 32);
      const oldId = cleanName(old.machineId);
      if (oldId && oldId !== oldDefaultId) { settings.machineName = oldId; result.name = true; }
      const oldPin = String(old.pin || '').trim();
      if (oldPin.length >= MIN_PIN_LENGTH) {
        settings.pinHash = await hashPin(oldPin);
        result.pin = true;
      }
      if (typeof old.autoHost === 'boolean') settings.autoShare = old.autoHost;
      if (typeof old.startWithWindows === 'boolean') settings.startAtLogin = old.startWithWindows;
      settings.migratedFromNeonJump = true;
      persist();
      // Don't leave the old PIN lying around in plain text.
      try {
        delete old.pin;
        old.movedToGhost = true;
        writeFileAtomic(oldFile, JSON.stringify(old, null, 2));
      } catch (err) { log(`Could not tidy NeonJump settings: ${err.message}`); }
      log(`Moved settings from NeonJump (${oldFile}); name: ${result.name}, PIN: ${result.pin}`);
      return result;
    }
    settings.migratedFromNeonJump = true;
    persist();
    return null;
  }

  return {
    get settings() { return settings; },

    async load() {
      let fromDisk = read(file());
      if (!fromDisk) {
        fromDisk = read(spare());
        if (fromDisk) log('Settings were restored from the spare copy');
      }
      settings = { ...defaults(), ...fromDisk };
      if (!Array.isArray(settings.recent)) settings.recent = [];
      // Never keep a plain-text PIN from an older build.
      if (settings.pin) {
        if (String(settings.pin).trim().length >= MIN_PIN_LENGTH && !settings.pinHash) settings.pinHash = await hashPin(String(settings.pin).trim());
        delete settings.pin;
        persist();
      }
      const migrated = await migrateFromNeonJump();
      return { firstRun: !fromDisk, migrated };
    },

    save(patch) {
      const p = patch && typeof patch === 'object' ? patch : {};
      if ('machineName' in p) settings.machineName = cleanName(p.machineName) || prettyHostname();
      for (const k of ['autoShare', 'startAtLogin', 'keepAwake', 'shareSound', 'clipboardSync', 'notifyOnConnect', 'autoUpdate']) {
        if (k in p) settings[k] = !!p[k];
      }
      persist();
      return settings;
    },

    async setPin(pin) {
      const problem = validatePin(pin);
      if (problem) return { ok: false, error: problem };
      settings.pinHash = await hashPin(String(pin).trim());
      return persist() ? { ok: true } : { ok: false, error: 'The PIN works for now but couldn’t be saved. Check that the disk isn’t full.' };
    },

    /** Writes down that a device connected (or, a moment ago, left). Newest first, on this computer only. */
    remember({ name, kind, address }, at, until = 0) {
      const others = settings.recent.filter((r) => r.at !== at && !(r.name === name && r.address === address));
      this.note({ recent: [{ name, kind, address, at, until }, ...others].slice(0, 5) });
    },

    /** Things Ghost remembers for itself, such as which version ran last. */
    note(facts) {
      Object.assign(settings, facts);
      persist();
    },

    hasPin() { return !!settings.pinHash; },

    async verifyPin(pin) {
      if (!settings.pinHash) return false;
      try { return await checkPin(String(pin || '').trim(), settings.pinHash); } catch { return false; }
    }
  };
}

module.exports = { createStore, validatePin, MIN_PIN_LENGTH };
