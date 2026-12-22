// Ghost: keeps itself up to date.
//
// Every few hours Ghost asks GitHub whether a newer release of Ghost exists.
// On Windows it downloads the new installer in the background, checks that the
// file is exactly the one GitHub published (SHA-256), and installs it quietly
// when nobody is connected (or straight away when you press "Update now").
// The installer restarts Ghost by itself, and connected devices reconnect.
// On Mac and Linux, Ghost tells you an update is ready and opens the download page.
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { pipeline } = require('stream/promises');

const REPO = 'ExNihilo34/Ghost';
// GHOST_UPDATE_TEST=1 with GHOST_UPDATE_API lets a test point Ghost at a pretend GitHub.
const API = (process.env.GHOST_UPDATE_TEST === '1' && process.env.GHOST_UPDATE_API) || `https://api.github.com/repos/${REPO}`;
const FIRST_CHECK_MS = 2 * 60 * 1000;          // shortly after start-up
const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;     // then every 6 hours
const INSTALL_LOOK_MS = 60 * 1000;             // how often to see if it's a good moment to install
const QUIET_BEFORE_INSTALL_MS = 3 * 60 * 1000; // nobody connected for this long first
const INSTALLER_DONE_MS = 5000;                // still running this long after the installer ended: it didn't work

/** "1.10.2" → [1, 10, 2]; anything else → null. */
function parseVersion(v) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(v || '').trim());
  return m ? m.slice(1).map(Number) : null;
}
/** Is version a newer than version b? */
function isNewer(a, b) {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) return false;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

/** Which file of a release this computer needs. */
function pickAsset(assets, version, platform, arch) {
  const list = Array.isArray(assets) ? assets : [];
  const named = (re) => list.find((a) => a && re.test(String(a.name || '')));
  if (platform === 'win32') return named(new RegExp(`^Ghost-Setup-${version.replace(/\./g, '\\.')}\\.exe$`));
  if (platform === 'darwin') return arch === 'arm64' ? named(/-arm64\.dmg$/) : named(/^Ghost-[\d.]+\.dmg$/);
  return named(/\.AppImage$/) || named(/\.deb$/);
}

/**
 * @param {object} o
 * @param {string} o.version          the running version
 * @param {string} o.platform         process.platform
 * @param {string} o.arch             process.arch
 * @param {string} o.dir              folder for downloads
 * @param {() => boolean} o.isPackaged  only installed copies update themselves
 * @param {() => boolean} o.autoInstall  the "Update automatically" setting
 * @param {() => string} o.getToken   optional GitHub key (for a private repo)
 * @param {() => string|null} [o.skipVersion]  a version that failed to start here
 * @param {() => boolean} o.isBusy    is a device connected right now?
 * @param {() => void} o.beforeInstall  called just before the installer starts
 * @param {(state) => void} o.onChange
 * @param {(msg: string) => void} o.log
 * @param {typeof fetch} [o.fetch]
 * @param {typeof spawn} [o.spawn]
 */
function createUpdater(o) {
  const doFetch = o.fetch || fetch;
  const start = o.spawn || spawn;
  let state = { phase: 'idle', current: o.version, latest: null, notes: '', page: '', progress: 0, error: '', checkedAt: 0 };
  let file = null;          // the verified installer, ready to run
  let checking = null;
  let quietSince = Date.now();
  let timers = [];
  let failed = null;        // a version whose installer ended without replacing this one

  function set(patch) {
    state = { ...state, ...patch };
    try { o.onChange(snapshot()); } catch { /* ignore */ }
  }
  function snapshot() { return { ...state }; }

  function headers(extra) {
    const h = { 'User-Agent': `Ghost/${o.version}`, 'X-GitHub-Api-Version': '2022-11-28', ...extra };
    const token = String((o.getToken && o.getToken()) || '').trim();
    if (token) h.Authorization = `Bearer ${token}`;
    return h;
  }

  async function latestRelease() {
    const res = await doFetch(`${API}/releases/latest`, { headers: headers({ Accept: 'application/vnd.github+json' }) });
    if (res.status === 404) {
      // A private repo looks empty without a key; a public one simply has no release yet.
      const hasKey = !!String((o.getToken && o.getToken()) || '').trim();
      return { none: true, why: hasKey ? 'No release found.' : 'No release found yet (or the repo is private and Ghost has no key).' };
    }
    if (res.status === 401 || res.status === 403) throw new Error(res.status === 401 ? 'GitHub turned down the update key.' : 'GitHub asked Ghost to slow down. It tries again later.');
    if (!res.ok) throw new Error(`GitHub answered ${res.status}.`);
    return res.json();
  }

  // Downloads a release file. For a private repo the key is needed for GitHub's
  // own address only, never for the storage server it redirects to.
  async function download(asset, target) {
    let url = `${API}/releases/assets/${asset.id}`;
    let res = await doFetch(url, { headers: headers({ Accept: 'application/octet-stream' }), redirect: 'manual' });
    for (let hop = 0; hop < 5 && res.status >= 300 && res.status < 400; hop++) {
      const next = res.headers.get('location');
      if (!next) break;
      url = new URL(next, url).toString();
      res = await doFetch(url, { headers: { 'User-Agent': `Ghost/${o.version}` }, redirect: 'manual' });
    }
    if (!res.ok || !res.body) throw new Error(`Download failed (${res.status}).`);
    const total = Number(res.headers.get('content-length')) || asset.size || 0;
    const tmp = `${target}.part`;
    const hash = crypto.createHash('sha256');
    let got = 0;
    let lastPush = 0;
    async function* measured() {
      for await (const chunk of res.body) {
        const buf = Buffer.from(chunk);
        hash.update(buf);
        got += buf.length;
        if (total && Date.now() - lastPush > 500) { lastPush = Date.now(); set({ progress: got / total }); }
        yield buf;
      }
    }
    try { await pipeline(measured, fs.createWriteStream(tmp)); } catch (err) {
      fs.rmSync(tmp, { force: true });
      throw err.code === 'ENOSPC' ? new Error('The disk is full, so the update couldn’t be downloaded.') : err;
    }
    const sha = hash.digest('hex');
    const want = /^sha256:([0-9a-f]{64})$/i.exec(String(asset.digest || ''));
    if (!want) {
      fs.rmSync(tmp, { force: true });
      throw new Error('GitHub didn’t publish a fingerprint for this download, so Ghost won’t install it.');
    }
    if (want[1].toLowerCase() !== sha) {
      fs.rmSync(tmp, { force: true });
      throw new Error('The download was damaged (its fingerprint didn’t match). Ghost tries again later.');
    }
    if (asset.size && got !== asset.size) {
      fs.rmSync(tmp, { force: true });
      throw new Error('The download was cut short. Ghost tries again later.');
    }
    fs.renameSync(tmp, target);
    return target;
  }

  async function check({ manual = false } = {}) {
    if (checking) return checking;
    checking = (async () => {
      if (!o.isPackaged()) {
        set({ phase: 'dev', checkedAt: Date.now(), error: '' });
        return snapshot();
      }
      if (state.phase === 'installing') return snapshot();
      set({ phase: 'checking', error: '' });
      try {
        const rel = await latestRelease();
        if (rel.none) {
          set({ phase: 'up-to-date', latest: null, checkedAt: Date.now(), error: manual ? rel.why : '' });
          return snapshot();
        }
        const latest = String(rel.tag_name || '').replace(/^v/, '');
        const base = { checkedAt: Date.now(), page: String(rel.html_url || ''), notes: String(rel.body || '').slice(0, 4000) };
        if (rel.draft || rel.prerelease || !isNewer(latest, o.version)) {
          set({ ...base, phase: 'up-to-date', latest: parseVersion(latest) ? latest : null, skipped: null });
          return snapshot();
        }
        // This exact version already failed to start on this PC: wait for the next one.
        if (o.skipVersion && o.skipVersion() === latest) {
          set({ ...base, phase: 'up-to-date', latest: null, skipped: latest });
          return snapshot();
        }
        const asset = pickAsset(rel.assets, latest, o.platform, o.arch);
        if (o.platform !== 'win32' || !asset) {
          // Mac and Linux: show the download page; Ghost can't swap itself there.
          set({ ...base, phase: 'manual', latest });
          return snapshot();
        }
        fs.mkdirSync(o.dir, { recursive: true });
        const target = path.join(o.dir, asset.name);
        if (file !== target || !fs.existsSync(target)) {
          // Tidy older downloads first.
          for (const f of fs.readdirSync(o.dir)) if (f !== asset.name) fs.rmSync(path.join(o.dir, f), { force: true, recursive: true });
          set({ ...base, phase: 'downloading', latest, progress: 0 });
          o.log(`Update: downloading Ghost ${latest}`);
          file = null;
          await download(asset, target);
          file = target;
          o.log(`Update: Ghost ${latest} downloaded and checked`);
        }
        set({ ...base, phase: 'ready', latest, progress: 1 });
        maybeInstall();
        return snapshot();
      } catch (err) {
        o.log(`Update check failed: ${err.message}`);
        set({ phase: file ? 'ready' : 'error', error: err.message, checkedAt: Date.now() });
        return snapshot();
      }
    })();
    try { return await checking; } finally { checking = null; }
  }

  function install(reason) {
    if (!file || !fs.existsSync(file) || o.platform !== 'win32') return false;
    if (state.phase === 'installing') return true;
    o.log(`Update: installing Ghost ${state.latest} (${reason})`);
    set({ phase: 'installing' });
    try { o.beforeInstall && o.beforeInstall(); } catch { /* ignore */ }
    // /S = quiet install. The installer closes Ghost, swaps the files and starts the new Ghost.
    const child = start(file, ['/S', '--update'], { cwd: path.dirname(file), detached: true, stdio: 'ignore', windowsHide: true });
    const didNotWork = (why) => {
      if (state.phase !== 'installing') return;
      failed = state.latest;    // not again by itself, or it would try every minute
      o.log(`Update: ${why}`);
      set({ phase: 'ready', error: `The update didn’t install (${why}). Try Update now again, or restart the PC.` });
    };
    child.on('error', (err) => didNotWork(err.message));
    // A working installer closes this Ghost long before it ends itself.
    child.on('exit', (code) => setTimeout(() => didNotWork(`the installer stopped with code ${code}`), INSTALLER_DONE_MS));
    child.unref();
    return true;
  }

  // Installs by itself only when nobody has been connected for a few minutes.
  function maybeInstall() {
    if (o.isBusy()) { quietSince = Date.now(); return; }
    if (state.phase !== 'ready' || state.latest === failed || !o.autoInstall()) return;
    if (Date.now() - quietSince < QUIET_BEFORE_INSTALL_MS) return;
    install('automatic, nobody connected');
  }

  return {
    get state() { return snapshot(); },
    check,
    install: () => install('asked for'),
    start() {
      timers.push(setTimeout(() => check(), FIRST_CHECK_MS));
      timers.push(setInterval(() => check(), CHECK_EVERY_MS));
      timers.push(setInterval(maybeInstall, INSTALL_LOOK_MS));
    },
    stop() { for (const t of timers) { clearTimeout(t); clearInterval(t); } timers = []; }
  };
}

module.exports = { createUpdater, isNewer, parseVersion, pickAsset };
