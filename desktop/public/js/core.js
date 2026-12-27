// Ghost viewer: environment, storage, and the small UI kit every screen uses.
'use strict';

const VERSION = '3.10.0';
// Is version a ("1.10.0") newer than version b ("1.9.3")?
function isNewerVersion(a, b) {
  const x = String(a || '').split('.').map(Number);
  const y = String(b || '').split('.').map(Number);
  if (x.length !== 3 || y.length !== 3 || x.concat(y).some((n) => !Number.isFinite(n))) return false;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}
const DEFAULT_PORT = 3000;
// Where each Ghost version's notes are published (the "What's new" button).
function releasePage(version) { return `https://github.com/ExNihilo34/Ghost/releases/tag/v${encodeURIComponent(version)}`; }

// ---------- Where the viewer is running ----------
const UA = navigator.userAgent || '';
const IS_IOS = /iPad|iPhone|iPod/.test(UA) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const IS_IPAD = IS_IOS && !/iPhone|iPod/.test(UA);
const IS_ANDROID = /Android/i.test(UA);
const IS_MAC = !IS_IOS && /Mac/i.test(navigator.platform || UA);
const IS_WINDOWS = /Win/i.test(navigator.platform || UA);
const IS_TOUCH_DEVICE = IS_IOS || IS_ANDROID ||
  (matchMedia('(pointer: coarse)').matches && !matchMedia('(any-pointer: fine)').matches);
const IS_CAPACITOR = !!(window.Capacitor && typeof window.Capacitor.isNativePlatform === 'function' && window.Capacitor.isNativePlatform());
const IS_STANDALONE = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const PARAMS = new URLSearchParams(location.search);
const IS_LOCAL = PARAMS.get('local') === '1';           // opened from Ghost on the PC itself
const SERVED = !IS_CAPACITOR && /^https?:$/.test(location.protocol) && !!location.host;
const REDUCED_MOTION = matchMedia('(prefers-reduced-motion: reduce)').matches;
const APPLE = IS_MAC || IS_IOS;

// ---------- Storage ----------
const store = {
  get(key, fallback) {
    try {
      const v = localStorage.getItem(key);
      return v == null ? fallback : JSON.parse(v);
    } catch { return fallback; }
  },
  set(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; }
  },
  getRaw(key) { try { return localStorage.getItem(key); } catch { return null; } },
  setRaw(key, value) { try { localStorage.setItem(key, value); return true; } catch { return false; } },
  remove(key) { try { localStorage.removeItem(key); } catch { /* ignore */ } }
};

const DEFAULT_SETTINGS = {
  view: 'grid',            // grid | list
  inputMode: 'touch',      // touch | trackpad (phones and tablets)
  pointerSpeed: 1,         // trackpad mode speed
  reverseScroll: false,
  macShortcuts: true,      // this device's own shortcuts (⌘C or Ctrl+C) work on any computer
  quality: 'auto',         // auto | sharp | smooth | saver
  sound: true,
  showStats: false,
  rain: true,
  scale: 'fit',            // fit | fill | actual (computers)
  localCursor: 'dot',      // dot | arrow | none
  clipboardSync: true,
  keepAwake: true,
  typeMode: 'keys',        // keys | text: how the on-screen keyboard types
  codec: 'auto',           // auto | h264 | vp9 | av1 | vp8
  deviceName: '',
  startWith: ''            // the computer to connect to when Ghost opens (its id)
};

const settings = (() => {
  const saved = store.get('ghost.settings', {});
  const out = { ...DEFAULT_SETTINGS };
  if (saved && typeof saved === 'object') {
    for (const k of Object.keys(DEFAULT_SETTINGS)) {
      if (typeof saved[k] === typeof DEFAULT_SETTINGS[k]) out[k] = saved[k];
    }
  }
  return out;
})();

function saveSettings(patch) {
  Object.assign(settings, patch || {});
  store.set('ghost.settings', settings);
}

// ---------- Computers ----------
function uid() {
  const a = new Uint8Array(8);
  crypto.getRandomValues(a);
  return Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
}

function cleanComputer(c) {
  return {
    id: String(c.id || uid()),
    name: String(c.name || '').slice(0, 60),
    addr: String(c.addr || ''),
    pin: typeof c.pin === 'string' ? c.pin : '',
    pinKind: c.pinKind === 'text' ? 'text' : 'digits',
    favorite: !!c.favorite,
    lastUsed: Number(c.lastUsed) || 0,
    created: Number(c.created) || Date.now(),
    auto: !!c.auto,
    // Network card addresses of the PC (for waking it), and the zoom last used on this device.
    macs: Array.isArray(c.macs) ? c.macs.filter((m) => /^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/.test(m)).slice(0, 4) : [],
    view: c.view && Number.isFinite(c.view.zoom) ? { zoom: Number(c.view.zoom), cx: Number(c.view.cx) || 0.5, cy: Number(c.view.cy) || 0.5 } : null,
    // The Ghost version this device last saw on the PC, to say when it has updated.
    seen: typeof c.seen === 'string' && /^\d+\.\d+\.\d+$/.test(c.seen) ? c.seen : '',
    // What it runs (Windows, macOS, Linux), and whether to fit its screen to this device each time.
    platform: ['win32', 'darwin', 'linux'].includes(c.platform) ? c.platform : '',
    autoFit: !!c.autoFit,
    // The shape of its screen (width divided by height), so its picture in the list isn't cropped.
    shape: Number(c.shape) > 0.3 && Number(c.shape) < 6 ? Number(c.shape) : 0
  };
}

let computers = (() => {
  const list = store.get('ghost.computers', null);
  return Array.isArray(list) ? list.filter((c) => c && typeof c.addr === 'string' && c.addr).map(cleanComputer) : [];
})();

function saveComputers() { store.set('ghost.computers', computers); }
function findComputer(id) { return computers.find((c) => c.id === id) || null; }
function computerByOrigin(origin) { return computers.find((c) => c.addr === origin) || null; }

function thumbKey(id) { return `ghost.thumb.${id}`; }

// Live status of each computer: { state, info, at }. Not saved.
const statuses = new Map();

// ---------- Addresses ----------
// What people type: "100.101.102.103", "study-pc", "study-pc:3000",
// "study-pc.tail1234.ts.net", or a full link. Returns the web addresses to try, best first.
function parseAddress(input) {
  let s = String(input || '').trim().replace(/\s+/g, '');
  if (!s) return null;
  const schemes = { http: 'http', https: 'https', ws: 'http', wss: 'https' };
  let scheme = null;
  const m = s.match(/^([a-z]+):\/\//i);
  if (m) {
    scheme = schemes[m[1].toLowerCase()];
    if (!scheme) return null;
    s = s.slice(m[0].length);
  }
  s = s.replace(/[/?#].*$/, '');
  let url;
  try { url = new URL(`http://${s}`); } catch { return null; }
  const host = url.hostname;
  if (!host || host.length > 253) return null;
  if (!/^\[[0-9a-f:.]+\]$/i.test(host) && !/^[a-z0-9.-]+$/i.test(host)) return null;
  const explicitPort = /:\d+$/.test(s) ? Number(s.match(/:(\d+)$/)[1]) : null;
  if (explicitPort != null && (explicitPort < 1 || explicitPort > 65535)) return null;
  const isTailnetName = /\.ts\.net$/i.test(host);
  const withPort = (sch, port) => {
    const def = (sch === 'https' && port === 443) || (sch === 'http' && port === 80);
    return `${sch}://${host}${def ? '' : `:${port}`}`;
  };
  const list = [];
  if (scheme === 'https') list.push(withPort('https', explicitPort || 443));
  else if (scheme === 'http') list.push(withPort('http', explicitPort || DEFAULT_PORT));
  else if (explicitPort) {
    if ([443, 8443, 10000].includes(explicitPort)) list.push(withPort('https', explicitPort));
    list.push(withPort('http', explicitPort));
  } else {
    if (isTailnetName) list.push(withPort('https', 443));
    list.push(withPort('http', DEFAULT_PORT));
  }
  return { host, candidates: [...new Set(list)] };
}

function prettyAddress(origin) {
  return String(origin || '')
    .replace(/^http:\/\/(.*):3000$/, '$1')
    .replace(/^https:\/\//, '')
    .replace(/^http:\/\//, '');
}

function wsUrl(origin) { return `${origin.replace(/^http/, 'ws')}/`; }

// A page opened over https can't reach plain http addresses (browsers block it).
function blockedByPage(origin) {
  return location.protocol === 'https:' && /^http:/.test(origin) && !/^http:\/\/(localhost|127\.0\.0\.1)(:|$)/.test(origin);
}

// Is a Ghost PC answering at this address?
// → { state: online | busy | paused | outdated | offline | blocked, info }
async function probe(origin, timeoutMs = 4500) {
  if (blockedByPage(origin)) return { state: 'blocked', info: null };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    let res = null;
    try {
      res = await fetch(`${origin}/api/info`, { cache: 'no-store', credentials: 'omit', signal: ctrl.signal });
    } catch (err) {
      if (ctrl.signal.aborted) return { state: 'offline', info: null };
      // Something may be answering that isn't Ghost (an older NeonJump, for example).
      try {
        await fetch(`${origin}/`, { mode: 'no-cors', cache: 'no-store', credentials: 'omit', signal: ctrl.signal });
        return { state: 'outdated', info: null };
      } catch { return { state: 'offline', info: null }; }
    }
    let info = null;
    try { info = res.ok ? await res.json() : null; } catch { info = null; }
    if (!info || info.app !== 'ghost') return { state: 'outdated', info: null };
    return { state: info.busy ? 'busy' : info.sharing ? 'online' : 'paused', info };
  } finally {
    clearTimeout(timer);
  }
}

// Try each candidate address and keep the first that answers.
async function resolveAddress(parsed) {
  let first = null;
  for (const origin of parsed.candidates) {
    const r = await probe(origin);
    if (!first) first = { origin, ...r };
    if (r.state !== 'offline' && r.state !== 'blocked') return { origin, ...r };
  }
  return first;
}

// ---------- This device ----------
function browserName() {
  if (IS_CAPACITOR) return 'Ghost app';
  if (/Edg\//.test(UA)) return 'Edge';
  if (/CriOS|Chrome\//.test(UA)) return 'Chrome';
  if (/FxiOS|Firefox\//.test(UA)) return 'Firefox';
  if (/Safari\//.test(UA)) return 'Safari';
  return '';
}

function defaultDeviceName() {
  if (IS_IOS) return IS_IPAD ? 'iPad' : 'iPhone';
  if (IS_ANDROID) return /Mobile/.test(UA) ? 'Android phone' : 'Android tablet';
  if (IS_MAC) return 'Mac';
  if (IS_WINDOWS) return 'Windows PC';
  if (/CrOS/.test(UA)) return 'Chromebook';
  if (/Linux/.test(UA)) return 'Linux computer';
  return 'Computer';
}

function deviceInfo() {
  const kind = IS_IOS ? (IS_IPAD ? 'tablet' : 'phone') : IS_ANDROID ? (/Mobile/.test(UA) ? 'phone' : 'tablet') : 'computer';
  return { name: (settings.deviceName || '').trim() || defaultDeviceName(), kind, browser: browserName() };
}

// ---------- Little helpers ----------
const $ = (id) => document.getElementById(id);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else if (k === 'value') el.value = v;
      else if (k === 'checked') el.checked = !!v;
      else if (v === true) el.setAttribute(k, '');
      else el.setAttribute(k, String(v));
    }
  }
  el.append(...present(children));
  return el;
}

// Empty spots (null, false) are skipped, so parts of a page can be optional.
const present = (children) => children.flat(Infinity).filter((c) => c != null && c !== false);
/** Replaces what is inside an element. */
function fill(el, ...children) { el.replaceChildren(...present(children)); }

const SVG_NS = 'http://www.w3.org/2000/svg';
function icon(name, cls) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  if (cls) svg.setAttribute('class', cls);
  svg.setAttribute('aria-hidden', 'true');
  if (name === 'ghost-mark') svg.setAttribute('viewBox', '0 0 64 64');
  const use = document.createElementNS(SVG_NS, 'use');
  use.setAttribute('href', `#${name}`);
  svg.append(use);
  return svg;
}

function timeAgo(ts) {
  if (!ts) return '';
  const s = Math.max(0, (Date.now() - ts) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  const d = Math.floor(s / 86400);
  if (d === 1) return 'yesterday';
  if (d < 30) return `${d} days ago`;
  return new Date(ts).toLocaleDateString();
}

function formatBytes(n) {
  if (!Number.isFinite(n)) return '';
  if (n < 1024) return `${n} B`;
  const u = ['KB', 'MB', 'GB', 'TB'];
  let i = -1;
  do { n /= 1024; i++; } while (n >= 1024 && i < u.length - 1);
  return `${n < 10 ? n.toFixed(1) : Math.round(n)} ${u[i]}`;
}

// ---------- Clipboard on this device ----------
// Works over plain http too: falls back to the old copy command, which browsers
// allow during a tap or key press.
function copyWithCommand(text) {
  const active = document.activeElement;
  const ta = h('textarea', { class: 'copy-buffer', inputmode: 'none', 'aria-hidden': 'true' });
  ta.value = text;
  document.body.append(ta);
  ta.focus({ preventScroll: true });
  ta.select();
  try { ta.setSelectionRange(0, text.length); } catch { /* ignore */ }
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { /* not copied */ }
  ta.remove();
  if (active && typeof active.focus === 'function' && active !== document.body) {
    try { active.focus({ preventScroll: true }); } catch { /* ignore */ }
  }
  return ok;
}

async function copyText(text) {
  if (navigator.clipboard && window.isSecureContext) {
    try { await navigator.clipboard.writeText(text); return true; } catch { /* fall back */ }
  }
  return copyWithCommand(text);
}

// ---------- Toasts ----------
// Opens a web page outside the viewer (a new browser tab; Safari from the phone app).
function openLink(url) {
  const a = h('a', { href: url, target: '_blank', rel: 'noopener noreferrer', style: 'display:none' });
  document.body.append(a);
  a.click();
  a.remove();
}

function toast(message, opts = {}) {
  const box = $('toasts');
  if (opts.id) {
    const old = box.querySelector(`[data-toast="${opts.id}"]`);
    if (old) old.remove();
  }
  const kind = opts.type || 'ok';
  const t = h('div', { class: `toast ${kind}`, role: kind === 'error' ? 'alert' : 'status', 'data-toast': opts.id || null });
  t.append(opts.spinner ? h('span', { class: 'spinner' }) : icon(opts.icon || (kind === 'error' || kind === 'warn' ? 'i-alert' : kind === 'info' ? 'i-info' : 'i-check')));
  const body = h('div', { class: 'toast-body' });
  const text = h('div', { class: 'toast-text' }, message);
  body.append(text);
  let bar = null;
  if (opts.progress) {
    bar = h('i');
    body.append(h('div', { class: 'progress' }, bar));
  }
  t.append(body);
  let timer = null;
  const dismiss = () => {
    clearTimeout(timer);
    if (!t.isConnected || t.classList.contains('leaving')) return;
    t.classList.add('leaving');
    setTimeout(() => t.remove(), 200);
  };
  if (opts.action) {
    t.append(h('button', {
      class: 'btn btn-sm btn-quiet toast-action',
      type: 'button',
      onclick: (e) => { e.stopPropagation(); dismiss(); opts.action.onClick(); }
    }, opts.action.label));
  }
  box.append(t);
  while (box.children.length > 3) box.firstElementChild.remove();
  const arm = (ms) => {
    clearTimeout(timer);
    if (ms > 0) timer = setTimeout(dismiss, ms);
  };
  arm(opts.duration != null ? opts.duration : kind === 'error' ? 6500 : opts.action ? 6000 : 3200);
  return {
    el: t,
    dismiss,
    text(s) { text.textContent = s; },
    progress(p) { if (bar) bar.style.width = `${Math.round(clamp(p, 0, 1) * 100)}%`; },
    done(s, ms = 3500) {
      if (s) text.textContent = s;
      const sp = t.querySelector('.spinner');
      if (sp) sp.replaceWith(icon('i-check'));
      const act = t.querySelector('.toast-action');
      if (act) act.remove();          // nothing left to cancel
      if (bar) bar.parentElement.remove();
      t.className = 'toast ok';
      arm(ms);
    },
    fail(s, ms = 6500) {
      if (s) text.textContent = s;
      const sp = t.querySelector('.spinner');
      if (sp) sp.replaceWith(icon('i-alert'));
      if (bar) bar.parentElement.remove();
      t.className = 'toast error';
      arm(ms);
    }
  };
}

// ---------- Dialogs ----------
const openDialogs = [];

function overlayOpen() {
  return openDialogs.length > 0 || !$('menu').hidden;
}

/**
 * @param {object} o
 * @param {string} o.title
 * @param {string|Node} [o.subtitle]
 * @param {Node[]} [o.body]
 * @param {Node[]} [o.foot]
 * @param {boolean} [o.dismissable=true]
 * @param {(result:any)=>void} [o.onClose]
 */
function openDialog(o) {
  const titleId = `dlg-${uid()}`;
  const close = (result) => {
    if (!scrim.isConnected || scrim.classList.contains('closing')) return;
    const i = openDialogs.indexOf(api);
    if (i !== -1) openDialogs.splice(i, 1);
    scrim.classList.add('closing');
    document.removeEventListener('keydown', onKey, true);
    setTimeout(() => scrim.remove(), 190);
    if (prevFocus && typeof prevFocus.focus === 'function' && prevFocus.isConnected) {
      try { prevFocus.focus({ preventScroll: true }); } catch { /* ignore */ }
    }
    if (o.onClose) o.onClose(result);
    resolveClosed(result);
  };
  let resolveClosed;
  const closed = new Promise((r) => { resolveClosed = r; });
  const prevFocus = document.activeElement;

  const head = h('div', { class: 'dialog-head' },
    h('div', { class: 'dialog-titles' },
      h('h2', { id: titleId }, o.title),
      o.subtitle ? h('p', null, o.subtitle) : null),
    o.dismissable === false ? null : h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close', onclick: () => close(null) }, icon('i-x')));
  const dlg = h('div', { class: `dialog ${o.className || ''}`, role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId },
    head,
    h('div', { class: 'dialog-body' }, o.body || []),
    o.foot && o.foot.length ? h('div', { class: 'dialog-foot' }, o.foot) : null);
  const scrim = h('div', { class: 'scrim' }, dlg);
  let downOnScrim = false;
  scrim.addEventListener('pointerdown', (e) => { downOnScrim = e.target === scrim; });
  scrim.addEventListener('click', (e) => {
    if (e.target === scrim && downOnScrim && o.dismissable !== false) close(null);
  });

  function onKey(e) {
    if (openDialogs[openDialogs.length - 1] !== api) return;
    if (e.key === 'Escape' && o.dismissable !== false) { e.preventDefault(); e.stopPropagation(); close(null); return; }
    if (e.key === 'Tab') {
      const items = [...dlg.querySelectorAll('button, input, textarea, select, [tabindex]:not([tabindex="-1"])')]
        .filter((x) => !x.disabled && x.offsetParent !== null);
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
  }
  // Keys typed in a dialog reach its own boxes and buttons, but nothing behind it.
  scrim.addEventListener('keydown', (e) => e.stopPropagation());
  document.addEventListener('keydown', onKey, true);

  document.body.append(scrim);
  const api = { el: dlg, close, closed };
  openDialogs.push(api);
  closeMenu();
  requestAnimationFrame(() => {
    const target = o.focus === false ? null : o.focus || dlg.querySelector('[autofocus]') || (IS_TOUCH_DEVICE ? null : dlg.querySelector('input, textarea'));
    if (target) { try { target.focus({ preventScroll: true }); } catch { /* ignore */ } }
  });
  return api;
}

function confirmDialog({ title, message, confirm = 'OK', cancel = 'Cancel', danger = false }) {
  return new Promise((resolve) => {
    let result = false;
    const d = openDialog({
      title,
      subtitle: message,
      foot: [
        h('button', { class: 'btn btn-quiet', type: 'button', onclick: () => d.close() }, cancel),
        h('button', { class: `btn ${danger ? 'btn-danger' : 'btn-primary'}`, type: 'button', autofocus: true, onclick: () => { result = true; d.close(); } }, confirm)
      ],
      onClose: () => resolve(result)
    });
  });
}

// ---------- Form pieces ----------
function field({ label, input, hint, error }) {
  return h('label', { class: 'field' },
    h('span', { class: 'label' }, label),
    input,
    hint ? h('span', { class: 'hint' }, hint) : null,
    error || null);
}

function passwordInput(attrs) {
  const input = h('input', { class: 'input', type: 'password', autocomplete: 'off', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false', ...attrs });
  const btn = h('button', { class: 'icon-btn reveal', type: 'button', 'aria-label': 'Show', title: 'Show' }, icon('i-eye'));
  btn.addEventListener('click', (e) => {
    e.preventDefault();
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    fill(btn, icon(show ? 'i-eye-off' : 'i-eye'));
    btn.setAttribute('aria-label', show ? 'Hide' : 'Show');
    input.focus({ preventScroll: true });
  });
  return { wrap: h('div', { class: 'input-wrap' }, input, btn), input };
}

function switchControl(checked, onChange, label) {
  const input = h('input', { type: 'checkbox', role: 'switch', checked, 'aria-label': label || null });
  input.addEventListener('change', () => onChange(input.checked));
  return h('span', { class: 'switch' }, input, h('span', { class: 'track' }));
}

function segmented(options, value, onChange, label) {
  const wrap = h('div', { class: 'seg', role: 'radiogroup', 'aria-label': label || null });
  for (const opt of options) {
    const b = h('button', { type: 'button', role: 'radio', 'aria-checked': String(opt.value === value), class: opt.value === value ? 'on' : null, title: opt.title || null },
      opt.icon ? icon(opt.icon) : null, opt.label);
    b.addEventListener('click', () => {
      for (const x of wrap.children) { x.classList.remove('on'); x.setAttribute('aria-checked', 'false'); }
      b.classList.add('on');
      b.setAttribute('aria-checked', 'true');
      onChange(opt.value);
    });
    wrap.append(b);
  }
  return wrap;
}

function settingRow(title, sub, control) {
  return h('div', { class: 'row' },
    h('div', { class: 'row-text' }, h('div', { class: 'row-title' }, title), sub ? h('div', { class: 'row-sub' }, sub) : null),
    control);
}

// ---------- Pop-up menus ----------
let menuState = null;

function closeMenu() {
  const m = $('menu');
  if (!m || m.hidden) return;
  m.hidden = true;
  m.replaceChildren();
  if (menuState) {
    document.removeEventListener('pointerdown', menuState.onDown, true);
    document.removeEventListener('keydown', menuState.onKey, true);
    window.removeEventListener('resize', menuState.onResize);
    if (menuState.anchor) menuState.anchor.classList.remove('active');
    const cb = menuState.onClose;
    menuState = null;
    if (cb) cb();
  }
}

function menuItem({ icon: ic, label, sub, keys, checked, danger, onClick, keepOpen, disabled }) {
  const b = h('button', {
    class: `menu-item${danger ? ' danger' : ''}${checked ? ' on' : ''}`,
    type: 'button',
    role: checked == null ? 'menuitem' : 'menuitemcheckbox',
    'aria-checked': checked == null ? null : String(!!checked),
    disabled: !!disabled
  },
  ic ? icon(ic) : null,
  h('span', { class: 'mi-text' }, label, sub ? h('span', { class: 'mi-sub' }, sub) : null),
  keys ? h('span', { class: 'mi-keys' }, keys) : null,
  checked != null ? icon('i-check', 'mi-check') : null);
  b.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!keepOpen) closeMenu();
    if (onClick) onClick(e);
  });
  return b;
}

const menuTitle = (text) => h('div', { class: 'menu-title' }, text);
const menuSep = () => h('div', { class: 'menu-sep', role: 'separator' });

/** Open a menu next to `anchor` (an element, or {x, y}). `content` is a list of nodes. */
function openMenu(anchor, content, opts = {}) {
  const wasFor = menuState && menuState.anchor;
  closeMenu();
  if (anchor instanceof Element && wasFor === anchor && !opts.force) return null; // tapping the button again closes it
  const m = $('menu');
  fill(m, content);
  m.className = `menu panel ${opts.className || ''}`;
  // Screen readers only expect choices inside a "menu". One with switches or figures in it is a small window.
  const mixed = !!m.querySelector('[role="radiogroup"], [role="switch"], .stat');
  m.setAttribute('role', mixed ? 'dialog' : 'menu');
  if (mixed) {
    for (const item of m.querySelectorAll('.menu-item')) item.setAttribute('role', item.hasAttribute('aria-checked') ? 'checkbox' : 'button');
  }
  const title = m.querySelector('.menu-title');
  m.setAttribute('aria-label', title ? title.textContent : 'Menu');
  m.hidden = false;
  m.style.left = '0px';
  m.style.top = '0px';
  const place = () => {
    const mw = m.offsetWidth;
    const mh = m.offsetHeight;
    const vw = window.innerWidth;
    const vh = (window.visualViewport ? window.visualViewport.height : window.innerHeight);
    let x;
    let y;
    if (anchor instanceof Element) {
      const r = anchor.getBoundingClientRect();
      x = r.left + r.width / 2 - mw / 2;
      y = r.bottom + 8;
      if (y + mh > vh - 8 && r.top - 8 - mh > 8) y = r.top - 8 - mh;
    } else {
      x = anchor.x;
      y = anchor.y;
      if (x + mw > vw - 8) x = anchor.x - mw;
      if (y + mh > vh - 8) y = anchor.y - mh;
    }
    m.style.left = `${clamp(x, 8, Math.max(8, vw - mw - 8))}px`;
    m.style.top = `${clamp(y, 8, Math.max(8, vh - mh - 8))}px`;
  };
  place();
  const onDown = (e) => {
    if (m.contains(e.target)) return;
    if (anchor instanceof Element && anchor.contains(e.target)) return; // the button's click toggles it
    closeMenu();
    // The tap that closes a menu shouldn't also press whatever is under it.
    e.stopPropagation();
    const swallow = (ev) => { ev.stopPropagation(); ev.preventDefault(); };
    document.addEventListener('click', swallow, { capture: true, once: true });
    setTimeout(() => document.removeEventListener('click', swallow, true), 450);
  };
  const onKey = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeMenu(); return; }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const items = [...m.querySelectorAll('.menu-item:not(:disabled)')];
      if (!items.length) return;
      e.preventDefault();
      const i = items.indexOf(document.activeElement);
      const next = e.key === 'ArrowDown' ? items[(i + 1) % items.length] : items[(i - 1 + items.length) % items.length];
      next.focus();
    }
  };
  const onResize = () => place();
  document.addEventListener('pointerdown', onDown, true);
  document.addEventListener('keydown', onKey, true);
  window.addEventListener('resize', onResize);
  menuState = { anchor: anchor instanceof Element ? anchor : null, onDown, onKey, onResize, onClose: opts.onClose, place };
  if (anchor instanceof Element) anchor.classList.add('active');
  if (!IS_TOUCH_DEVICE) {
    const first = m.querySelector('.menu-item:not(:disabled)');
    if (first && opts.focusFirst) first.focus({ preventScroll: true });
  }
  return { el: m, place, close: closeMenu };
}

// ---------- One-time migration from NeonJump ----------
function migrateFromNeonJump() {
  if (store.getRaw('ghost.migrated')) return;
  store.setRaw('ghost.migrated', '1');
  const mac = store.getRaw('neonjump_maccmd');
  if (mac === '0') saveSettings({ macShortcuts: false });
  const oldAddr = store.getRaw('neonjump_server');
  const oldPin = store.getRaw('neonjump_pin') || '';
  if (!oldAddr) return;
  const parsed = parseAddress(oldAddr);
  if (!parsed) return;
  const origin = parsed.candidates[parsed.candidates.length - 1];
  if (computerByOrigin(origin)) return;
  computers.push(cleanComputer({ name: '', addr: origin, pin: oldPin, pinKind: /^\d+$/.test(oldPin) || !oldPin ? 'digits' : 'text' }));
  saveComputers();
}
