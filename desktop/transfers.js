// Ghost: files going to and from the connected device.
//
// Files from the device land in one folder on this computer, never anywhere else, and
// never over an existing file. Files to the device are the ones a person picks in this
// computer's own "Open" window (they see it in the live picture), so a device can never
// look through this computer's files by itself.
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const GB = 1024 * 1024 * 1024;
const MAX_IN = 8 * GB;
const MAX_OUT = 2 * GB;
const MAX_PICTURE = 32 * 1024 * 1024;
const MAX_PICKED = 20;
const MAX_READ = 256 * 1024;

/** A name that is safe on every system: no folders, no reserved names, no odd characters. */
function safeFileName(name) {
  const last = String(name || '').split(/[\\/]/).pop();
  const n = last.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '_').replace(/^[. ]+|[. ]+$/g, '');
  const ext = path.extname(n).slice(0, 20);
  const short = n.length > 120 ? n.slice(0, 120 - ext.length) + ext : n;
  if (!short || /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(short)) return `file-${Date.now()}${ext}`;
  return short;
}

// Opens a new file, adding " (2)", " (3)"... when the name is taken.
async function openNew(dir, name) {
  const ext = path.extname(name);
  const base = name.slice(0, name.length - ext.length);
  for (let i = 1; i < 1000; i++) {
    const file = path.join(dir, i === 1 ? name : `${base} (${i})${ext}`);
    try { return { file, handle: await fs.promises.open(file, 'wx') }; } catch (err) { if (err.code !== 'EEXIST') throw err; }
  }
  throw new Error('There are too many files with that name.');
}

function explain(err) {
  if (err.code === 'ENOSPC') return 'The disk on that computer is full.';
  if (err.code === 'EACCES' || err.code === 'EPERM') return 'That computer didn’t allow saving in its Downloads folder.';
  return 'The file couldn’t be saved.';
}

/**
 * @param {object} o
 * @param {() => string} o.folder           where received files go
 * @param {() => Promise<string[]>} o.pick  lets a person choose files on this computer
 * @param {(file: {name: string, path: string, size: number}) => void} o.onReceived
 * @param {(data: Buffer) => Promise<void>} o.onPicture  a picture to put on the clipboard and paste
 * @param {(msg: string) => void} [o.log]
 */
function createTransfers({ folder, pick, onReceived, onPicture, log = () => {} }) {
  const incoming = new Map();     // id → { handle, file, name, size, got } or { picture: [], size, got }
  const outgoing = new Map();     // id → { handle, name, size }
  let picking = false;

  // ---------- from the device ----------
  async function start({ id, name, size, picture }) {
    const total = Number(size);
    if (!Number.isSafeInteger(total) || total < 0) return { ok: false, error: 'That file has no size.' };
    if (incoming.has(id)) return { ok: false, error: 'That file is already being sent.' };
    if (picture) {
      if (total > MAX_PICTURE) return { ok: false, error: 'Pictures up to 32 MB can be pasted.' };
      incoming.set(id, { picture: [], size: total, got: 0 });
      return { ok: true };
    }
    if (total > MAX_IN) return { ok: false, error: 'Files up to 8 GB can be sent.' };
    try {
      const dir = folder();
      await fs.promises.mkdir(dir, { recursive: true });
      const { file, handle } = await openNew(dir, safeFileName(name));
      incoming.set(id, { handle, file, name: path.basename(file), size: total, got: 0 });
      return { ok: true, savedAs: path.basename(file) };
    } catch (err) {
      log(`Could not save a file: ${err.message}`);
      return { ok: false, error: explain(err) };
    }
  }

  async function abort(id) {
    const job = incoming.get(id);
    if (!job) return { ok: true };
    incoming.delete(id);
    if (job.handle) {
      await job.handle.close().catch(() => {});
      await fs.promises.rm(job.file, { force: true }).catch(() => {});
    }
    return { ok: true };
  }

  async function chunk(id, data) {
    const job = incoming.get(id);
    if (!job) return { ok: false, error: 'Unknown transfer' };
    if (!(data instanceof Uint8Array)) return { ok: false, error: 'No data' };
    if (job.got + data.length > job.size) { await abort(id); return { ok: false, error: 'More data came than expected.' }; }
    job.got += data.length;
    if (job.picture) { job.picture.push(Buffer.from(data)); return { ok: true }; }
    try {
      await job.handle.writeFile(data);
      return { ok: true };
    } catch (err) {
      log(`Could not save ${job.name}: ${err.message}`);
      await abort(id);
      return { ok: false, error: explain(err) };
    }
  }

  async function end(id) {
    const job = incoming.get(id);
    if (!job) return { ok: false, error: 'Unknown transfer' };
    if (job.got !== job.size) { await abort(id); return { ok: false, error: 'The file didn’t arrive completely.' }; }
    incoming.delete(id);
    if (job.picture) {
      try { await onPicture(Buffer.concat(job.picture)); return { ok: true }; } catch (err) { return { ok: false, error: err.message }; }
    }
    try { await job.handle.close(); } catch (err) {
      log(`Could not save ${job.name}: ${err.message}`);
      await fs.promises.rm(job.file, { force: true }).catch(() => {});
      return { ok: false, error: explain(err) };
    }
    log(`Received file (${job.size} bytes)`);
    onReceived({ name: job.name, path: job.file, size: job.size });
    return { ok: true, savedAs: job.name, folder: 'Downloads › Ghost' };
  }

  // ---------- to the device ----------
  async function choose() {
    if (picking) return { ok: false, error: 'The file window is already open on that computer.' };
    picking = true;
    try {
      const files = [];
      for (const file of (await pick()).slice(0, MAX_PICKED)) {
        const name = path.basename(file);
        try {
          const handle = await fs.promises.open(file, 'r');
          const st = await handle.stat();
          if (!st.isFile() || st.size > MAX_OUT) {
            await handle.close();
            if (st.isFile()) files.push({ name, size: st.size, tooBig: true });
            continue;
          }
          const id = crypto.randomUUID();
          outgoing.set(id, { handle, name, size: st.size });
          files.push({ id, name, size: st.size });
        } catch (err) {
          log(`Could not open a picked file: ${err.message}`);
          files.push({ name, size: 0, error: 'That computer couldn’t open this file.' });
        }
      }
      return { ok: true, files };
    } finally { picking = false; }
  }

  async function read(id, offset, length) {
    const job = outgoing.get(id);
    if (!job) return { ok: false, error: 'Unknown transfer' };
    const n = Math.max(0, Math.min(Number(length) || 0, MAX_READ));
    const { bytesRead, buffer } = await job.handle.read(Buffer.allocUnsafeSlow(n), 0, n, Number(offset) || 0);
    return { ok: true, data: new Uint8Array(buffer.buffer, 0, bytesRead) };
  }

  async function close(id, done) {
    const job = outgoing.get(id);
    if (!job) return { ok: true };
    outgoing.delete(id);
    await job.handle.close().catch(() => {});
    if (done) log(`Sent file (${job.size} bytes)`);
    return { ok: true };
  }

  return {
    async receive(op) {
      const id = String(op.id);
      if (op.op === 'start') return start({ ...op, id });
      if (op.op === 'chunk') return chunk(id, op.data);
      if (op.op === 'end') return end(id);
      if (op.op === 'abort') return abort(id);
      return { ok: false };
    },
    async send(op) {
      const id = String(op.id);
      if (op.op === 'pick') return choose();
      if (op.op === 'read') return read(id, op.offset, op.length);
      if (op.op === 'close') return close(id, op.done);
      return { ok: false };
    },
    get busy() { return incoming.size > 0 || outgoing.size > 0; },
    /** The device left: throw away half-received files and let go of the rest. */
    async stop() {
      await Promise.all([...[...incoming.keys()].map(abort), ...[...outgoing.keys()].map((id) => close(id, false))]);
    }
  };
}

module.exports = { createTransfers, safeFileName };
