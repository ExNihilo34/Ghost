// Ghost: the window on the PC. Shows whether this PC can be reached, how to
// connect, who is connected, and the PC's settings.
'use strict';

(() => {
  const api = window.ghost;
  const $ = (id) => document.getElementById(id);
  let st = null;
  let heroRain = null;
  let setupRain = null;
  let qrFor = null;
  let pinFormOpen = false;

  document.body.classList.add(api.platform);
  remote.set(api.platform);   // here, "the other computer" is this one: it picks PC or Mac

  // ---------- small helpers ----------
  function h(tag, attrs, ...children) {
    const el = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v == null || v === false) continue;
        if (k === 'class') el.className = v;
        else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
        else if (v === true) el.setAttribute(k, '');
        else el.setAttribute(k, String(v));
      }
    }
    el.append(...present(children));
    return el;
  }
  // Empty spots (null, false) are skipped, so parts of the page can be optional.
  const present = (children) => children.flat(Infinity).filter((c) => c != null && c !== false);
  const fill = (el, ...children) => el.replaceChildren(...present(children));
  function icon(name) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', `#${name}`);
    svg.append(use);
    return svg;
  }
  function toast(message, kind = 'ok') {
    const box = $('toasts');
    const t = h('div', { class: `toast ${kind}`, role: 'status' }, icon(kind === 'ok' ? 'i-check' : 'i-alert'), h('span', null, message));
    box.append(t);
    while (box.children.length > 3) box.firstElementChild.remove();
    setTimeout(() => { t.classList.add('leaving'); setTimeout(() => t.remove(), 200); }, kind === 'error' ? 5000 : 2400);
  }
  function since(ts) {
    const m = Math.max(0, Math.floor((Date.now() - ts) / 60000));
    if (m < 1) return 'just now';
    if (m < 60) return `for ${m} min`;
    const hrs = Math.floor(m / 60);
    return `for ${hrs} h ${m % 60} min`;
  }
  function rate(kbps) {
    if (kbps == null) return null;
    return kbps >= 1000 ? `${(kbps / 1000).toFixed(1)} Mbit/s` : `${kbps} kbit/s`;
  }
  function wireReveal(root) {
    for (const b of root.querySelectorAll('[data-reveal]')) {
      b.addEventListener('click', () => {
        const input = $(b.dataset.reveal);
        const show = input.type === 'password';
        input.type = show ? 'text' : 'password';
        fill(b, icon(show ? 'i-eye-off' : 'i-eye'));
        b.setAttribute('aria-label', show ? 'Hide PIN' : 'Show PIN');
      });
    }
  }

  // ---------- rendering ----------
  function render(next) {
    if (!next) return;
    st = next;
    $('version').textContent = `v${st.version}`;
    const needSetup = !st.hasPin && !st.serverError;
    $('setup').hidden = !needSetup;
    $('dash').hidden = needSetup;
    if (needSetup) renderSetup();
    else renderDash();
    rainFor(needSetup);
  }

  function rainFor(setup) {
    if (!window.GhostRain) return;
    if (setup) {
      if (!setupRain) setupRain = window.GhostRain.create($('setupRain'), { size: 15, density: 0.5, fps: 20 });
      setupRain.start();
      if (heroRain) heroRain.stop();
      return;
    }
    if (setupRain) setupRain.stop();
    if (!heroRain) heroRain = window.GhostRain.create($('heroRain'), { size: 13, density: 0.5, fps: 18 });
    // Anything moving on this screen is streamed too: keep still while someone is connected.
    if (st.session || st.serverError) heroRain.stop(); else heroRain.start();
  }

  function renderSetup() {
    const name = $('setupName');
    if (!name.dataset.filled) { name.value = st.name || ''; name.dataset.filled = '1'; }
    fill($('titleStatus'), h('span', null, 'SET UP'));
  }

  function heroModel() {
    if (st.serverError) {
      return { kind: 'error', dot: 'error', label: 'Needs attention', text: st.serverError, button: null, title: 'NOT SHARING' };
    }
    if (st.session) {
      return {
        kind: 'live', dot: 'online', label: 'Connected',
        text: say`${st.session.device.name} can see and control this PC right now.`,
        button: 'pause', title: `LIVE · ${st.session.device.name.toUpperCase()}`
      };
    }
    if (st.wantSharing && st.sharing) {
      return {
        kind: 'on', dot: 'online', label: 'Ready for connections',
        text: 'Your devices can connect with an address below and your PIN.',
        button: 'pause', title: 'SHARING'
      };
    }
    if (st.wantSharing) {
      return { kind: 'starting', dot: 'checking', label: 'Starting', text: say`Getting this PC ready to share…`, button: 'pause', title: 'STARTING' };
    }
    return {
      kind: 'paused', dot: 'paused', label: 'Sharing paused',
      text: 'Nobody can connect until you resume sharing.', button: 'resume', title: 'PAUSED'
    };
  }

  function renderDash() {
    const m = heroModel();
    const hero = $('hero');
    hero.className = `hero panel ${m.kind}`;
    $('heroDot').className = `dot ${m.dot}`;
    $('heroLabel').textContent = m.label;
    $('heroName').textContent = st.name;
    $('heroText').textContent = m.text;
    const btn = $('shareBtn');
    btn.hidden = !m.button;
    if (m.button === 'pause') {
      btn.className = 'btn btn-lg btn-secondary';
      fill(btn, icon('i-pause'), 'Pause sharing');
    } else if (m.button === 'resume') {
      btn.className = 'btn btn-lg btn-primary';
      fill(btn, icon('i-play'), 'Resume sharing');
    }
    fill($('titleStatus'), h('span', { class: `dot ${m.dot}` }), h('span', null, m.title));

    renderAccess();
    renderLive();
    renderAlert();
    renderAddresses();
    renderRecent();
    renderTailscale();
    renderThisPc();
  }

  // macOS only lets Ghost show the screen and press keys once its owner allows both.
  function renderAccess() {
    const box = $('access');
    const a = st.access || { control: true, screen: true };
    const missing = !a.control || !a.screen;
    box.hidden = !missing && !a.restart;
    const key = JSON.stringify([a.control, a.screen, a.restart]);
    if (box.hidden || box.dataset.key === key) return;
    box.dataset.key = key;
    const restart = h('button', { class: `btn btn-sm ${missing ? 'btn-quiet' : 'btn-primary'}`, type: 'button', onclick: () => api.restart() }, 'Restart Ghost');
    if (!missing) {
      fill(box,
        h('div', { class: 'access-head' }, icon('i-check'), h('h2', null, 'macOS allows it now')),
        h('p', null, 'Restart Ghost once so it can use its new permission.'),
        h('div', { class: 'ts-actions' }, restart));
      return;
    }
    const card = (which, ok, title, text, steps) => h('div', { class: `access-item${ok ? ' ok' : ''}` },
      h('div', { class: 'access-title' }, icon(ok ? 'i-check' : 'i-alert'), h('b', null, title), h('span', { class: 'pill' }, ok ? 'allowed' : 'not allowed yet')),
      ok ? null : h('p', null, text),
      ok ? null : h('ol', null, steps.map((t) => h('li', null, t))),
      ok ? null : h('div', { class: 'ts-actions' },
        h('button', { class: 'btn btn-secondary btn-sm', type: 'button', onclick: () => api.openPermission(which) }, icon('i-external'), 'Open System Settings'), restart));
    fill(box,
      h('div', { class: 'access-head' }, icon('i-lock'), h('h2', null, 'macOS needs your OK')),
      card('control', a.control, 'Control this Mac', 'Until this is on, taps, clicks and typing from your devices do nothing.', (a.guide && a.guide.steps) || []),
      card('screen', a.screen, 'Show this Mac’s screen', 'Until this is on, your devices see no picture.', [
        'Open System Settings, then Privacy & Security, then Screen & System Audio Recording.',
        'Switch Ghost on. If it isn’t in the list, click + and pick Ghost from Applications.',
        'Restart Ghost.'
      ]));
  }

  function renderLive() {
    const s = st.session;
    $('live').hidden = !s;
    if (!s) return;
    $('liveIcon').setAttribute('href', `#${deviceIcon(s.device.kind)}`);
    $('liveName').textContent = `${s.device.name}${s.device.browser ? ` · ${s.device.browser}` : ''}`;
    $('liveSub').textContent = `Connected ${since(s.since)}${s.device.address ? `, from ${s.device.address}` : ''}`;
    const x = s.stats || {};
    const chips = [
      x.width ? `${x.width}×${x.height}` : null,
      x.fps != null ? `${x.fps} fps` : null,
      rate(x.kbps),
      x.codec ? `${x.codec.toUpperCase()}${x.encoder ? (/hardware|mediafoundation|nvenc|qsv|amf/i.test(x.encoder) ? ' · hardware' : '') : ''}` : null,
      x.rtt != null ? `${x.rtt} ms` : null
    ].filter(Boolean);
    fill($('liveStats'), ...chips.map((c) => h('span', null, c)));
  }

  function renderAlert() {
    const el = $('alert');
    let msg = null;
    if (st.session && st.pcLocked) {
      msg = { kind: 'warn', text: [h('b', null, say`This PC is locked. `), say`${st.session.device.name} sees the lock screen, but ${remote.system} doesn’t let remote apps type there. Unlock it here to carry on.`] };
    } else if (st.wantSharing && !st.sharing && st.hasPin && !st.serverError && st._startedAt && Date.now() - st._startedAt > 15000) {
      msg = { kind: 'warn', text: [say`Ghost is taking a while to start sharing. If it stays like this, quit Ghost from its icon ${remote.trayPlace} and open it again.`] };
    }
    el.hidden = !msg;
    if (!msg) return;
    el.className = `alert ${msg.kind === 'error' ? 'error' : ''}`;
    fill(el, icon('i-alert'), h('div', null, msg.text));
  }

  function addressRows() {
    const rows = [];
    const ts = st.addresses.filter((a) => a.kind === 'tailscale');
    const home = st.addresses.filter((a) => a.kind !== 'tailscale');
    for (const a of ts) rows.push({ kind: 'Anywhere', tag: 'Tailscale', icon: 'i-globe', url: a.url, primary: true });
    if (st.tailscale && st.tailscale.serveUrl) rows.push({ kind: 'Anywhere', tag: 'Secure link', icon: 'i-lock', url: st.tailscale.serveUrl, primary: !ts.length });
    for (const a of home) rows.push({ kind: 'At home', tag: 'Wi-Fi or cable', icon: 'i-home', url: a.url, primary: !ts.length && rows.length === 0 });
    return rows;
  }

  function renderAddresses() {
    const box = $('addresses');
    const rows = addressRows();
    const key = JSON.stringify(rows);
    if (box.dataset.key === key) return;
    box.dataset.key = key;
    if (!rows.length) {
      fill(box, h('div', { class: 'addr-empty' }, say`This PC isn’t on a network right now. Connect it to Wi-Fi or a network cable.`));
      return;
    }
    fill(box, ...rows.map((r) => h('div', { class: `addr${r.primary ? ' primary' : ''}` },
      h('div', { class: 'addr-icon' }, icon(r.icon)),
      h('div', { class: 'addr-text' },
        h('div', { class: 'addr-kind' }, r.kind, h('span', { class: 'tag' }, `· ${r.tag}`)),
        h('div', { class: 'addr-url', title: r.url }, r.url)),
      h('div', { class: 'addr-actions' },
        h('button', { class: 'icon-btn', type: 'button', title: 'Copy', 'aria-label': `Copy ${r.url}`, onclick: () => { api.copy(r.url); toast('Address copied'); } }, icon('i-copy')),
        h('button', { class: 'icon-btn', type: 'button', title: 'Show QR code', 'aria-label': `QR code for ${r.url}`, onclick: (e) => showQr(r.url, e.currentTarget) }, icon('i-qr'))))));
  }

  const deviceIcon = (kind) => (kind === 'phone' ? 'i-phone' : kind === 'tablet' ? 'i-tablet' : 'i-laptop');

  // Which devices were here lately, so a stranger would stand out.
  function renderRecent() {
    const list = (st.recent || []).filter((r) => !st.session || r.at !== st.session.since);
    $('recent').hidden = !list.length;
    $('recentTitle').hidden = !list.length;
    const when = (ts) => {
      const d = new Date(ts);
      const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(ts).setHours(0, 0, 0, 0)) / 86400000);
      const day = days === 0 ? 'Today' : days === 1 ? 'Yesterday' : d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
      return `${day}, ${d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`;
    };
    const stay = (r) => {
      const m = Math.round((r.until - r.at) / 60000);
      return !r.until ? '' : m < 1 ? ' · under a minute' : m < 60 ? ` · ${m} min` : ` · ${Math.floor(m / 60)} h ${m % 60} min`;
    };
    fill($('recent'), ...list.map((r) => h('div', { class: 'row recent-row' },
      icon(deviceIcon(r.kind)),
      h('div', { class: 'row-text' }, h('div', { class: 'row-title' }, r.name), h('div', { class: 'row-sub' }, `${when(r.at)}${stay(r)}`)),
      h('span', { class: 'faint mono recent-from' }, r.address || ''))));
  }

  function renderTailscale() {
    const card = $('tsCard');
    const t = st.tailscale || {};
    const job = t.job || null;
    const key = JSON.stringify({ i: t.installed, r: t.running, s: t.serveUrl, j: job });
    if (card.dataset.key === key) return;
    card.dataset.key = key;
    const head = (ic, title, pill) => h('div', { class: 'ts-head' }, icon(ic), h('span', null, title), pill ? h('span', { class: 'pill' }, pill) : null);
    if (!t.installed) {
      fill(card,
        head('i-globe', 'Use Ghost away from home'),
        h('div', null, 'Install ', h('b', null, 'Tailscale'), say` (free) on this PC and on your iPhone and Mac, and sign in with the same account on each. This PC then gets an address that works from anywhere, privately.`),
        h('div', { class: 'ts-actions' },
          h('button', { class: 'btn btn-secondary btn-sm', type: 'button', onclick: () => api.open('https://tailscale.com/download') }, icon('i-external'), 'Get Tailscale'),
          h('button', { class: 'btn btn-quiet btn-sm', type: 'button', onclick: () => refreshTs() }, 'Check again')));
      return;
    }
    if (!t.running) {
      fill(card,
        head('i-globe', 'Tailscale isn’t connected'),
        h('div', null, say`Tailscale is installed but not signed in or turned off. Open Tailscale from its icon ${remote.trayPlace} and connect it.`),
        h('div', { class: 'ts-actions' }, h('button', { class: 'btn btn-quiet btn-sm', type: 'button', onclick: () => refreshTs() }, 'Check again')));
      return;
    }
    if (t.serveUrl && !job) {
      fill(card,
        head('i-lock', 'Secure link is on', 'https'),
        h('div', null, 'Your Tailscale devices can also open Ghost at the secure link above. Browsers allow automatic clipboard sync and keeping your phone’s screen on there.'),
        h('div', { class: 'ts-actions' },
          h('button', { class: 'btn btn-quiet btn-sm', type: 'button', onclick: () => tsAction('disable') }, 'Turn off')));
      return;
    }
    const body = [];
    let actions;
    if (job && job.phase === 'starting') {
      body.push(h('div', null, 'Setting up your secure link… this can take a minute the first time.'));
      actions = h('div', { class: 'ts-actions' }, h('span', { class: 'spinner' }), h('span', { class: 'hint' }, 'Working'));
    } else if (job && job.phase === 'needs-approval') {
      body.push(h('div', null, 'Tailscale needs your OK first. A page opened in your browser: turn on HTTPS there, then come back. Ghost finishes by itself.'));
      actions = h('div', { class: 'ts-actions' },
        job.enableUrl ? h('button', { class: 'btn btn-secondary btn-sm', type: 'button', onclick: () => api.open(job.enableUrl) }, icon('i-external'), 'Open that page again') : null,
        h('span', { class: 'spinner' }));
    } else {
      body.push(h('div', null, 'An https address that only your own Tailscale devices can open. With it, the clipboard syncs by itself and your phone’s screen stays on while connected.'));
      if (job && job.phase === 'error') body.push(h('div', { class: 'error-text' }, job.error || 'That didn’t work. Try again in a moment.'));
      actions = h('div', { class: 'ts-actions' },
        h('button', { class: 'btn btn-secondary btn-sm', type: 'button', onclick: () => tsAction('enable') }, job && job.phase === 'error' ? 'Try again' : 'Turn on secure link'));
    }
    fill(card, head('i-lock', 'Secure link', 'optional'), ...body, actions);
  }

  async function tsAction(action) {
    await api.tailscale(action);
  }
  async function refreshTs() {
    await api.tailscale('refresh');
    toast('Checked Tailscale');
  }

  const SOUND_BLOCKED = 'Waiting for macOS: choose Allow when it asks. If it doesn’t ask, switch Ghost on in System Settings, Privacy & Security, Screen & System Audio Recording, then restart Ghost.';
  const PREFS = [
    { key: 'autoShare', title: 'Share when Ghost starts', sub: 'Otherwise, resume sharing by hand each time.' },
    { key: 'startAtLogin', title: 'Start Ghost when you sign in', sub: say`So this PC is reachable after a restart.`, only: ['win32', 'darwin'] },
    { key: 'keepAwake', title: say`Keep this PC awake`, sub: 'Stops it from going to sleep while sharing is on.' },
    { key: 'shareSound', title: say`Share this PC’s sound`, sub: (st) => (st.soundBlocked ? SOUND_BLOCKED : 'Play its sound on the connected device.'), when: (st) => st.canShareSound },
    { key: 'clipboardSync', title: 'Share clipboard', sub: 'Copy on one device, paste on the other.' },
    { key: 'notifyOnConnect', title: 'Tell me when a device connects', sub: say`Shows a notification on this PC.` },
    { key: 'autoUpdate', title: 'Update Ghost by itself', sub: 'Installs new versions while nobody is connected.', only: 'win32' }
  ];

  function ago(ts) {
    if (!ts) return '';
    const m = Math.round((Date.now() - ts) / 60000);
    return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`;
  }

  function renderUpdate() {
    const card = $('updCard');
    const u = st.update || {};
    const key = JSON.stringify([u.phase, u.latest, u.error, u.skipped, Math.round((u.progress || 0) * 20), u.checkedAt && ago(u.checkedAt), st.prefs.autoUpdate]);
    if (card.dataset.key === key) return;
    card.dataset.key = key;
    const head = (ic, title, pill) => h('div', { class: 'ts-head' }, icon(ic), h('span', null, title), pill ? h('span', { class: 'pill' }, pill) : null);
    const checkBtn = (label = 'Check now') => h('button', { class: 'btn btn-quiet btn-sm', type: 'button', onclick: async () => { const r = await api.update('check'); if (r && r.phase === 'up-to-date' && !r.error) toast('Ghost is up to date'); } }, label);
    let parts;
    switch (u.phase) {
      case 'checking':
        parts = [head('i-info', 'Checking for updates…'), h('div', { class: 'ts-actions' }, h('span', { class: 'spinner' }))];
        break;
      case 'downloading':
        parts = [head('i-info', `Getting Ghost ${u.latest}…`), h('div', { class: 'upd-bar' }, h('i', { style: `width: ${Math.round((u.progress || 0) * 100)}%` }))];
        break;
      case 'ready':
        parts = [head('i-info', `Ghost ${u.latest} is ready`, 'update'),
          h('div', null, st.prefs.autoUpdate
            ? 'It installs by itself once nobody has been connected for a few minutes. Ghost restarts and devices reconnect on their own.'
            : 'Click Update now. Ghost restarts and devices reconnect on their own.'),
          u.error ? h('div', { class: 'error-text' }, u.error) : null,
          h('div', { class: 'ts-actions' },
            h('button', { class: 'btn btn-secondary btn-sm', type: 'button', onclick: () => api.update('install') }, 'Update now'),
            u.page ? h('button', { class: 'btn btn-quiet btn-sm', type: 'button', onclick: () => api.update('page') }, icon('i-external'), 'What’s new') : null)];
        break;
      case 'installing':
        parts = [head('i-info', `Installing Ghost ${u.latest}…`), h('div', null, 'Ghost closes and opens again in a moment.')];
        break;
      case 'manual':
        parts = [head('i-info', `Ghost ${u.latest} is out`, 'update'), h('div', null, 'Download it and install it over this one. Your settings are kept.'),
          h('div', { class: 'ts-actions' }, h('button', { class: 'btn btn-secondary btn-sm', type: 'button', onclick: () => api.update('page') }, icon('i-external'), 'Download'))];
        break;
      case 'error':
        parts = [head('i-alert', 'Couldn’t check for updates'), h('div', { class: 'error-text' }, u.error || 'Ghost tries again later.'), h('div', { class: 'ts-actions' }, checkBtn('Try again'))];
        break;
      case 'dev':
        parts = [head('i-info', 'Updates'), h('div', null, 'This copy of Ghost wasn’t installed with the installer, so it doesn’t update itself.')];
        break;
      default:
        parts = [head('i-check', `Ghost ${st.version}`, u.phase === 'up-to-date' ? 'up to date' : null),
          h('div', null, u.checkedAt ? `Checked ${ago(u.checkedAt)}. Ghost checks for new versions every few hours.` : 'Ghost checks for new versions every few hours.'),
          u.skipped ? h('div', { class: 'hint' }, say`Ghost ${u.skipped} didn’t start on this PC, so Ghost went back to this version and is waiting for the next one.`) : null,
          u.error ? h('div', { class: 'hint' }, u.error) : null,
          h('div', { class: 'ts-actions' }, checkBtn())];
    }
    fill(card, ...parts.filter(Boolean));
  }

  function renderThisPc() {
    renderUpdate();
    const name = $('nameInput');
    if (document.activeElement !== name) name.value = st.name;
    $('pinSub').textContent = 'Each device asks for it once. Keep it private.';
    $('pinForm').hidden = !pinFormOpen;
    $('pinBtn').hidden = pinFormOpen;

    const box = $('prefs');
    const key = JSON.stringify([st.prefs, st.canShareSound, st.soundBlocked]);
    if (box.dataset.key === key) return;
    box.dataset.key = key;
    fill(box, ...PREFS.filter((p) => (!p.only || [].concat(p.only).includes(st.platform)) && (!p.when || p.when(st))).map((p) => {
      const input = h('input', { type: 'checkbox', role: 'switch', 'aria-label': p.title });
      input.checked = !!st.prefs[p.key];
      input.addEventListener('change', async () => {
        await api.save({ [p.key]: input.checked });
        toast(input.checked ? `${p.title}: on` : `${p.title}: off`);
      });
      return h('div', { class: 'row' },
        h('div', { class: 'row-text' }, h('div', { class: 'row-title' }, p.title), h('div', { class: 'row-sub' }, typeof p.sub === 'function' ? p.sub(st) : p.sub)),
        h('span', { class: 'switch' }, input, h('span', { class: 'track' })));
    }));
  }

  // ---------- QR code ----------
  async function showQr(url, anchor) {
    const pop = $('qrPop');
    if (!pop.hidden && qrFor === url) { hideQr(); return; }
    const qr = await api.qr(url);
    if (!qr) { toast('Couldn’t make a QR code', 'error'); return; }
    qrFor = url;
    const svg = $('qrSvg');
    svg.setAttribute('viewBox', `0 0 ${qr.size} ${qr.size}`);
    svg.replaceChildren();
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', qr.path);
    svg.append(path);
    $('qrText').textContent = url;
    pop.hidden = false;
    const r = anchor.getBoundingClientRect();
    const pw = pop.offsetWidth;
    const ph = pop.offsetHeight;
    let x = r.right - pw;
    let y = r.bottom + 8;
    if (y + ph > window.innerHeight - 10) y = r.top - ph - 8;
    pop.style.left = `${Math.max(10, x)}px`;
    pop.style.top = `${Math.max(54, y)}px`;
  }
  function hideQr() { $('qrPop').hidden = true; qrFor = null; }
  document.addEventListener('pointerdown', (e) => {
    if ($('qrPop').hidden) return;
    if ($('qrPop').contains(e.target) || (e.target.closest && e.target.closest('.addr-actions'))) return;
    hideQr();
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { hideQr(); if (pinFormOpen) closePinForm(); } });
  $('dash').addEventListener('scroll', hideQr);

  // ---------- PIN ----------
  async function savePin(pin, pin2, errorEl) {
    errorEl.hidden = true;
    if (!pin) { errorEl.textContent = 'Type a PIN.'; errorEl.hidden = false; return false; }
    if (pin !== pin2) { errorEl.textContent = 'The two PINs don’t match.'; errorEl.hidden = false; return false; }
    const res = await api.setPin(pin);
    if (!res || !res.ok) { errorEl.textContent = (res && res.error) || 'That PIN can’t be used.'; errorEl.hidden = false; return false; }
    return true;
  }

  function closePinForm() {
    pinFormOpen = false;
    $('pinNew').value = '';
    $('pinNew2').value = '';
    $('pinError').hidden = true;
    $('pinForm').hidden = true;
    $('pinBtn').hidden = false;
  }

  $('pinBtn').addEventListener('click', () => {
    pinFormOpen = true;
    $('pinForm').hidden = false;
    $('pinBtn').hidden = true;
    $('pinNew').focus();
  });
  $('pinCancel').addEventListener('click', closePinForm);
  $('pinForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (await savePin($('pinNew').value.trim(), $('pinNew2').value.trim(), $('pinError'))) {
      closePinForm();
      toast('PIN changed');
    }
  });

  // ---------- first run ----------
  $('setupForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const go = $('setupGo');
    go.disabled = true;
    try {
      const name = $('setupName').value.trim();
      if (name && name !== st.name) await api.save({ machineName: name });
      if (await savePin($('setupPin').value.trim(), $('setupPin2').value.trim(), $('setupError'))) {
        if (!st.wantSharing) await api.setSharing(true);
        toast(say`All set. This PC is ready.`);
      }
    } finally {
      go.disabled = false;
    }
  });
  for (const id of ['setupPin', 'setupPin2', 'pinNew', 'pinNew2']) {
    $(id).addEventListener('input', () => { $('setupError').hidden = true; $('pinError').hidden = true; });
  }

  // ---------- other controls ----------
  $('shareBtn').addEventListener('click', async () => {
    const pause = st.wantSharing;
    await api.setSharing(!pause);
    toast(pause ? 'Sharing paused' : 'Sharing resumed');
  });
  $('kickBtn').addEventListener('click', async () => { await api.kick(); toast('Disconnected'); });
  $('nameInput').addEventListener('change', async () => {
    const v = $('nameInput').value.trim();
    if (!v) { $('nameInput').value = st.name; return; }
    if (v !== st.name) { await api.save({ machineName: v }); toast('Name saved'); }
  });
  $('nameInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') e.target.blur(); });
  $('releaseBtn').addEventListener('click', async () => { await api.release(); toast('Released all keys and buttons'); });
  $('filesBtn').addEventListener('click', () => api.openDownloads());
  $('viewerBtn').addEventListener('click', () => api.openViewer());
  $('logsBtn').addEventListener('click', () => api.openLogs());
  wireReveal(document);

  // Keep "connected for 5 min" fresh, and notice a slow start.
  setInterval(() => { if (st && st.session) renderLive(); }, 30000);
  setInterval(() => { if (st && st.wantSharing && !st.sharing && !$('dash').hidden) renderAlert(); }, 5000);

  let startedAt = Date.now();
  api.onState((next) => {
    if (next && next.wantSharing && !next.sharing) next._startedAt = startedAt;
    else startedAt = Date.now();
    render(next);
  });
  api.state().then((first) => {
    if (first && first.wantSharing && !first.sharing) first._startedAt = startedAt;
    render(first);
    if (first && !first.hasPin) setTimeout(() => $('setupName').focus(), 200);
  });
})();
