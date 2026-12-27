// Ghost viewer: the session screen. Picture layout, toolbar, menus, stats,
// clipboard and notices. Mouse, keyboard and touch live in input.js.
'use strict';

const QUALITY_INFO = [
  { value: 'auto', label: 'Auto', sub: 'Adapts to your connection' },
  { value: 'sharp', label: 'Sharp', sub: 'Best for text and still screens' },
  { value: 'smooth', label: 'Smooth', sub: 'Best for video and motion' },
  { value: 'saver', label: 'Data saver', sub: 'For slow or metered connections' }
];

const view = {
  s: null,
  remoteClip: '',
  pendingClip: null,
  thumbTimer: null,
  hudOn: false,
  locked: false,
  layout: { vw: 0, vh: 0, sw: 0, sh: 0, availH: 0, fit: 1, scale: 1, zoom: 1, tx: 0, ty: 0 },
  mouse: null, // last mouse position over the picture (computers), for proportional panning

  // ---------- open / close ----------
  open(s) {
    this.s = s;
    this.locked = false;
    this.displayMode = null;
    this.sizeMenuOpen = false;
    this.watchOnly = false;
    this.noInput = false;
    this.guide = null;
    this.paintStatus = null;
    this.quietFit = false;
    this.fittedFor = null;
    this.delays = [];
    this.remoteClip = '';
    this.pendingClip = null;
    this.layout.zoom = 1;
    this.mouse = null;
    const el = $('session');
    el.hidden = false;
    el.classList.toggle('touch', IS_TOUCH_DEVICE);
    el.classList.remove('reconnecting', 'live');
    document.body.classList.add('in-session');
    $('tbName').textContent = displayName(s.c);
    $('tbRtt').textContent = '';
    $('tbDot').className = 'dot checking';
    $('hud').hidden = true;
    $('notice').hidden = true;
    $('keybar').hidden = true;
    this.paintModeIcon();
    this.paintScaleIcon();
    this.applyCursor();
    this.toolbar.expand(0);
    for (const b of document.querySelectorAll('#toolbar [data-act="displays"]')) b.hidden = true;
    if (window.ghostInput) window.ghostInput.attach(s);
    requestAnimationFrame(() => this.relayout());
  },

  close() {
    clearInterval(this.thumbTimer);
    closeMenu();
    if (window.ghostInput) window.ghostInput.detach();
    keepAwake.off();
    this.exitFullscreen();
    const v = $('screen');
    v.srcObject = null;
    const a = $('audio');
    a.srcObject = null;
    $('session').hidden = true;
    $('session').classList.remove('reconnecting', 'live');
    $('notice').hidden = true;
    $('hud').hidden = true;
    $('keybar').hidden = true;
    $('pointerRing').hidden = true;
    document.body.classList.remove('in-session');
    for (const t of document.querySelectorAll('.toast[data-toast^="file-"], .toast[data-toast="clip"], .toast[data-toast="sound"], .toast[data-toast="tip"]')) t.remove();
    this.s = null;
  },

  onLive(wasLost) {
    const el = $('session');
    el.classList.add('live');
    el.classList.remove('reconnecting');
    this.notice(this.stateNotice());
    this.relayout();
    keepAwake.on();
    this.applyStatsVisibility();
    if (!wasLost) {
      this.restoreView();
      this.toolbar.expand(3500);
      this.firstTips();
    } else {
      toast('Reconnected', { type: 'ok', duration: 1800, id: 'reconnected' });
    }
    if (!IS_TOUCH_DEVICE && !overlayOpen()) $('kbd').focus({ preventScroll: true });
    clearInterval(this.thumbTimer);
    this.thumbTimer = setInterval(() => this.saveThumbnail(), 30000);
    setTimeout(() => this.saveThumbnail(), 4000);
  },

  firstTips() {
    if (!IS_TOUCH_DEVICE || !$('notice').hidden || store.getRaw('ghost.tip.gestures')) return;
    store.setRaw('ghost.tip.gestures', '1');
    toast(settings.inputMode === 'trackpad'
      ? 'Trackpad mode: drag to move the pointer, tap to click, two fingers to scroll or right-click.'
      : 'Tap to click. Two fingers scroll, pinch to zoom, two-finger tap right-clicks. Three fingers: keyboard.',
    { type: 'info', icon: 'i-touch', id: 'tip', duration: 7000 });
  },

  // ---------- picture layout ----------
  relayout(keep) {
    const v = $('screen');
    const stage = $('stage');
    const L = this.layout;
    const vw = v.videoWidth || L.vw || 16;
    const vh = v.videoHeight || L.vh || 9;
    const sw = stage.clientWidth || window.innerWidth;
    const sh = stage.clientHeight || window.innerHeight;
    const prev = { ...L };
    L.vw = vw;
    L.vh = vh;
    L.sw = sw;
    L.sh = sh;
    L.availH = this.visibleHeight(sh);
    L.fit = Math.min(sw / vw, sh / vh);
    const touch = IS_TOUCH_DEVICE;
    const base = touch ? L.fit : settings.scale === 'actual' ? 1 : settings.scale === 'fill' && this.canFill() ? L.fit * this.fillZoom() : L.fit;
    const maxZoom = clamp(4 / Math.max(base, 0.01), 1, 8);
    L.zoom = clamp(L.zoom, 1, maxZoom);
    L.scale = base * L.zoom;
    const canvas = $('canvas');
    canvas.style.width = `${vw}px`;
    canvas.style.height = `${vh}px`;
    if (keep && prev.scale) {
      // Keep the point under `keep` (stage coordinates) in place.
      const rx = (keep.x - prev.tx) / prev.scale;
      const ry = (keep.y - prev.ty) / prev.scale;
      L.tx = keep.x - rx * L.scale;
      L.ty = keep.y - ry * L.scale;
    }
    if (!touch && this.mouse && this.overflows()) this.panToMouse(false);
    this.clampPan();
    this.applyTransform();
  },

  // How much larger the picture must be to fill the screen instead of leaving empty bands
  // (a wide PC screen on an upright phone, or an ultrawide one in a laptop window).
  fillZoom() {
    const L = this.layout;
    return Math.max(L.sw / L.vw, L.sh / L.vh) / (Math.min(L.sw / L.vw, L.sh / L.vh) || 1);
  },
  // Only worth offering when it makes a real difference.
  canFill() { return this.fillZoom() > 1.12; },

  // Phones and tablets: one tap fills the screen with the picture, the next shows all of it again.
  toggleFill() {
    const L = this.layout;
    if (L.zoom > 1.02) {
      L.zoom = 1;
      this.relayout();
      toast('Showing the whole screen', { type: 'info', icon: 'i-fit', id: 'fill', duration: 1600 });
    } else {
      this.setZoom(this.fillZoom());
      toast(settings.inputMode === 'trackpad' ? 'Filled. The view follows the pointer.' : 'Filled. Drag with one finger to look around.',
        { type: 'info', icon: 'i-fill', id: 'fill', duration: 2600 });
    }
  },

  // The fill button shows what a tap will do, and hides when filling would change nothing.
  paintFill() {
    const btn = this.fillBtn || (this.fillBtn = document.querySelector('#toolbar [data-act="fill"]'));
    if (!btn) return;
    const zoomed = this.layout.zoom > 1.02;
    const state = !IS_TOUCH_DEVICE || !(zoomed || this.canFill()) ? 'off' : zoomed ? 'in' : 'out';
    if (btn.dataset.state === state) return;
    btn.dataset.state = state;
    btn.hidden = state === 'off';
    const title = zoomed ? 'Show the whole screen' : 'Fill the screen';
    btn.title = title;
    btn.setAttribute('aria-label', title);
    $('fillIcon').setAttribute('href', zoomed ? '#i-fit' : '#i-fill');
  },

  visibleHeight(sh) {
    let h = sh;
    const vv = window.visualViewport;
    if (vv && IS_TOUCH_DEVICE) h = Math.min(h, vv.height + vv.offsetTop);
    const kb = $('keybar');
    if (!kb.hidden) h -= kb.offsetHeight;
    return Math.max(80, h);
  },

  overflows() {
    const L = this.layout;
    return L.vw * L.scale > L.sw + 0.5 || L.vh * L.scale > L.availH + 0.5;
  },

  clampPan() {
    const L = this.layout;
    const cw = L.vw * L.scale;
    const ch = L.vh * L.scale;
    L.tx = cw <= L.sw ? (L.sw - cw) / 2 : clamp(L.tx, L.sw - cw, 0);
    L.ty = ch <= L.availH ? (L.availH - ch) / 2 : clamp(L.ty, L.availH - ch, 0);
  },

  applyTransform() {
    const L = this.layout;
    $('canvas').style.transform = `translate3d(${L.tx}px, ${L.ty}px, 0) scale(${L.scale})`;
    if (window.ghostInput) window.ghostInput.onLayout();
    this.paintFill();
    if (!IS_TOUCH_DEVICE && this.canFilled !== this.canFill()) { this.canFilled = this.canFill(); this.paintScaleIcon(); }
    this.rememberView();
  },

  // Phones and tablets: remember the zoom and the spot you were looking at, per PC.
  rememberView() {
    if (!IS_TOUCH_DEVICE || !this.s || !this.s.live || this.restoringView) return;
    clearTimeout(this.viewTimer);
    this.viewTimer = setTimeout(() => {
      const s = this.s;
      if (!s || !s.live) return;
      const L = this.layout;
      const c = this.toRemote(L.sw / 2, L.availH / 2);
      const next = L.zoom > 1.02 ? { zoom: Math.round(L.zoom * 100) / 100, cx: clamp(c.x, 0, 1), cy: clamp(c.y, 0, 1) } : null;
      if (JSON.stringify(next) === JSON.stringify(s.c.view || null)) return;
      s.c.view = next;
      saveComputers();
    }, 600);
  },

  restoreView() {
    const s = this.s;
    const saved = s && s.c.view;
    if (!IS_TOUCH_DEVICE || !saved || !(saved.zoom > 1.02)) return;
    this.restoringView = true;
    const L = this.layout;
    L.zoom = saved.zoom;
    this.relayout();
    // Put the remembered spot back in the middle of the screen.
    L.tx = L.sw / 2 - saved.cx * L.vw * L.scale;
    L.ty = L.availH / 2 - saved.cy * L.vh * L.scale;
    this.clampPan();
    this.applyTransform();
    this.restoringView = false;
  },

  // Computers: when the picture is bigger than the window, the view follows the mouse.
  panToMouse(apply = true) {
    const L = this.layout;
    const m = this.mouse;
    if (!m) return;
    const cw = L.vw * L.scale;
    const ch = L.vh * L.scale;
    if (cw > L.sw) L.tx = -(cw - L.sw) * clamp(m.x / L.sw, 0, 1);
    if (ch > L.availH) L.ty = -(ch - L.availH) * clamp(m.y / L.availH, 0, 1);
    if (apply) { this.clampPan(); this.applyTransform(); }
  },

  setZoom(z, at) {
    const L = this.layout;
    const prevZoom = L.zoom;
    L.zoom = z;
    this.relayout(at || { x: L.sw / 2, y: L.availH / 2 });
    return L.zoom !== prevZoom;
  },

  panBy(dx, dy) {
    const L = this.layout;
    L.tx += dx;
    L.ty += dy;
    this.clampPan();
    this.applyTransform();
  },

  // Stage coordinates ⇄ normalized PC coordinates (0..1).
  toRemote(x, y) {
    const L = this.layout;
    return { x: (x - L.tx) / (L.vw * L.scale), y: (y - L.ty) / (L.vh * L.scale) };
  },
  toStage(nx, ny) {
    const L = this.layout;
    return { x: L.tx + nx * L.vw * L.scale, y: L.ty + ny * L.vh * L.scale };
  },

  // Make sure a PC point is on screen (trackpad cursor, typing above the keyboard).
  reveal(nx, ny, margin = 48) {
    const L = this.layout;
    const p = this.toStage(nx, ny);
    let dx = 0;
    let dy = 0;
    if (p.x < margin) dx = margin - p.x;
    else if (p.x > L.sw - margin) dx = L.sw - margin - p.x;
    if (p.y < margin) dy = margin - p.y;
    else if (p.y > L.availH - margin) dy = L.availH - margin - p.y;
    if (dx || dy) this.panBy(dx, dy);
  },

  applyCursor() {
    const stage = $('stage');
    stage.classList.remove('cursor-dot', 'cursor-none', 'cursor-arrow');
    if (!IS_TOUCH_DEVICE) stage.classList.add(`cursor-${settings.localCursor}`);
  },

  // ---------- toolbar ----------
  toolbar: {
    timer: null,
    expand(holdMs) {
      $('tbWrap').classList.remove('collapsed');
      this.arm(holdMs);
    },
    collapse() {
      if (menuState && menuState.anchor && $('toolbar').contains(menuState.anchor)) return;
      if ($('toolbar').contains(document.activeElement) && !IS_TOUCH_DEVICE) return;
      $('tbWrap').classList.add('collapsed');
    },
    arm(ms) {
      clearTimeout(this.timer);
      if (ms) this.timer = setTimeout(() => this.collapse(), ms);
    },
    get collapsed() { return $('tbWrap').classList.contains('collapsed'); }
  },

  onToolbar(act, btn) {
    const s = this.s;
    if (!s) return;
    this.toolbar.arm(0);
    switch (act) {
      case 'keyboard': window.ghostInput.toggleKeyboard(); this.toolbar.arm(1500); break;
      case 'mode': {
        const next = settings.inputMode === 'trackpad' ? 'touch' : 'trackpad';
        saveSettings({ inputMode: next });
        this.paintModeIcon();
        window.ghostInput.onModeChange();
        toast(next === 'trackpad'
          ? 'Trackpad mode: drag anywhere to move the pointer, tap to click.'
          : 'Touch mode: tap exactly where you want to click.', { type: 'info', icon: next === 'trackpad' ? 'i-trackpad' : 'i-touch', id: 'mode', duration: 2800 });
        this.toolbar.arm(2500);
        break;
      }
      case 'displays': this.displaysMenu(btn); break;
      case 'keys': this.shortcutsMenu(btn); break;
      case 'clipboard': this.clipboardMenu(btn); break;
      case 'files': this.filesMenu(btn); break;
      case 'quality': this.qualityMenu(btn); break;
      case 'scale': {
        // Fit the window → fill it (when that differs) → actual size → fit again.
        const now = this.scaleMode();
        const next = now === 'fit' ? (this.canFill() ? 'fill' : 'actual') : now === 'fill' ? 'actual' : 'fit';
        saveSettings({ scale: next });
        this.layout.zoom = 1;
        this.paintScaleIcon();
        this.relayout();
        if (next === 'fill') toast('Fills the window. Move the mouse to look around.', { type: 'info', icon: 'i-fill', id: 'fill', duration: 2600 });
        this.toolbar.arm(2500);
        break;
      }
      case 'fill': this.toggleFill(); this.toolbar.arm(2500); break;
      case 'fullscreen': this.toggleFullscreen(); break;
      case 'disconnect': s.end('user'); break;
      case 'status': this.statusMenu(btn); break;
      default:
    }
  },

  menuClosed() { this.toolbar.arm(IS_TOUCH_DEVICE ? 2500 : 1500); },

  filesMenu(anchor) {
    const s = this.s;
    const canPull = !!(s.hostInfo && s.hostInfo.pull);
    openMenu(anchor, [
      menuTitle('Files'),
      menuItem({ icon: 'i-upload', label: say`Send files to the PC`, sub: 'They land in Downloads › Ghost', onClick: () => $('filePick').click() }),
      canPull ? menuItem({ icon: 'i-download', label: say`Get files from the PC`, sub: say`Pick them in a window on the PC`, onClick: () => s.files.requestFromPc() }) : null,
      menuSep(),
      s.hostInfo && s.hostInfo.picture ? menuItem({ icon: 'i-image', label: 'Paste a picture', sub: say`Goes straight into the app that’s open on the PC`, onClick: () => $('picturePick').click() }) : null,
      menuItem({ icon: 'i-camera', label: 'Save a picture of the screen', sub: 'Exactly what you see now, on this device', onClick: () => this.saveScreenshot() })
    ], { onClose: () => this.menuClosed() });
  },

  // ---------- the PC's screen size (resolution) ----------
  deviceScreen() {
    // This device's screen in pixels, capped so text on the PC stays readable on a phone.
    const k = Math.min(window.devicePixelRatio || 1, 2);
    return { width: Math.round(window.innerWidth * k), height: Math.round(window.innerHeight * k) };
  },

  screenSizeMenu(anchor) {
    const s = this.s;
    this.sizeAnchor = anchor;
    const m = this.displayMode;
    const items = [menuTitle(say`Screen size on the PC`)];
    if (!m) {
      items.push(h('div', { class: 'menu-row' }, h('span', { class: 'spinner' }), h('span', { class: 'grow faint' }, say`Asking the PC…`)));
      s.send({ type: 'display-mode', op: 'list' });
    } else if (m.supported === false) {
      items.push(h('div', { class: 'menu-foot' }, 'Changing the screen size works on Windows PCs.'));
    } else if (!m.modes || !m.modes.length) {
      items.push(h('div', { class: 'menu-foot' }, m.error || say`The PC didn’t list its screen sizes.`));
    } else {
      items.push(menuItem({
        icon: 'i-fit', label: IS_TOUCH_DEVICE ? 'Fit this phone or tablet' : 'Fit this screen',
        sub: say`Picks the PC screen size closest to this device`,
        onClick: () => this.fitScreen()
      }));
      items.push(h('div', { class: 'menu-row' },
        h('span', { class: 'grow' }, 'Fit every time I connect', h('span', { class: 'mi-sub' }, 'On this device only')),
        switchControl(!!s.c.autoFit, (on) => { s.c.autoFit = on; saveComputers(); if (on) { closeMenu(); this.fitScreen(); } }, 'Fit every time I connect')));
      items.push(menuSep());
      for (const mode of m.modes) {
        items.push(menuItem({
          label: `${mode.width} × ${mode.height}`,
          checked: mode.width === m.width && mode.height === m.height,
          onClick: () => this.askDisplayMode({ op: 'set', width: mode.width, height: mode.height })
        }));
      }
      if (m.changed) items.push(menuSep(), menuItem({ icon: 'i-monitor', label: say`Back to the PC’s normal size`, onClick: () => this.askDisplayMode({ op: 'reset' }) }));
      items.push(h('div', { class: 'menu-foot' }, say`Ghost puts the PC’s screen back when you disconnect.`));
    }
    openMenu(anchor, items, { force: true, onClose: () => { this.sizeMenuOpen = false; this.menuClosed(); } });
    this.sizeMenuOpen = true;
  },

  fitScreen(quietly) {
    this.quietFit = !!quietly;
    this.askDisplayMode({ op: 'fit', ...this.deviceScreen() });
  },

  askDisplayMode(msg) {
    this.s.send({ type: 'display-mode', ...msg });
    if (this.quietFit) return;
    toast(say`Changing the PC’s screen size…`, { type: 'info', spinner: true, id: 'display', duration: 6000 });
  },

  onDisplayMode(m) {
    this.displayMode = m;
    if (m.op === 'list') {
      // The menu was waiting for this list: show it filled in.
      if (this.sizeMenuOpen && this.sizeAnchor && this.sizeAnchor.isConnected) this.screenSizeMenu(this.sizeAnchor);
      return;
    }
    const t = document.querySelector('.toast[data-toast="display"]');
    if (t) t.remove();
    const quiet = this.quietFit;
    this.quietFit = false;
    if (quiet && (!m.ok || m.same)) return;
    if (!m.ok) { toast(m.error || say`The PC couldn’t change its screen size.`, { type: 'error', id: 'display' }); return; }
    toast(m.op === 'reset' ? say`The PC’s screen is back to normal` : m.same ? say`The PC is already at ${m.width} × ${m.height}` : say`The PC’s screen is now ${m.width} × ${m.height}`, { type: 'ok', id: 'display' });
    this.layout.zoom = 1;
    requestAnimationFrame(() => this.relayout());
  },

  paintModeIcon() {
    const use = $('modeIcon');
    if (use) use.setAttribute('href', settings.inputMode === 'trackpad' ? '#i-trackpad' : '#i-touch');
    const btn = document.querySelector('#toolbar [data-act="mode"]');
    if (btn) btn.title = settings.inputMode === 'trackpad' ? 'Trackpad mode (tap for touch mode)' : 'Touch mode (tap for trackpad mode)';
  },

  // What the picture does in a computer's window right now. "Fill" counts only while it differs from fitting.
  scaleMode() {
    return settings.scale === 'actual' ? 'actual' : settings.scale === 'fill' && this.canFill() ? 'fill' : 'fit';
  },

  paintScaleIcon() {
    const mode = this.scaleMode();
    const use = $('scaleIcon');
    if (use) use.setAttribute('href', mode === 'actual' ? '#i-actual' : mode === 'fill' ? '#i-fill' : '#i-fit');
    const btn = document.querySelector('#toolbar [data-act="scale"]');
    if (btn) {
      btn.title = mode === 'actual' ? 'Actual size (click to fit the window)'
        : mode === 'fill' ? 'Fills the window (click for actual size)'
          : this.canFill() ? 'Fit to window (click to fill the window)' : 'Fit to window (click for actual size)';
    }
  },

  // ---------- menus ----------
  statusMenu(anchor) {
    const s = this.s;
    const live = h('div');
    this.paintStatus = () => fill(live, ...this.statusFigures());
    this.paintStatus();
    const items = [
      menuTitle(displayName(s.c)),
      h('div', { class: 'menu-row mono small' },
        h('span', { class: 'grow faint' }, prettyAddress(s.c.addr)),
        this.noInput ? h('span', { class: 'pill warn' }, 'view only') : null),
      live,
      menuSep(),
      ...this.wakeItems(),
      menuItem({ icon: 'i-chart', label: 'Show connection stats', checked: this.hudOn, onClick: () => { saveSettings({ showStats: !settings.showStats }); this.applyStatsVisibility(); } }),
      IS_TOUCH_DEVICE && this.layout.zoom > 1.01 ? menuItem({ icon: 'i-fit', label: 'Zoom out to fit', onClick: () => { this.layout.zoom = 1; this.relayout(); } }) : null,
      menuItem({ icon: 'i-x', label: 'Release stuck keys and mouse', onClick: () => { window.ghostInput.releaseAll(); toast('Released all keys and buttons', { type: 'ok', id: 'released' }); } }),
      s.pcUpdate ? menuItem({ icon: 'i-info', label: say`Update this PC to Ghost ${s.pcUpdate}`, sub: 'Reconnects by itself in about a minute', onClick: () => s.updatePc() }) : null,
      menuSep(),
      ...this.switchItems(),
      menuItem({ icon: 'i-power', label: 'Disconnect', danger: true, onClick: () => s.end('user') })
    ];
    openMenu(anchor, items, { onClose: () => { this.paintStatus = null; this.menuClosed(); }, className: 'menu-status' });
  },

  // The live figures in the status menu: the connection, then the computer itself.
  statusFigures() {
    const st = this.s.localStats || {};
    const hs = this.s.hostStats || {};
    const pc = hs.pc;
    const kbps = st.kbps != null ? st.kbps : hs.kbps;
    return [
      h('div', { class: 'menu-stats mono' },
        h('div', { class: 'stat stat-wide' },
          h('span', { class: 'stat-k' }, 'Delay'),
          h('span', { class: 'stat-v' }, st.rtt != null ? `${st.rtt} ms` : '–'),
          sparkline(this.delays)),
        statCell('Picture', st.width ? `${st.width}×${st.height}` : '–'),
        statCell('Frames', st.fps != null ? `${st.fps} fps` : '–'),
        statCell('Speed', kbps != null ? formatRate(kbps) : '–'),
        statCell('Link', st.link || '–')),
      pc ? h('div', { class: 'menu-stats mono' },
        statCell(say`PC processor`, pc.cpu != null ? `${pc.cpu} %` : '–'),
        statCell(say`PC memory`, pc.memTotal ? `${Math.round((pc.memUsed / pc.memTotal) * 100)} %` : '–'),
        statCell('Disk free', pc.diskFree != null ? formatBytes(pc.diskFree) : '–'),
        statCell(say`PC on for`, pc.uptime != null ? formatUptime(pc.uptime) : '–')) : null
    ].filter(Boolean);
  },

  // Other saved computers that this PC can wake over the home network.
  wakeItems() {
    const s = this.s;
    const others = computers.filter((c) => c.id !== s.c.id && c.macs && c.macs.length);
    return others.slice(0, 4).map((c) => menuItem({
      icon: 'i-power', label: `Wake ${displayName(c)}`, sub: `Asks ${displayName(s.c)} to wake it on the home network`,
      onClick: () => { for (const mac of c.macs) s.signal({ type: 'wake', mac }); }
    }));
  },

  // The other saved computers, one tap away.
  switchItems() {
    return sortedComputers().filter((c) => c.id !== this.s.c.id).slice(0, 4)
      .map((c) => menuItem({ icon: 'i-swap', label: `Switch to ${displayName(c)}`, onClick: () => switchTo(c) }));
  },

  displaysMenu(anchor) {
    const d = this.s && this.s.displays;
    if (!d || !Array.isArray(d.displays) || !d.displays.length) return;
    const list = d.displays;
    const minX = Math.min(...list.map((x) => x.bounds.x));
    const minY = Math.min(...list.map((x) => x.bounds.y));
    const maxX = Math.max(...list.map((x) => x.bounds.x + x.bounds.width));
    const maxY = Math.max(...list.map((x) => x.bounds.y + x.bounds.height));
    const W = 252;
    const H = 86;
    const k = Math.min(W / (maxX - minX), H / (maxY - minY));
    const offX = (W - (maxX - minX) * k) / 2;
    const offY = (H - (maxY - minY) * k) / 2;
    const pick = (id) => {
      closeMenu();
      if (String(id) === String(d.activeId)) return;
      this.s.send({ type: 'switch-display', displayId: id });
      toast('Switching display…', { type: 'info', spinner: true, id: 'display', duration: 2500 });
    };
    const map = h('div', { class: 'displays-map', style: { width: `${W}px` } },
      list.map((x, i) => h('button', {
        type: 'button',
        class: String(x.id) === String(d.activeId) ? 'on' : null,
        title: x.label || `Display ${i + 1}`,
        style: {
          left: `${offX + (x.bounds.x - minX) * k + 2}px`,
          top: `${offY + (x.bounds.y - minY) * k + 2}px`,
          width: `${Math.max(18, x.bounds.width * k - 4)}px`,
          height: `${Math.max(14, x.bounds.height * k - 4)}px`
        },
        onclick: () => pick(x.id)
      }, String(x.index || i + 1))));
    const items = [
      menuTitle('Show display'),
      map,
      ...list.map((x, i) => menuItem({
        icon: 'i-monitor',
        label: x.label || `Display ${x.index || i + 1}`,
        sub: `${x.pixels ? `${x.pixels.width} × ${x.pixels.height}` : `${x.bounds.width} × ${x.bounds.height}`}${x.primary ? ' · main' : ''}`,
        checked: String(x.id) === String(d.activeId),
        onClick: () => pick(x.id)
      }))
    ];
    openMenu(anchor, items, { onClose: () => this.menuClosed() });
  },

  shortcutsMenu(anchor) {
    const items = [menuTitle(say`Send to the PC`)];
    for (const sc of remote.shortcuts) {
      if (sc.sep) { items.push(menuSep()); continue; }
      items.push(menuItem({ label: sc.label, keys: sc.show, onClick: () => window.ghostInput.combo(sc.keys) }));
    }
    items.push(menuSep());
    if (IS_TOUCH_DEVICE) {
      items.push(menuItem({ icon: 'i-keyboard', label: $('keybar').hidden ? 'Show the key bar' : 'Hide the key bar', onClick: () => window.ghostInput.toggleKeybar() }));
    }
    items.push(menuItem({ icon: 'i-x', label: 'Release stuck keys and mouse', onClick: () => { window.ghostInput.releaseAll(); toast('Released all keys and buttons', { type: 'ok', id: 'released' }); } }));
    if (this.s.hostInfo && this.s.hostInfo.lock) items.push(menuItem({ icon: 'i-lock', label: say`Lock the PC…`, onClick: () => this.askLock() }));
    items.push(h('div', { class: 'menu-foot' }, remote.cannot));
    openMenu(anchor, items, { onClose: () => this.menuClosed() });
  },

  async askLock() {
    const s = this.s;
    const ok = await confirmDialog({
      title: `Lock ${displayName(s.c)}?`,
      message: say`Ghost can’t unlock it again from here: someone has to sign in at the PC. To keep it reachable, just disconnect instead.`,
      confirm: 'Lock it',
      danger: true
    });
    if (ok && this.s === s) s.send({ type: 'lock' });
  },

  qualityMenu(anchor) {
    const s = this.s;
    const current = settings.quality;
    const items = [menuTitle('Picture')];
    for (const q of QUALITY_INFO) {
      items.push(menuItem({
        label: q.label, sub: q.sub, checked: q.value === current,
        onClick: () => {
          saveSettings({ quality: q.value });
          s.send({ type: 'quality', preset: q.value });
        }
      }));
    }
    if (remote.isWindows) {
      items.push(menuItem({ icon: 'i-monitor', label: say`Screen size on the PC…`, sub: say`Make the PC’s screen fit this device`, keepOpen: true, onClick: () => { closeMenu(); this.screenSizeMenu(anchor); } }));
    }
    items.push(menuSep(), menuTitle('Sound'));
    const hasSound = !s.hostInfo || s.hostInfo.sound !== false;
    items.push(h('div', { class: 'menu-row' },
      icon(settings.sound ? 'i-volume' : 'i-mute', 'menu-row-icon'),
      h('span', { class: 'grow' }, say`Sound from the PC`, !hasSound ? h('span', { class: 'mi-sub' }, say`Turned off in Ghost on the PC`) : null),
      switchControl(settings.sound && hasSound, (on) => this.setSound(on), say`Sound from the PC`)));
    items.push(h('div', { class: 'menu-row' },
      icon('i-chart', 'menu-row-icon'),
      h('span', { class: 'grow' }, 'Connection stats'),
      switchControl(settings.showStats, (on) => { saveSettings({ showStats: on }); this.applyStatsVisibility(); }, 'Connection stats')));
    openMenu(anchor, items, { onClose: () => this.menuClosed() });
  },

  setSound(on) {
    saveSettings({ sound: on });
    const a = $('audio');
    a.muted = !on;
    if (on) { const p = a.play(); if (p && p.catch) p.catch(() => this.soundBlocked()); }
    if (this.s) this.s.send({ type: 'audio', enabled: on });
  },

  soundBlocked() {
    toast('Sound is ready. Tap to turn it on.', {
      type: 'info', icon: 'i-volume', id: 'sound', duration: 8000,
      action: { label: 'Turn on', onClick: () => { const a = $('audio'); a.muted = false; a.play().catch(() => {}); } }
    });
  },

  clipboardMenu(anchor) {
    const s = this.s;
    const ta = h('textarea', { class: 'input', placeholder: say`Type or paste text for the PC`, rows: '3', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false' });
    const sendClip = h('button', { class: 'btn btn-secondary btn-sm', type: 'button' }, say`Copy to PC`);
    const typeIt = h('button', { class: 'btn btn-secondary btn-sm', type: 'button', title: say`Types the text on the PC, for boxes that don’t allow pasting` }, 'Type it');
    sendClip.addEventListener('click', () => {
      if (!ta.value) return ta.focus();
      s.send({ type: 'clipboard', text: ta.value });
      this.remoteClip = ta.value;
      closeMenu();
      toast(say`On the PC’s clipboard. Paste it there with ${remote.paste}.`, { type: 'ok', id: 'clip' });
    });
    typeIt.addEventListener('click', () => {
      if (!ta.value) return ta.focus();
      s.send({ type: 'text', text: ta.value });
      closeMenu();
    });
    const has = !!this.remoteClip;
    const copyBtn = h('button', { class: 'btn btn-primary btn-sm', type: 'button', disabled: !has }, icon('i-copy'), 'Copy here');
    copyBtn.addEventListener('click', async () => {
      const ok = await copyText(this.remoteClip);
      this.pendingClip = null;
      closeMenu();
      toast(ok ? 'Copied to this device' : 'Your browser blocked copying', { type: ok ? 'ok' : 'error', id: 'clip' });
    });
    const items = [
      menuTitle(say`PC clipboard`),
      h('div', { class: 'menu-pad' },
        h('div', { class: `clip-preview${has ? '' : ' is-empty'}` }, has ? truncate(this.remoteClip, 600) : say`Nothing yet. Copy text on the PC and it shows up here.`),
        has ? h('div', { class: 'menu-actions' }, copyBtn) : null),
      menuSep(),
      menuTitle(say`Send to the PC`),
      h('div', { class: 'menu-pad' }, ta, h('div', { class: 'menu-actions' }, typeIt, sendClip))
    ];
    openMenu(anchor, items, { onClose: () => this.menuClosed(), className: 'menu-clip' });
    if (!IS_TOUCH_DEVICE) ta.focus({ preventScroll: true });
  },

  // ---------- messages from the PC ----------
  onHostInfo(info) {
    if (info.platform) remote.set(info.platform);
    // Once per connection: the PC puts its screen back whenever this device leaves.
    if (this.s.c.autoFit && remote.isWindows && this.fittedFor !== this.s.sessionId) {
      this.fittedFor = this.s.sessionId;
      this.fitScreen(true);
    }
    $('tbName').textContent = displayName(this.s.c);
    const fileBtn = document.querySelector('#toolbar [data-act="files"]');
    if (fileBtn) fileBtn.hidden = info.files === false;
  },

  onDisplays(d) {
    const many = d && Array.isArray(d.displays) && d.displays.length > 1;
    for (const b of document.querySelectorAll('#toolbar [data-act="displays"]')) b.hidden = !many;
    const t = document.querySelector('.toast[data-toast="display"]');
    if (t) t.remove();
    requestAnimationFrame(() => this.relayout());
  },

  onRemoteClipboard(text) {
    if (!text || text === this.remoteClip) return;
    this.remoteClip = text;
    if (!settings.clipboardSync) return;
    if (navigator.clipboard && window.isSecureContext && document.hasFocus()) {
      navigator.clipboard.writeText(text).then(() => { this.pendingClip = null; }, () => this.queueClip(text));
    } else {
      this.queueClip(text);
    }
  },

  // Browsers only allow copying during a tap or key press: hold the text until then.
  queueClip(text) {
    this.pendingClip = text;
    if (IS_TOUCH_DEVICE) {
      toast(say`Copied on the PC: “${truncate(text, 40)}”`, {
        type: 'info', icon: 'i-clipboard', id: 'clip', duration: 6000,
        action: { label: 'Copy here', onClick: () => { copyWithCommand(text); this.pendingClip = null; } }
      });
    }
  },

  flushClipboard() {
    if (!this.pendingClip || IS_TOUCH_DEVICE) return;
    const text = this.pendingClip;
    this.pendingClip = null;
    copyWithCommand(text);
  },

  onHostState(st) {
    this.locked = !!(st && st.locked);
    this.guide = st && st.guide && Array.isArray(st.guide.steps) ? st.guide : null;
    this.noInput = !!st && st.input === false;
    if (!this.noInput) this.watchOnly = false;
    if (this.s && this.s.live) this.notice(this.stateNotice());
  },

  // What stands between you and the picture right now, if anything.
  stateNotice() {
    if (this.locked) return this.lockedNotice();
    if (this.noInput && !this.watchOnly) return this.noInputNotice();
    return null;
  },

  // macOS silently ignores every click and key until its owner allows Ghost to control it.
  noInputNotice() {
    return {
      kind: 'warn', icon: 'i-touch',
      title: 'Your taps and keys aren’t getting through',
      text: `You can see ${displayName(this.s.c)}, but macOS isn’t letting Ghost control it yet. At the Mac:`,
      steps: this.guide ? this.guide.steps.map(String) : ['Open Ghost and follow the steps at the top of its window.'],
      actions: [
        { label: 'Disconnect', onClick: () => this.s && this.s.end('user') },
        { label: 'Just watch', primary: true, onClick: () => { this.watchOnly = true; this.notice(null); } }
      ]
    };
  },

  lockedNotice() {
    return {
      kind: 'warn', icon: 'i-lock',
      title: say`The PC is locked`,
      text: say`${remote.system} doesn’t let any app show or type on its lock and sign-in screens, so Ghost can’t unlock it from here. Someone at the PC needs to sign in; this picture comes back by itself the moment they do. To avoid this, don’t lock the PC before you leave (Ghost still asks for your PIN).`,
      actions: [{ label: 'Disconnect', onClick: () => this.s && this.s.end('user') }]
    };
  },

  onQuality(preset) {
    if (preset && preset !== settings.quality && QUALITY_INFO.some((q) => q.value === preset)) saveSettings({ quality: preset });
  },

  // fresh: this device just measured the delay itself (the computer's own figures come in between).
  onStats(fresh) {
    const s = this.s;
    if (!s) return;
    const st = s.localStats || {};
    const rtt = st.rtt != null ? st.rtt : s.hostStats && s.hostStats.rtt;
    $('tbRtt').textContent = rtt != null ? `${rtt} ms` : '';
    const loss = st.loss || 0;
    const good = rtt == null ? null : rtt < 60 && loss < 0.02 ? 'online' : rtt < 150 && loss < 0.08 ? 'busy' : 'error';
    $('tbDot').className = `dot ${s.live ? good || 'online' : 'checking'}`;
    if (fresh && rtt != null) { this.delays.push(rtt); if (this.delays.length > 60) this.delays.shift(); }
    if (this.paintStatus) this.paintStatus();
    if (this.hudOn) this.paintHud();
  },

  applyStatsVisibility() {
    this.hudOn = !!settings.showStats;
    $('hud').hidden = !this.hudOn || !this.s || !this.s.live;
    if (this.hudOn) this.paintHud();
  },

  paintHud() {
    const s = this.s;
    if (!s) return;
    const st = s.localStats || {};
    const hs = s.hostStats || {};
    const line = (k, v) => h('div', null, h('span', { class: 'k' }, k), v);
    const fpsTxt = st.fps != null ? `${st.fps}` : '–';
    const res = st.width ? `${st.width}×${st.height}` : hs.width ? `${hs.width}×${hs.height}` : '–';
    const codec = (st.codec || hs.codec || '').toUpperCase();
    const enc = hs.encoder ? ` · ${/hardware|mediafoundation|nvenc|qsv|amf|videotoolbox/i.test(hs.encoder) ? 'hardware' : 'software'}` : '';
    const limit = hs.limit && hs.limit !== 'none' ? (hs.limit === 'bandwidth' ? 'network' : hs.limit === 'cpu' ? say`PC busy` : hs.limit) : null;
    fill($('hud'),
      line('LINK', h('b', null, st.link || '–')),
      line('DELAY', st.rtt != null ? `${st.rtt} ms` : '–'),
      line('PICTURE', `${res} · ${fpsTxt} fps`),
      line('SPEED', st.kbps != null ? formatRate(st.kbps) : '–'),
      line('VIDEO', codec ? `${codec}${enc}` : '–'),
      line('LOSS', `${((st.loss || 0) * 100).toFixed(1)} %`),
      limit ? line('LIMIT', h('span', { class: 'warn' }, limit)) : null);
  },

  // ---------- notices over the picture ----------
  notice(n) {
    const el = $('notice');
    if (!n) { el.hidden = true; el.replaceChildren(); this.noticeKey = ''; return; }
    const tip = document.querySelector('.toast[data-toast="tip"]');
    if (tip) tip.remove();
    const actions = (n.actions || []).filter(Boolean);
    this.noticeActions = actions;
    // Same message as on screen already (a retry while reconnecting): leave it be, so nothing flickers.
    const key = JSON.stringify([n.kind || '', n.icon || '', !!n.spinner, n.title, n.text || '', n.steps || [], actions.map((a) => [a.label, !!a.primary])]);
    if (key === this.noticeKey && !el.hidden) return;
    this.noticeKey = key;
    el.className = `notice ${n.kind || ''}`;
    fill(el,
      h('div', { class: 'notice-icon' }, n.spinner ? h('span', { class: 'spinner' }) : icon(n.icon || 'i-info')),
      h('h3', null, n.title),
      n.text ? h('p', null, n.text) : null,
      n.steps ? h('ol', { class: 'steps' }, n.steps.map((t) => h('li', null, t))) : null,
      actions.length ? h('div', { class: 'notice-actions' }, actions.map((a, i) => h('button', {
        class: `btn ${a.primary ? 'btn-primary' : 'btn-quiet'}`, type: 'button',
        onclick: () => { const act = this.noticeActions[i]; if (act) act.onClick(); }
      }, a.label))) : null);
    el.hidden = false;
  },

  reconnecting(s) {
    const el = $('session');
    el.classList.add('reconnecting');
    el.classList.remove('live');
    $('tbDot').className = 'dot checking';
    $('tbRtt').textContent = '';
    $('hud').hidden = true;
    keepAwake.on();
    const paused = s.pausedOnPc;
    const long = s.retry > 3;
    const away = paused ? null : s.pcAway;
    this.notice({
      spinner: true,
      icon: away ? 'i-power' : undefined,
      title: paused ? `Sharing is paused on ${displayName(s.c)}`
        : away === 'sleep' ? `${displayName(s.c)} went to sleep`
          : away === 'shutdown' ? `${displayName(s.c)} is shutting down or restarting`
            : `Reconnecting to ${displayName(s.c)}…`,
      text: paused
        ? say`Waiting for it to resume. On the PC: ghost icon ${remote.trayPlace} › Resume sharing.`
        : away === 'sleep' ? say`A sleeping PC can’t be reached. Ghost keeps trying and reconnects by itself when the PC wakes: press a key on it, or use Wake in the menu of another computer on the same network. To stop it sleeping, turn on “Keep this PC awake” in Ghost on the PC.`
          : away === 'shutdown' ? say`If it’s restarting, Ghost comes back once someone has signed in to ${remote.system}. This reconnects by itself.`
            : long ? say`Still trying. Check that the PC is on and, if you’re away from home, that Tailscale is on.` : 'The connection dropped for a moment.',
      actions: [
        { label: 'Disconnect', onClick: () => s.end('user') },
        long || paused ? { label: 'Try now', primary: true, onClick: () => { clearTimeout(s.retryTimer); s.connect(); } } : null
      ].filter(Boolean)
    });
  },

  // ---------- full screen ----------
  toggleFullscreen() {
    if (document.fullscreenElement || document.webkitFullscreenElement) this.exitFullscreen();
    else this.enterFullscreen();
  },

  async enterFullscreen() {
    const root = document.documentElement;
    try {
      if (root.requestFullscreen) await root.requestFullscreen({ navigationUI: 'hide' });
      else if (root.webkitRequestFullscreen) root.webkitRequestFullscreen();
      // Keep Esc, Alt+Tab and friends for the PC while full screen (Chrome and Edge, secure links only).
      if (navigator.keyboard && navigator.keyboard.lock) {
        try { await navigator.keyboard.lock(); } catch { /* not allowed here */ }
      }
      toast(navigator.keyboard && navigator.keyboard.lock && window.isSecureContext
        ? 'Full screen. Hold Esc to leave.' : 'Full screen. Press Esc to leave.', { type: 'info', icon: 'i-expand', id: 'fs', duration: 2200 });
    } catch { toast('Full screen isn’t available here', { type: 'warn', id: 'fs' }); }
  },

  exitFullscreen() {
    try { if (navigator.keyboard && navigator.keyboard.unlock) navigator.keyboard.unlock(); } catch { /* ignore */ }
    try {
      if (document.fullscreenElement && document.exitFullscreen) document.exitFullscreen().catch(() => {});
      else if (document.webkitFullscreenElement && document.webkitExitFullscreen) document.webkitExitFullscreen();
    } catch { /* ignore */ }
  },

  paintFullscreen() {
    const on = !!(document.fullscreenElement || document.webkitFullscreenElement);
    const use = $('fsIcon');
    if (use) use.setAttribute('href', on ? '#i-shrink' : '#i-expand');
    const btn = document.querySelector('#toolbar [data-act="fullscreen"]');
    if (btn) btn.title = on ? 'Leave full screen' : 'Full screen';
    requestAnimationFrame(() => this.relayout());
  },

  // ---------- preview picture for the Computers screen ----------
  saveThumbnail() {
    const s = this.s;
    const v = $('screen');
    if (!s || !s.live || !v.videoWidth || this.locked) return;
    try {
      const w = 480;
      const hgt = Math.round((v.videoHeight / v.videoWidth) * w);
      const c = document.createElement('canvas');
      c.width = w;
      c.height = hgt;
      const ctx = c.getContext('2d');
      ctx.drawImage(v, 0, 0, w, hgt);
      // Skip all-black frames (screen off, still starting).
      const px = ctx.getImageData(0, 0, w, hgt).data;
      let lit = 0;
      for (let i = 0; i < px.length; i += 4 * 97) if (px[i] + px[i + 1] + px[i + 2] > 30) lit++;
      if (lit < 8) return;
      store.setRaw(thumbKey(s.c.id), c.toDataURL('image/jpeg', 0.72));
      // The screen's shape, so the Computers list can show the picture uncropped.
      const shape = Math.round((w / hgt) * 100) / 100;
      if (s.c.shape !== shape) { s.c.shape = shape; saveComputers(); }
    } catch { /* storage full or picture unavailable */ }
  },

  // The picture on screen now, in full size, as a file on this device.
  async saveScreenshot() {
    const s = this.s;
    const v = $('screen');
    if (!s || !s.live || !v.videoWidth) return;
    const c = h('canvas', { width: v.videoWidth, height: v.videoHeight });
    c.getContext('2d').drawImage(v, 0, 0);
    const blob = await new Promise((resolve) => c.toBlob(resolve, 'image/png'));
    if (!blob) { toast('The picture couldn’t be saved.', { type: 'error', id: 'shot' }); return; }
    const two = (n) => String(n).padStart(2, '0');
    const d = new Date();
    const when = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}.${two(d.getMinutes())}.${two(d.getSeconds())}`;
    const name = `${displayName(s.c).replace(/[\\/:*?"<>|]/g, '-')} ${when}.png`;
    // Phones: the share sheet can put it straight in Photos. Browsers offer it on secure links only.
    const file = new File([blob], name, { type: 'image/png' });
    if (IS_TOUCH_DEVICE && navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file] }); return; } catch (err) { if (err.name === 'AbortError') return; }
    }
    saveBlob(blob, name);
    toast(IS_TOUCH_DEVICE ? 'Picture ready: your browser asks where to save it' : 'Saved in this device’s Downloads', { type: 'ok', icon: 'i-camera', id: 'shot' });
  },

  init() {
    for (const b of document.querySelectorAll('#toolbar [data-act]')) {
      b.addEventListener('click', (e) => { e.stopPropagation(); this.onToolbar(b.dataset.act, b); });
    }
    $('tbHandle').addEventListener('click', (e) => { e.stopPropagation(); this.onToolbar('status', $('tbHandle')); });
    $('tbTab').addEventListener('click', (e) => { e.stopPropagation(); this.toolbar.expand(IS_TOUCH_DEVICE ? 5000 : 0); });
    $('tbTab').addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') this.toolbar.expand(0); });
    $('toolbar').addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') this.toolbar.arm(0); });
    $('toolbar').addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') this.toolbar.arm(1200); });
    $('toolbar').addEventListener('focusin', () => this.toolbar.expand(0));
    $('filePick').addEventListener('change', () => {
      const files = $('filePick').files;
      if (this.s && files && files.length) this.s.files.add(files);
      $('filePick').value = '';
    });
    $('picturePick').addEventListener('change', () => {
      const file = $('picturePick').files[0];
      if (this.s && file) this.s.files.addPicture(file);
      $('picturePick').value = '';
    });
    $('screen').addEventListener('resize', () => this.relayout());
    $('screen').addEventListener('loadedmetadata', () => this.relayout());
    window.addEventListener('resize', () => { if (this.s) this.relayout(); });
    if (window.visualViewport) {
      const onVV = () => { if (this.s) { this.relayout(); window.ghostInput.onViewport(); } };
      window.visualViewport.addEventListener('resize', onVV);
      window.visualViewport.addEventListener('scroll', onVV);
    }
    document.addEventListener('fullscreenchange', () => this.paintFullscreen());
    document.addEventListener('webkitfullscreenchange', () => this.paintFullscreen());
    window.addEventListener('beforeunload', (e) => {
      if (this.s && this.s.live && !IS_TOUCH_DEVICE) { e.preventDefault(); e.returnValue = ''; }
    });
    window.addEventListener('pagehide', () => { if (this.s) this.s.send({ type: 'release-all' }); });
  }
};

function statCell(k, v) {
  return h('div', { class: 'stat' }, h('span', { class: 'stat-k' }, k), h('span', { class: 'stat-v' }, v));
}

// The last minute or two of delay, as a small line. Higher is slower.
function sparkline(values) {
  const W = 120;
  const H = 26;
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('class', 'spark');
  svg.setAttribute('aria-hidden', 'true');
  if (values.length < 2) return svg;
  const top = Math.max(40, ...values);
  const points = values.map((v, i) => `${((i / (values.length - 1)) * W).toFixed(1)},${(H - 2 - (v / top) * (H - 4)).toFixed(1)}`);
  for (const [tag, pts] of [['polygon', [`0,${H}`, ...points, `${W},${H}`]], ['polyline', points]]) {
    const el = document.createElementNS(NS, tag);
    el.setAttribute('points', pts.join(' '));
    svg.append(el);
  }
  return svg;
}

function formatRate(kbps) {
  if (kbps == null) return '–';
  return kbps >= 1000 ? `${(kbps / 1000).toFixed(kbps >= 10000 ? 0 : 1)} Mbit/s` : `${kbps} kbit/s`;
}

function formatUptime(sec) {
  if (sec < 3600) return `${Math.max(1, Math.round(sec / 60))} min`;
  if (sec < 172800) return `${Math.round(sec / 3600)} h`;
  return `${Math.round(sec / 86400)} days`;
}

function truncate(s, n) {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
}
