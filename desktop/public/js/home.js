// Ghost viewer: the Computers screen, adding and editing computers, and Settings.
'use strict';

const STATE_TEXT = {
  checking: 'Checking',
  online: 'Ready',
  busy: 'In use',
  paused: 'Sharing paused',
  offline: 'Offline',
  outdated: 'Needs update',
  blocked: 'Unreachable here'
};
const STATE_DOT = {
  checking: 'checking', online: 'online', busy: 'busy', paused: 'paused', offline: 'offline', outdated: 'error', blocked: 'offline'
};

let probeTimer = null;
let probing = false;
let rain = null;

function stateOf(c) {
  const s = statuses.get(c.id);
  return s ? s.state : 'checking';
}

function sortedComputers() {
  return [...computers].sort((a, b) =>
    (b.favorite - a.favorite) || (b.lastUsed - a.lastUsed) || (a.created - b.created));
}

function displayName(c) {
  const s = statuses.get(c.id);
  return c.name || (s && s.info && s.info.name) || prettyAddress(c.addr);
}

// A screen of falling glyphs for computers without a picture yet (same pattern every time).
function glyphField(seed) {
  let x = 0;
  for (const ch of seed) x = (x * 31 + ch.charCodeAt(0)) >>> 0;
  const rnd = () => { x = (x * 1664525 + 1013904223) >>> 0; return x / 4294967296; };
  const chars = 'ｱｲｳｴｵｶｷｸｹｺｻｼｽｾｿﾀﾁﾂﾃﾄﾅﾆﾇﾈﾉﾊﾋﾌﾍﾎﾏ0123456789';
  const lines = [];
  for (let r = 0; r < 16; r++) {
    let line = '';
    for (let col = 0; col < 34; col++) line += rnd() < 0.42 ? chars[Math.floor(rnd() * chars.length)] : ' ';
    lines.push(line);
  }
  return lines.join('\n');
}

function renderHome() {
  const grid = $('grid');
  const q = ($('search').value || '').trim().toLowerCase();
  const list = sortedComputers().filter((c) => !q ||
    displayName(c).toLowerCase().includes(q) || c.addr.toLowerCase().includes(q));

  $('empty').hidden = computers.length > 0;
  grid.hidden = computers.length === 0;
  $('searchBox').hidden = computers.length < 5;
  $('count').hidden = computers.length === 0;
  $('count').textContent = String(computers.length);
  grid.classList.toggle('list', settings.view === 'list');
  $('viewGrid').classList.toggle('on', settings.view !== 'list');
  $('viewList').classList.toggle('on', settings.view === 'list');
  $('viewGrid').setAttribute('aria-pressed', String(settings.view !== 'list'));
  $('viewList').setAttribute('aria-pressed', String(settings.view === 'list'));

  const focusedId = document.activeElement && document.activeElement.closest && document.activeElement.closest('.computer')
    ? document.activeElement.closest('.computer').dataset.id : null;

  const tiles = list.map((c, i) => computerTile(c, i));
  if (q && !list.length) {
    tiles.push(h('div', { class: 'no-results mono' }, `No computers match “${$('search').value.trim()}”`));
  }
  fill(grid, ...tiles);
  if (focusedId) {
    const again = grid.querySelector(`.computer[data-id="${focusedId}"]`);
    if (again) again.focus({ preventScroll: true });
  }
}

// Refresh only the status bits of each tile (no re-render, so nothing jumps).
function paintStatuses() {
  for (const tile of $('grid').querySelectorAll('.computer')) {
    const c = findComputer(tile.dataset.id);
    if (!c) continue;
    const st = stateOf(c);
    for (const dot of tile.querySelectorAll('.dot')) dot.className = `dot ${STATE_DOT[st]}`;
    for (const t of tile.querySelectorAll('.st-text')) t.textContent = STATE_TEXT[st];
    tile.classList.toggle('is-offline', st === 'offline' || st === 'blocked');
    const name = tile.querySelector('.c-name-text');
    if (name) name.textContent = displayName(c);
    const sub = tile.querySelector('.c-sub');
    if (sub) sub.textContent = subline(c);
  }
}

function subline(c) {
  const parts = [prettyAddress(c.addr)];
  if (c.lastUsed) parts.push(timeAgo(c.lastUsed));
  return parts.join('  ·  ');
}

function computerTile(c, index) {
  const st = stateOf(c);
  const thumbData = store.getRaw(thumbKey(c.id));
  const hasPicture = !!thumbData && /^data:image\//.test(thumbData);
  const picture = hasPicture ? h('img', { src: thumbData, alt: '', draggable: 'false', decoding: 'async' }) : null;
  const thumb = h('div', { class: `thumb${hasPicture ? '' : ' no-picture'}` },
    hasPicture
      ? picture
      : h('div', { class: 'thumb-empty' }, h('div', { class: 'thumb-glyphs', 'aria-hidden': 'true' }, glyphField(c.id)), icon('ghost-mark')),
    h('span', { class: 'thumb-status pill' }, h('span', { class: `dot ${STATE_DOT[st]}` }), h('span', { class: 'st-text' }, STATE_TEXT[st])),
    c.platform ? h('span', { class: 'thumb-system pill' }, hostKind(c.platform).system) : null,
    h('span', { class: 'thumb-play', 'aria-hidden': 'true' }, icon('i-arrow-right')));

  const more = h('button', { class: 'icon-btn c-menu', type: 'button', 'aria-label': `More for ${displayName(c)}`, title: 'More' }, icon('i-more'));
  const tile = h('div', {
    class: `computer${st === 'offline' || st === 'blocked' ? ' is-offline' : ''}`,
    role: 'listitem',
    tabindex: '0',
    'data-id': c.id,
    'aria-label': `${displayName(c)}, ${STATE_TEXT[st]}`,
    style: { animationDelay: `${Math.min(index, 12) * 35}ms` }
  },
  thumb,
  h('div', { class: 'c-meta' },
    h('div', { class: 'c-text' },
      h('div', { class: 'c-name' }, c.favorite ? icon('i-star-fill', 'fav') : null, h('span', { class: 'c-name-text' }, displayName(c)),
        settings.startWith === c.id ? h('span', { class: 'start-with', title: 'Connects when Ghost opens' }, icon('i-bolt')) : null),
      h('div', { class: 'c-sub mono' }, subline(c))),
    h('span', { class: 'c-state pill' }, h('span', { class: `dot ${STATE_DOT[st]}` }), h('span', { class: 'st-text' }, STATE_TEXT[st])),
    more));

  // Where there is one computer to a row (phones), the picture has the shape of the real screen:
  // an ultrawide one is shown whole, not cut off at both ends. Pictures saved before 3.10 tell their shape once loaded.
  const shapeAs = (ratio) => thumb.style.setProperty('--shape', String(clamp(ratio, 1.2, 3.6)));
  if (hasPicture && c.shape) shapeAs(c.shape);
  else if (hasPicture) picture.addEventListener('load', () => { if (picture.naturalHeight) shapeAs(picture.naturalWidth / picture.naturalHeight); }, { once: true });

  more.addEventListener('click', (e) => { e.stopPropagation(); computerMenu(c, more); });
  tile.addEventListener('click', () => {
    if (tile.dataset.suppressClick) { delete tile.dataset.suppressClick; return; }
    startConnect(c);
  });
  tile.addEventListener('keydown', (e) => {
    if (e.target !== tile) return;
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); startConnect(c); }
    if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) { e.preventDefault(); computerMenu(c, more); }
  });
  tile.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    computerMenu(c, { x: e.clientX, y: e.clientY });
  });
  // Press and hold on touch screens opens the same menu.
  let holdTimer = null;
  let start = null;
  tile.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'touch' || more.contains(e.target)) return;
    start = { x: e.clientX, y: e.clientY };
    holdTimer = setTimeout(() => {
      tile.dataset.suppressClick = '1';
      computerMenu(c, { x: start.x, y: start.y });
    }, 520);
  });
  const cancelHold = (e) => {
    if (!holdTimer) return;
    if (e.type === 'pointermove' && start && Math.hypot(e.clientX - start.x, e.clientY - start.y) < 10) return;
    clearTimeout(holdTimer);
    holdTimer = null;
  };
  tile.addEventListener('pointermove', cancelHold);
  tile.addEventListener('pointerup', cancelHold);
  tile.addEventListener('pointercancel', cancelHold);
  return tile;
}

function computerMenu(c, anchor) {
  const name = displayName(c);
  openMenu(anchor, [
    menuTitle(name),
    menuItem({ icon: 'i-arrow-right', label: 'Connect', onClick: () => startConnect(c) }),
    menuItem({ icon: 'i-edit', label: 'Edit', onClick: () => openComputerDialog(c) }),
    menuItem({
      icon: c.favorite ? 'i-star-fill' : 'i-star',
      label: c.favorite ? 'Remove from favorites' : 'Add to favorites',
      onClick: () => { c.favorite = !c.favorite; saveComputers(); renderHome(); }
    }),
    menuItem({
      icon: 'i-bolt',
      label: 'Connect when Ghost opens',
      sub: 'If it’s ready and not in use',
      checked: settings.startWith === c.id,
      onClick: () => {
        saveSettings({ startWith: settings.startWith === c.id ? '' : c.id });
        renderHome();
        if (settings.startWith) toast(`Next time, Ghost goes straight to ${name}`, { type: 'ok', id: 'start-with' });
      }
    }),
    menuItem({
      icon: 'i-copy',
      label: 'Copy address',
      sub: prettyAddress(c.addr),
      onClick: async () => { toast(await copyText(c.addr) ? 'Address copied' : 'Could not copy', { type: 'ok' }); }
    }),
    c.macs && c.macs.length ? menuItem({ icon: 'i-power', label: 'How to wake it', onClick: () => wakeDialog(c) }) : null,
    store.getRaw(thumbKey(c.id)) ? menuItem({
      icon: 'i-x',
      label: 'Clear preview picture',
      onClick: () => { store.remove(thumbKey(c.id)); renderHome(); }
    }) : null,
    menuSep(),
    menuItem({ icon: 'i-trash', label: 'Remove', danger: true, onClick: () => removeComputer(c) })
  ], { focusFirst: true });
}

// A sleeping PC can't hear Ghost. This explains the ways to wake it.
function wakeDialog(c) {
  const name = displayName(c);
  const isMac = c.platform === 'darwin';
  const others = computers.filter((o) => o.id !== c.id);
  const d = openDialog({
    title: `Waking ${name}`,
    subtitle: 'A sleeping computer can only be woken from inside its own home network.',
    body: [
      h('p', null, 'A web page isn’t allowed to send the wake-up signal itself, so there are two ways:'),
      h('ol', { class: 'steps' },
        h('li', null, h('b', null, 'From another computer running Ghost at home. '), others.length
          ? `Connect to it, tap its name at the left of the toolbar and choose “Wake ${name}”.`
          : 'Add that one here, connect to it, and its status menu offers to wake this one.'),
        h('li', null, h('b', null, 'With a Wake-on-LAN app or your router. '), 'Give it this network card address:')),
      h('div', { class: 'mac-list' }, c.macs.map((mac) => h('button', {
        class: 'btn btn-quiet mono', type: 'button', title: 'Copy',
        onclick: async () => { toast(await copyText(mac) ? 'Address copied' : 'Could not copy', { type: 'ok' }); }
      }, mac.toUpperCase(), icon('i-copy')))),
      h('p', { class: 'faint small' }, isMac
        ? 'The Mac needs “Wake for network access” switched on in System Settings › Energy. Simpler: leave “Keep this Mac awake” on in Ghost, so it never sleeps.'
        : 'Wake-on-LAN also has to be switched on in the PC’s BIOS and in its network card’s settings in Windows, and it usually needs a network cable. Simpler: leave “Keep this PC awake” on in Ghost, so it never sleeps.')
    ],
    foot: [h('button', { class: 'btn btn-primary', type: 'button', onclick: () => d.close(null) }, 'Done')]
  });
}

async function removeComputer(c) {
  const ok = await confirmDialog({
    title: `Remove ${displayName(c)}?`,
    message: 'It disappears from this list on this device only. The computer and its PIN stay as they are.',
    confirm: 'Remove',
    danger: true
  });
  if (!ok) return;
  computers = computers.filter((x) => x.id !== c.id);
  store.remove(thumbKey(c.id));
  statuses.delete(c.id);
  if (settings.startWith === c.id) saveSettings({ startWith: '' });
  saveComputers();
  renderHome();
  toast(`${displayName(c)} removed`, { type: 'ok' });
}

// ---------- Status checks ----------
async function refreshStatuses() {
  if (probing) return;
  probing = true;
  try {
    await Promise.all(computers.map(async (c) => {
      const prev = statuses.get(c.id);
      if (!prev) statuses.set(c.id, { state: 'checking', info: null, at: 0 });
      const r = await probe(c.addr);
      statuses.set(c.id, { ...r, at: Date.now() });
      if (r.info && ((r.info.name && !c.name) || (r.info.platform && r.info.platform !== c.platform))) {
        c.name = c.name || r.info.name || '';
        c.platform = r.info.platform || c.platform;
        saveComputers();
      }
    }));
  } finally {
    probing = false;
  }
  if (!$('home').hidden) paintStatuses();
}

function scheduleProbes() {
  clearTimeout(probeTimer);
  if ($('home').hidden || document.hidden) return;
  refreshStatuses().finally(() => {
    clearTimeout(probeTimer);
    if (!$('home').hidden && !document.hidden) probeTimer = setTimeout(scheduleProbes, 15000);
  });
}

// ---------- Add / edit a computer ----------
function openComputerDialog(existing) {
  const editing = !!existing;
  const addr = h('input', {
    class: 'input', type: 'text', inputmode: 'url', autocomplete: 'off', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false',
    placeholder: '100.101.102.103', value: editing ? prettyAddress(existing.addr) : ''
  });
  const name = h('input', {
    class: 'input', type: 'text', autocomplete: 'off', maxlength: '60',
    placeholder: 'Found automatically', value: editing ? existing.name : ''
  });
  const pin = passwordInput({ placeholder: 'Ask me each time', value: editing ? existing.pin : '', inputmode: editing && existing.pinKind === 'text' ? 'text' : 'numeric' });
  const status = h('div', { class: 'probe-line mono', 'aria-live': 'polite' });
  const addrError = h('div', { class: 'error-text', hidden: true });
  const save = h('button', { class: 'btn btn-primary', type: 'submit' }, editing ? 'Save' : 'Add computer');
  let nameTouched = editing && !!existing.name;
  let lastResolved = null; // { input, origin, state, info }
  let probeSeq = 0;
  let debounce = null;

  function setStatus(kind, text, withSpinner) {
    status.className = `probe-line mono ${kind || ''}`;
    fill(status,
      withSpinner ? h('span', { class: 'spinner' }) : icon(kind === 'ok' ? 'i-check' : kind === 'bad' ? 'i-alert' : 'i-info'),
      h('span', null, text));
    status.hidden = !text;
  }

  async function check() {
    const raw = addr.value.trim();
    const parsed = parseAddress(raw);
    addrError.hidden = true;
    addr.classList.remove('invalid');
    if (!raw) { status.hidden = true; lastResolved = null; return null; }
    if (!parsed) { setStatus('bad', 'That doesn’t look like an address yet.'); lastResolved = null; return null; }
    const seq = ++probeSeq;
    setStatus('', `Looking for Ghost at ${parsed.host}…`, true);
    const r = await resolveAddress(parsed);
    if (seq !== probeSeq) return null;
    lastResolved = { input: raw, ...r };
    const pcName = r.info && r.info.name;
    if (pcName && !nameTouched) name.value = pcName;
    switch (r.state) {
      case 'online': setStatus('ok', `Found ${pcName} · Ghost ${r.info.version}`); break;
      case 'busy': setStatus('ok', `Found ${pcName} · in use by another device right now`); break;
      case 'paused': setStatus('ok', `Found ${pcName} · sharing is paused there`); break;
      case 'outdated': setStatus('bad', `Something answered, but it isn’t Ghost. If it still runs NeonJump, install Ghost ${VERSION} there.`); break;
      case 'blocked': setStatus('bad', 'This page is open over a secure link, so it can’t reach plain addresses. Use the computer’s secure link (https) instead.'); break;
      default: setStatus('', 'Can’t reach it right now. Check that the computer is on and, if you’re away from home, that Tailscale is on. You can still save it.');
    }
    return lastResolved;
  }

  addr.addEventListener('input', () => {
    clearTimeout(debounce);
    debounce = setTimeout(check, 500);
  });
  name.addEventListener('input', () => { nameTouched = !!name.value.trim(); });
  const pinKindLink = h('button', { class: 'linklike', type: 'button' });
  const paintPinKind = () => { pinKindLink.textContent = pin.input.inputMode === 'text' ? 'Use the number pad' : 'PIN has letters?'; };
  pinKindLink.addEventListener('click', () => {
    pin.input.inputMode = pin.input.inputMode === 'text' ? 'numeric' : 'text';
    paintPinKind();
    pin.input.blur();
    pin.input.focus();
  });
  paintPinKind();

  const form = h('form', { class: 'dialog-form', novalidate: true },
    field({
      label: 'Address',
      input: addr,
      hint: 'Shown in Ghost on that computer, under “Connect from your devices”.',
      error: addrError
    }),
    status,
    field({ label: 'Name', input: name }),
    h('div', { class: 'field' },
      h('span', { class: 'label' }, 'PIN', h('span', { class: 'label-note' }, 'optional')),
      pin.wrap,
      h('span', { class: 'hint' }, 'Saved on this device only. ', pinKindLink)));
  status.hidden = true;

  const foot = [
    editing ? h('button', { class: 'btn btn-quiet danger-text grow', type: 'button', onclick: () => { d.close(); removeComputer(existing); } }, icon('i-trash'), 'Remove') : null,
    h('button', { class: 'btn btn-quiet', type: 'button', onclick: () => d.close() }, 'Cancel'),
    save
  ].filter(Boolean);

  const d = openDialog({
    title: editing ? 'Edit computer' : 'Add a computer',
    subtitle: editing ? null : 'Install Ghost on it first. Its window shows the address to type here.',
    body: [form],
    foot,
    focus: editing ? name : addr
  });
  save.setAttribute('form', '');
  save.addEventListener('click', (e) => { e.preventDefault(); submit(); });
  form.addEventListener('submit', (e) => { e.preventDefault(); submit(); });
  for (const el of [addr, name, pin.input]) {
    el.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } });
  }
  if (editing) check();

  async function submit() {
    const raw = addr.value.trim();
    const parsed = parseAddress(raw);
    if (!parsed) {
      addr.classList.add('invalid');
      addrError.textContent = raw ? 'That doesn’t look like an address. Try something like 100.101.102.103' : 'Type the computer’s address.';
      addrError.hidden = false;
      addr.focus();
      return;
    }
    save.disabled = true;
    let r = lastResolved && lastResolved.input === raw ? lastResolved : null;
    if (!r) {
      fill(save, h('span', { class: 'spinner' }), 'Checking');
      clearTimeout(debounce);
      r = await check();
      fill(save, editing ? 'Save' : 'Add computer');
    }
    save.disabled = false;
    const origin = r ? r.origin : parsed.candidates[parsed.candidates.length - 1];
    const dupe = computers.find((x) => x.addr === origin && (!existing || x.id !== existing.id));
    if (dupe) {
      addr.classList.add('invalid');
      addrError.textContent = `${displayName(dupe)} already uses this address.`;
      addrError.hidden = false;
      return;
    }
    const pinValue = pin.input.value.trim();
    const target = existing || cleanComputer({ created: Date.now() });
    target.addr = origin;
    target.name = name.value.trim() || (r && r.info && r.info.name) || '';
    target.pin = pinValue;
    target.pinKind = pin.input.inputMode === 'text' || /\D/.test(pinValue) ? 'text' : 'digits';
    target.auto = false;
    if (r && r.info && r.info.platform) target.platform = r.info.platform;
    if (!existing) computers.push(target);
    if (r) statuses.set(target.id, { state: r.state, info: r.info, at: Date.now() });
    saveComputers();
    d.close();
    renderHome();
    toast(editing ? 'Saved' : `${displayName(target)} added`, { type: 'ok' });
  }
}

// ---------- Settings ----------
function openSettings() {
  const deviceName = h('input', { class: 'input', type: 'text', maxlength: '40', placeholder: defaultDeviceName(), value: settings.deviceName });
  deviceName.addEventListener('change', () => saveSettings({ deviceName: deviceName.value.trim() }));
  const speed = h('input', { class: 'range', type: 'range', min: '0.4', max: '2.5', step: '0.1', value: String(settings.pointerSpeed), 'aria-label': 'Pointer speed' });
  speed.addEventListener('input', () => saveSettings({ pointerSpeed: Number(speed.value) }));
  const touchLike = IS_TOUCH_DEVICE;

  const sections = [
    h('div', { class: 'section-title' }, 'This device'),
    h('div', { class: 'rows' },
      h('div', { class: 'row row-field' },
        h('div', { class: 'row-text' }, h('div', { class: 'row-title' }, 'Name'), h('div', { class: 'row-sub' }, 'The computer shows this name while you’re connected.')),
        deviceName)),

    h('div', { class: 'section-title' }, touchLike ? 'Touch' : 'Mouse and keyboard'),
    h('div', { class: 'rows' },
      touchLike ? settingRow('Start in', 'Touch: tap where you want to click. Trackpad: drag to move a pointer, like a laptop.',
        segmented([{ value: 'touch', label: 'Touch' }, { value: 'trackpad', label: 'Trackpad' }], settings.inputMode, (v) => saveSettings({ inputMode: v }), 'Mouse mode')) : null,
      touchLike ? settingRow('Pointer speed', 'For trackpad mode.', speed) : null,
      settingRow('Reverse scrolling', 'Flip the scroll direction.', switchControl(settings.reverseScroll, (v) => saveSettings({ reverseScroll: v }), 'Reverse scrolling')),
      APPLE || !touchLike ? settingRow('Shortcuts like on this device',
        APPLE ? '⌘C, ⌘V, ⌘Z… also work on a PC, and ⌥ with the arrows jumps words.' : 'Ctrl+C, Ctrl+V, Ctrl+Z… also work on a Mac.',
        switchControl(settings.macShortcuts, (v) => saveSettings({ macShortcuts: v }), 'Shortcuts like on this device')) : null,
      touchLike ? settingRow('On-screen keyboard types', 'Keys work with shortcuts and games. Letters handle accents and other languages.',
        segmented([{ value: 'keys', label: 'Keys' }, { value: 'text', label: 'Letters' }], settings.typeMode, (v) => saveSettings({ typeMode: v }), 'Typing mode')) : null,
      !touchLike ? settingRow('Pointer on this screen', 'What your own pointer looks like over the other screen.',
        segmented([{ value: 'dot', label: 'Dot' }, { value: 'arrow', label: 'Arrow' }, { value: 'none', label: 'Hidden' }], settings.localCursor, (v) => saveSettings({ localCursor: v }), 'Local pointer')) : null),

    h('div', { class: 'section-title' }, 'Picture and sound'),
    h('div', { class: 'rows' },
      settingRow('Picture', 'Auto adapts to your connection.',
        segmented([{ value: 'auto', label: 'Auto' }, { value: 'sharp', label: 'Sharp' }, { value: 'smooth', label: 'Smooth' }, { value: 'saver', label: 'Saver' }],
          settings.quality, (v) => saveSettings({ quality: v }), 'Picture quality')),
      settingRow('Sound from the computer', null, switchControl(settings.sound, (v) => saveSettings({ sound: v }), 'Sound')),
      settingRow('Connection stats', 'Show speed and delay while connected.', switchControl(settings.showStats, (v) => saveSettings({ showStats: v }), 'Connection stats')),
      settingRow('Video format', 'Auto picks the smoothest one for this device. Takes effect next time you connect.',
        segmented([{ value: 'auto', label: 'Auto' }, { value: 'h264', label: 'H.264' }, { value: 'vp9', label: 'VP9' }, { value: 'av1', label: 'AV1' }],
          settings.codec, (v) => saveSettings({ codec: v }), 'Video format'))),

    h('div', { class: 'section-title' }, 'General'),
    h('div', { class: 'rows' },
      settingRow('Share clipboard', 'Copy on one device, paste on the other.', switchControl(settings.clipboardSync, (v) => saveSettings({ clipboardSync: v }), 'Share clipboard')),
      settingRow('Keep this screen on', 'While you’re connected.', switchControl(settings.keepAwake, (v) => saveSettings({ keepAwake: v }), 'Keep screen on')),
      settingRow('Digital rain', 'The falling code on this screen.', switchControl(settings.rain, (v) => { saveSettings({ rain: v }); applyRain(); }, 'Digital rain'))),

    h('div', { class: 'about' },
      icon('ghost-mark'),
      h('div', { class: 'about-text' },
        h('b', null, 'GHOST'), ` ${VERSION}`, h('br'),
        'Your screen travels straight from your computer to this device, encrypted, with no account and no cloud in between.'))
  ];

  const d = openDialog({
    title: 'Settings',
    body: sections,
    focus: false,
    className: 'dialog-wide',
    foot: [h('button', { class: 'btn btn-primary', type: 'button', onclick: () => d.close() }, 'Done')]
  });
}

// ---------- Home screen chrome ----------
function applyRain() {
  if (!rain) return;
  const on = settings.rain && !$('home').hidden;
  $('rain').classList.toggle('off', !settings.rain);
  if (on) rain.start(); else rain.stop();
}

function showHome(opts = {}) {
  $('home').hidden = false;
  document.body.classList.remove('in-session');
  applyRain();
  renderHome();
  clearTimeout(probeTimer);
  if (opts.probeDelay) probeTimer = setTimeout(scheduleProbes, opts.probeDelay);
  else scheduleProbes();
}

function hideHome() {
  $('home').hidden = true;
  clearTimeout(probeTimer);
  if (rain) rain.stop();
}

function installHint() {
  const el = $('installHint');
  const show = IS_IOS && SERVED && !IS_STANDALONE && !store.getRaw('ghost.hint.install');
  el.hidden = !show;
  if (!show) return;
  fill(el,
    icon('i-share'),
    h('div', null, h('b', null, 'Make Ghost an app. '), 'Tap ', h('b', null, 'Share'), ', then ', h('b', null, 'Add to Home Screen'), ' for full screen and a Ghost icon.'),
    h('button', {
      class: 'icon-btn', type: 'button', 'aria-label': 'Dismiss',
      onclick: () => { store.setRaw('ghost.hint.install', '1'); el.hidden = true; }
    }, icon('i-x')));
}

function initHome() {
  rain = window.GhostRain ? window.GhostRain.create($('rain'), { size: IS_TOUCH_DEVICE ? 14 : 15, density: 0.55, fps: 22 }) : null;
  $('ver').textContent = VERSION;
  $('btnAdd').addEventListener('click', () => openComputerDialog(null));
  $('btnAddEmpty').addEventListener('click', () => openComputerDialog(null));
  $('btnSettings').addEventListener('click', openSettings);
  $('viewGrid').addEventListener('click', () => { saveSettings({ view: 'grid' }); renderHome(); });
  $('viewList').addEventListener('click', () => { saveSettings({ view: 'list' }); renderHome(); });
  $('search').addEventListener('input', renderHome);
  $('search').addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { $('search').value = ''; renderHome(); }
    if (e.key === 'Enter') {
      const first = $('grid').querySelector('.computer');
      if (first) startConnect(findComputer(first.dataset.id));
    }
  });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && !$('home').hidden) scheduleProbes(); });
  window.addEventListener('online', () => { if (!$('home').hidden) scheduleProbes(); });
  // Keep "used 5 min ago" fresh.
  setInterval(() => { if (!$('home').hidden && !document.hidden) paintStatuses(); }, 60000);
  installHint();
}

// "Connect when Ghost opens". Never takes a computer over from another device, and never
// interrupts someone who already started doing something else.
async function connectAtStart() {
  const c = findComputer(settings.startWith);
  if (!c || IS_LOCAL) return;
  const r = await probe(c.addr);
  if (r.state === 'online' && !session && !$('home').hidden && !overlayOpen() && !menuState) startConnect(c);
}

// The PC that served this page belongs in the list.
async function addServingComputer() {
  if (!SERVED || IS_LOCAL) return null;
  const origin = location.origin;
  let c = computerByOrigin(origin);
  if (!c) {
    c = cleanComputer({ name: '', addr: origin, auto: true, created: Date.now() });
    computers.push(c);
    saveComputers();
  }
  return c;
}
