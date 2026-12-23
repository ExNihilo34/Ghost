// Ghost viewer: connecting to a PC, and keeping that connection alive.
'use strict';

const SILENT_WAV = 'data:audio/wav;base64,UklGRpwAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YXgAAACAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIA=';
const STEPS = ['reach', 'auth', 'stream'];
const RETRY_DELAYS = [400, 1200, 2500, 4000, 6000, 9000, 13000, 18000, 25000, 30000];
const PAUSED_RETRY_DELAYS = [1500, 3000, 4000];
const GIVE_UP_MS = 2 * 60 * 1000;       // stop retrying a lost connection after 2 minutes...
const PAUSED_GIVE_UP_MS = 15 * 60 * 1000; // ...or 15 minutes while the PC has sharing paused

let session = null;

// Phones only play sound after a tap: unlock the sound player during one.
function unlockMedia() {
  const a = $('audio');
  if (a.dataset.unlocked) return;
  try {
    a.muted = false;
    a.src = SILENT_WAV;
    const p = a.play();
    if (p && p.then) {
      p.then(() => { a.pause(); a.dataset.unlocked = '1'; }).catch(() => {});
    }
  } catch { /* ignore */ }
  keepAwake.prime();
}

// ---------- The "Connecting" screen ----------
const connectScreen = {
  show(c) {
    const el = $('connecting');
    el.hidden = false;
    el.classList.remove('failed', 'leaving');
    const name = displayName(c);
    const addr = prettyAddress(c.addr);
    $('connVerb').textContent = 'Connecting to';
    $('connName').textContent = name;
    $('connAddr').textContent = addr;
    $('connAddr').hidden = name === addr;
    $('connError').hidden = true;
    $('connRetry').hidden = true;
    $('connEdit').hidden = true;
    $('connCancel').textContent = 'Cancel';
    this.step('reach');
  },
  step(name) {
    const at = STEPS.indexOf(name);
    for (const li of $('connSteps').children) {
      const i = STEPS.indexOf(li.dataset.step);
      li.className = i < at ? 'done' : i === at ? 'active' : '';
    }
  },
  fail(stepName, title, tips, opts = {}) {
    const el = $('connecting');
    el.classList.add('failed');
    $('connVerb').textContent = 'Couldn’t connect to';
    const at = STEPS.indexOf(stepName);
    for (const li of $('connSteps').children) {
      const i = STEPS.indexOf(li.dataset.step);
      li.className = i < at ? 'done' : i === at ? 'fail' : '';
    }
    const box = $('connError');
    fill(box, h('b', null, title), tips && tips.length ? h('ul', null, tips.map((t) => h('li', null, t))) : null);
    box.hidden = false;
    $('connRetry').hidden = opts.retry === false;
    $('connEdit').hidden = !opts.edit;
    $('connCancel').textContent = 'Close';
    if (!IS_TOUCH_DEVICE && !$('connRetry').hidden) $('connRetry').focus({ preventScroll: true });
  },
  hide(animated) {
    const el = $('connecting');
    if (el.hidden) return;
    if (!animated || REDUCED_MOTION) { el.hidden = true; return; }
    el.classList.add('leaving');
    setTimeout(() => { el.hidden = true; el.classList.remove('leaving'); }, 260);
  },
  init() {
    const cancel = () => {
      if (session && !session.ended) session.end('cancelled');
      else { this.hide(false); view.close(); showHome(); }
    };
    $('connCancel').addEventListener('click', cancel);
    $('connRetry').addEventListener('click', () => {
      if (!session || session.ended) return;
      unlockMedia();
      session.retry = 0;
      this.show(session.c);
      session.connect();
    });
    $('connEdit').addEventListener('click', () => {
      const c = session && session.c;
      cancel();
      if (c) openComputerDialog(c);
    });
    // Esc on the Connecting screen means Cancel (unless a dialog is on top).
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || $('connecting').hidden || overlayOpen()) return;
      e.preventDefault();
      e.stopPropagation();
      cancel();
    }, true);
  }
};

// ---------- Asking for the PIN ----------
function askPin(c, message) {
  return new Promise((resolve) => {
    const pin = passwordInput({
      placeholder: 'PIN',
      inputmode: c.pinKind === 'text' ? 'text' : 'numeric',
      autocomplete: 'off',
      enterkeyhint: 'go'
    });
    const err = h('div', { class: 'error-text' }, message || '');
    err.hidden = !message;
    let remember = true;
    let result = null;
    const go = h('button', { class: 'btn btn-primary', type: 'button' }, 'Connect');
    const submit = () => {
      const v = pin.input.value.trim();
      if (!v) { pin.input.classList.add('invalid'); pin.input.focus(); return; }
      unlockMedia();
      result = { pin: v, remember };
      d.close();
    };
    go.addEventListener('click', submit);
    pin.input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } });
    pin.input.addEventListener('input', () => { pin.input.classList.remove('invalid'); });
    const d = openDialog({
      title: `PIN for ${displayName(c)}`,
      subtitle: say`The PIN you chose in Ghost on the PC.`,
      body: [
        h('div', { class: 'field' }, pin.wrap, err),
        h('div', { class: 'rows' }, settingRow('Remember on this device', null, switchControl(true, (v) => { remember = v; }, 'Remember PIN')))
      ],
      foot: [h('button', { class: 'btn btn-quiet', type: 'button', onclick: () => d.close() }, 'Cancel'), go],
      focus: pin.input,
      onClose: () => resolve(result)
    });
    // Phones: show the keyboard straight away (allowed because this follows a tap).
    try { pin.input.focus({ preventScroll: true }); } catch { /* ignore */ }
  });
}

// ---------- Starting a connection ----------
async function startConnect(c) {
  if (!c) return;
  unlockMedia();
  if (session && session.c.id === c.id && !session.ended) return;
  const st = statuses.get(c.id);
  if (st && st.state === 'busy') {
    const ok = await confirmDialog({
      title: `${displayName(c)} is in use`,
      message: 'Another device is connected to it right now. If you continue, that device is disconnected and you take over.',
      confirm: 'Take over'
    });
    if (!ok) return;
  }
  if (session) session.end('switch');
  session = new Session(c);
  session.start();
}

// From one computer straight to another. Stays with this one when the other can't be reached.
async function switchTo(c) {
  const from = session;
  toast(`Looking for ${displayName(c)}…`, { type: 'info', spinner: true, id: 'switch', duration: 8000 });
  const r = await probe(c.addr);
  const t = document.querySelector('.toast[data-toast="switch"]');
  if (t) t.remove();
  if (session !== from) return;
  statuses.set(c.id, { ...r, at: Date.now() });
  if (r.state === 'online' || r.state === 'busy') { startConnect(c); return; }
  toast(r.state === 'paused' ? `Sharing is paused on ${displayName(c)}` : `${displayName(c)} can’t be reached right now`, { type: 'warn', id: 'switch' });
}

class Session {
  constructor(c) {
    this.c = c;
    this.pin = c.pin || '';
    this.rememberPin = !!c.pin;
    this.ws = null;
    this.pc = null;
    this.channels = {};
    this.pendingIce = [];
    this.sessionId = null;
    this.stage = 'idle';
    this.live = false;
    this.everLive = false;
    this.ended = false;
    this.lostAt = 0;
    this.retry = 0;
    this.retryTimer = null;
    this.stepTimer = null;
    this.pingTimer = null;
    this.watchTimer = null;
    this.statsTimer = null;
    this.lastHostMsg = 0;
    this.hostInfo = null;
    this.displays = null;
    this.hostStats = null;
    this.localStats = {};
    this.prevInbound = null;
    this.pausedOnPc = false;
    this.files = new FileSender(this);
    this.moveSeq = 0;
    this.connId = 0;
    this.onVisible = () => this.checkHealth();
    document.addEventListener('visibilitychange', this.onVisible);
    window.addEventListener('online', this.onVisible);
  }

  start() {
    hideHome();
    remote.set(this.c.platform);
    connectScreen.show(this.c);
    view.open(this);
    this.connect();
  }

  // ----- one attempt -----
  connect() {
    if (this.ended) return;
    this.teardown();
    this.attemptAt = Date.now();
    const id = ++this.connId;
    const mine = () => id === this.connId && !this.ended;
    this.setStage('reach');

    if (blockedByPage(this.c.addr)) return this.fail('blocked');

    let ws;
    try { ws = new WebSocket(wsUrl(this.c.addr)); } catch { return this.fail('unreachable'); }
    this.ws = ws;
    this.armStep(8000, () => this.fail('unreachable'));

    ws.onopen = () => {
      if (!mine()) return;
      this.setStage('auth');
      this.join();
    };
    ws.onmessage = (e) => { if (mine()) this.onSignal(e.data); };
    ws.onerror = () => {};
    ws.onclose = () => {
      if (!mine()) return;
      this.ws = null;
      if (this.stage === 'reach') return this.fail('unreachable');
      if (this.stage === 'auth') return this.fail('unreachable');
      // The PC's Ghost server went away (app restarting, PC asleep, network change).
      this.lose('signal-closed');
    };
  }

  join() {
    this.armStep(12000, () => this.fail('no-answer'));
    this.signal({
      type: 'viewer-join',
      pin: this.pin,
      device: deviceInfo(),
      prefs: { quality: settings.quality, sound: settings.sound, codec: settings.codec }
    });
  }

  signal(obj) {
    if (this.ws && this.ws.readyState === 1) {
      try { this.ws.send(JSON.stringify(obj)); } catch { /* closing */ }
    }
  }

  async onSignal(raw) {
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    if (!m || typeof m.type !== 'string') return;
    switch (m.type) {
      case 'auth-error': return this.onAuthError(m);
      case 'auth-ok':
        this.sessionId = m.sessionId;
        this.pausedOnPc = false;
        this.pcVersion = String(m.version || '');
        this.pcUpdate = typeof m.update === 'string' && m.update ? m.update : null;
        this.pcAway = null;
        if (Array.isArray(m.macs) && m.macs.length && JSON.stringify(m.macs) !== JSON.stringify(this.c.macs || [])) {
          this.c.macs = m.macs.filter((x) => /^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/.test(x)).slice(0, 4);
          saveComputers();
        }
        if (m.platform && m.platform !== this.c.platform) { this.c.platform = m.platform; saveComputers(); }
        remote.set(m.platform);
        if (m.name && !this.c.name) { this.c.name = m.name; saveComputers(); }
        if (this.rememberPin && this.pin && this.c.pin !== this.pin) { this.c.pin = this.pin; saveComputers(); }
        this.c.pinKind = /\D/.test(this.pin) ? 'text' : 'digits';
        this.setStage('stream');
        this.armStep(20000, () => this.fail('no-stream'));
        this.createPeer();
        return;
      case 'wake-sent':
        toast('Wake-up signal sent. Give it half a minute to start.', { type: 'ok', id: 'wake', duration: 5000 });
        return;
      case 'offer':
        if (m.sessionId && m.sessionId !== this.sessionId) return;
        try { await this.onOffer(m.offer); } catch (err) { this.fail('no-stream', err && err.message); }
        return;
      case 'ice':
        if (m.sessionId && m.sessionId !== this.sessionId) return;
        if (m.candidate) this.addIce(m.candidate);
        return;
      case 'kicked':
        return this.kicked(m.reason, m.message);
      case 'host-left':
        // Sharing was paused or Ghost restarted on the PC: try again shortly.
        return this.lose('host-left');
      default:
    }
  }

  async onAuthError(m) {
    clearTimeout(this.stepTimer);
    if (m.code === 'pin-required' || m.code === 'bad-pin') {
      const message = m.code === 'bad-pin' ? m.message : '';
      if (this.everLive) view.notice(null);
      connectScreen.step('auth');
      const answer = await askPin(this.c, message);
      if (this.ended) return;
      if (!answer) return this.end('cancelled');
      this.pin = answer.pin;
      this.rememberPin = answer.remember;
      if (!answer.remember && this.c.pin) { this.c.pin = ''; saveComputers(); }
      if (this.ws && this.ws.readyState === 1) this.join();
      else this.connect();
      return;
    }
    if (m.code === 'not-sharing') {
      this.pausedOnPc = true;
      if (this.everLive) return this.lose('paused');
      return this.fail('paused');
    }
    if (m.code === 'locked') return this.fail('locked', m.message);
    return this.fail('refused', m.message);
  }

  // ----- WebRTC -----
  createPeer() {
    const pc = new RTCPeerConnection({ iceServers: [], bundlePolicy: 'max-bundle' });
    this.pc = pc;
    const id = this.connId;
    pc.onicecandidate = (e) => {
      if (id !== this.connId || !e.candidate || !e.candidate.candidate) return;
      this.signal({ type: 'ice', candidate: typeof e.candidate.toJSON === 'function' ? e.candidate.toJSON() : e.candidate });
    };
    pc.ontrack = (e) => { if (id === this.connId) this.onTrack(e); };
    pc.ondatachannel = (e) => { if (id === this.connId) this.onChannel(e.channel); };
    const onState = () => { if (id === this.connId) this.onPeerState(); };
    pc.onconnectionstatechange = onState;
    pc.oniceconnectionstatechange = onState;
  }

  async onOffer(offer) {
    if (!this.pc || !offer || typeof offer.sdp !== 'string') return;
    await this.pc.setRemoteDescription({ type: 'offer', sdp: offer.sdp });
    const answer = await this.pc.createAnswer();
    await this.pc.setLocalDescription(answer);
    this.signal({ type: 'answer', answer: { type: 'answer', sdp: this.pc.localDescription.sdp } });
    for (const c of this.pendingIce.splice(0)) await this.addIce(c);
  }

  async addIce(candidate) {
    if (!this.pc) return;
    if (!this.pc.remoteDescription) { this.pendingIce.push(candidate); return; }
    try { await this.pc.addIceCandidate(candidate); } catch { /* old or unusable candidate */ }
  }

  onTrack(e) {
    const track = e.track;
    if (track.kind === 'video') {
      // Show frames the moment they arrive: lowest delay beats perfectly smooth here.
      try { e.receiver.playoutDelayHint = 0; } catch { /* not supported */ }
      try { if ('jitterBufferTarget' in e.receiver) e.receiver.jitterBufferTarget = 0; } catch { /* not supported */ }
      const v = $('screen');
      v.srcObject = new MediaStream([track]);
      const p = v.play();
      if (p && p.catch) p.catch(() => {});
      const id = this.connId;
      const ready = () => { if (id === this.connId) this.firstFrame(); };
      if (typeof v.requestVideoFrameCallback === 'function') v.requestVideoFrameCallback(ready);
      else v.addEventListener('loadeddata', ready, { once: true });
    } else if (track.kind === 'audio') {
      const a = $('audio');
      a.srcObject = new MediaStream([track]);
      a.muted = !settings.sound;
      const p = a.play();
      if (p && p.catch) p.catch(() => { if (settings.sound) view.soundBlocked(); });
    }
  }

  onChannel(ch) {
    this.channels[ch.label] = ch;
    if (ch.label === 'files') ch.binaryType = 'arraybuffer';
    ch.onmessage = (e) => {
      if (ch.label === 'files') return this.files.onMessage(e.data);
      this.onControl(e.data);
    };
    ch.onopen = () => {
      if (ch.label === 'control') this.startPings();
    };
    if (ch.readyState === 'open' && ch.label === 'control') this.startPings();
  }

  onControl(raw) {
    if (typeof raw !== 'string') return;
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    if (!m || typeof m.type !== 'string') return;
    this.lastHostMsg = performance.now();
    switch (m.type) {
      case 'host-info':
        this.hostInfo = m;
        if (m.name && this.c.name !== m.name && !this.c.name) { this.c.name = m.name; saveComputers(); }
        view.onHostInfo(m);
        break;
      case 'displays':
        this.displays = m;
        view.onDisplays(m);
        break;
      case 'clipboard':
        if (typeof m.text === 'string') view.onRemoteClipboard(m.text);
        break;
      case 'host-state':
        // The PC says it is about to sleep or shut down: remember why the picture stops.
        this.pcAway = m.away === 'sleep' || m.away === 'shutdown' ? m.away : null;
        view.onHostState(m);
        break;
      case 'display-mode':
        view.onDisplayMode(m);
        break;
      case 'host-stats':
        this.hostStats = m;
        view.onStats();
        break;
      case 'quality':
        view.onQuality(m.preset);
        break;
      default:
    }
  }

  firstFrame() {
    clearTimeout(this.stepTimer);
    if (this.ended) return;
    const wasLost = !!this.lostAt;
    this.live = true;
    this.everLive = true;
    this.lostAt = 0;
    this.retry = 0;
    this.pausedOnPc = false;
    this.lastHostMsg = performance.now();
    this.c.lastUsed = Date.now();
    saveComputers();
    this.setStage('live');
    connectScreen.hide(true);
    view.onLive(wasLost);
    this.startWatch();
    this.mentionUpdates(wasLost);
  }

  onPeerState() {
    if (!this.pc) return;
    const st = this.pc.connectionState || this.pc.iceConnectionState;
    if (st === 'failed' || st === 'closed') {
      if (this.stage === 'stream' && !this.everLive) return this.fail('no-stream');
      return this.lose('peer-failed');
    }
    if (st === 'disconnected') {
      // Often a blip (Wi-Fi roaming): give it a few seconds before starting over.
      clearTimeout(this.discTimer);
      this.discTimer = setTimeout(() => {
        if (this.pc && (this.pc.connectionState || this.pc.iceConnectionState) === 'disconnected') this.lose('peer-disconnected');
      }, 4000);
    }
  }

  // ----- staying alive -----
  startPings() {
    clearInterval(this.pingTimer);
    // The PC lets go of held keys and buttons if it hears nothing for a few seconds.
    this.pingTimer = setInterval(() => this.send({ type: 'ping' }), 1000);
  }

  startWatch() {
    clearInterval(this.watchTimer);
    this.watchTimer = setInterval(() => {
      if (!this.live || document.hidden) return;
      // The PC sends stats every 2 seconds; a long silence means the stream stalled.
      if (performance.now() - this.lastHostMsg > 10000) this.lose('stalled');
    }, 2000);
    clearInterval(this.statsTimer);
    this.statsTimer = setInterval(() => this.collectStats(), 1000);
  }

  checkHealth() {
    if (this.ended || document.hidden) return;
    this.lastHostMsg = performance.now(); // timers sleep in the background: start the clock again
    if (!this.live) {
      if (this.lostAt) { clearTimeout(this.retryTimer); this.retry = 0; this.connect(); }
      return;
    }
    const st = this.pc && (this.pc.connectionState || this.pc.iceConnectionState);
    const wsOk = this.ws && this.ws.readyState === 1;
    if (!wsOk || st === 'failed' || st === 'closed' || st === 'disconnected') this.lose('woke-up');
  }

  async collectStats() {
    if (!this.pc || !this.live) return;
    let report;
    try { report = await this.pc.getStats(); } catch { return; }
    let inbound = null;
    let pair = null;
    let selectedId = null;
    const byId = new Map();
    report.forEach((s) => {
      byId.set(s.id, s);
      if (s.type === 'inbound-rtp' && (s.kind === 'video' || s.mediaType === 'video')) inbound = s;
      if (s.type === 'transport' && s.selectedCandidatePairId) selectedId = s.selectedCandidatePairId;
    });
    if (selectedId) pair = byId.get(selectedId);
    if (!pair) {
      report.forEach((s) => {
        if (s.type === 'candidate-pair' && s.state === 'succeeded' && (s.nominated || s.selected) &&
          (!pair || (s.bytesReceived || 0) > (pair.bytesReceived || 0))) pair = s;
      });
    }
    const out = this.localStats;
    if (pair) {
      if (typeof pair.currentRoundTripTime === 'number') out.rtt = Math.round(pair.currentRoundTripTime * 1000);
      const remote = byId.get(pair.remoteCandidateId);
      const local = byId.get(pair.localCandidateId);
      out.link = classifyLink(remote, local);
    }
    if (inbound) {
      const now = inbound.timestamp;
      const prev = this.prevInbound;
      if (prev && now > prev.t) {
        out.kbps = Math.round(((inbound.bytesReceived - prev.bytes) * 8) / (now - prev.t));
        const lost = (inbound.packetsLost || 0) - prev.lost;
        const got = (inbound.packetsReceived || 0) - prev.recv;
        out.loss = got + lost > 0 ? Math.max(0, lost) / (got + lost) : 0;
        if (inbound.framesDecoded != null && prev.decoded != null) {
          out.fps = Math.round(((inbound.framesDecoded - prev.decoded) * 1000) / (now - prev.t));
        }
      }
      if (inbound.framesPerSecond) out.fps = Math.round(inbound.framesPerSecond);
      out.width = inbound.frameWidth || out.width;
      out.height = inbound.frameHeight || out.height;
      out.decoder = inbound.decoderImplementation || out.decoder;
      const codec = byId.get(inbound.codecId);
      if (codec && codec.mimeType) out.codec = codec.mimeType.replace(/^video\//i, '').toUpperCase();
      this.prevInbound = {
        t: now, bytes: inbound.bytesReceived || 0, lost: inbound.packetsLost || 0,
        recv: inbound.packetsReceived || 0, decoded: inbound.framesDecoded
      };
    }
    view.onStats(true);
  }

  // ----- input to the PC -----
  send(obj) {
    const ch = this.channels.control;
    if (!ch || ch.readyState !== 'open') return false;
    try { ch.send(JSON.stringify(obj)); return true; } catch { return false; }
  }

  sendPointer(obj) {
    obj.seq = ++this.moveSeq;
    const fast = this.channels.pointer;
    if (obj.type === 'mousemove' && fast && fast.readyState === 'open') {
      if (fast.bufferedAmount > 64 * 1024) return false; // the network is behind: skip a move
      try { fast.send(JSON.stringify(obj)); return true; } catch { return false; }
    }
    return this.send(obj);
  }

  // ----- trouble -----
  setStage(stage) {
    this.stage = stage;
    if (!this.everLive && STEPS.includes(stage)) connectScreen.step(stage);
  }

  armStep(ms, fn) {
    clearTimeout(this.stepTimer);
    const id = this.connId;
    this.stepTimer = setTimeout(() => { if (id === this.connId && !this.ended) fn(); }, ms);
  }

  // A failed attempt. Before the first picture: explain on the Connecting screen.
  // After: keep retrying quietly.
  async fail(kind, detail) {
    if (this.ended) return;
    clearTimeout(this.stepTimer);
    const stage = this.stage;
    if (this.everLive) {
      if (kind === 'locked' || kind === 'refused' || kind === 'blocked' || kind === 'outdated') {
        this.teardown();
        return view.notice({
          kind: 'warn', icon: 'i-alert', title: 'Can’t reconnect', text: detail || failText(kind, this.c).title,
          actions: [{ label: 'Close', primary: true, onClick: () => this.end('user') }]
        });
      }
      return this.lose(kind);
    }
    this.teardown();
    const id = this.connId;
    let k = kind;
    if (k === 'unreachable') {
      const p = await probe(this.c.addr, 3500);
      if (this.ended || id !== this.connId) return;
      if (p.state === 'outdated') k = 'outdated';
      else if (p.state === 'blocked') k = 'blocked';
      else if (p.state !== 'offline') k = 'no-signal';
    }
    // A refused connection fails in a few milliseconds: show the attempt for a moment so "Try again" visibly tries.
    const shown = Date.now() - (this.attemptAt || 0);
    if (shown < 900) await sleep(900 - shown);
    if (this.ended || id !== this.connId) return;
    const f = failText(k, this.c, detail);
    connectScreen.fail(STEPS.includes(stage) ? stage : 'reach', f.title, f.tips, { edit: f.edit, retry: f.retry });
  }

  // The connection dropped after it was working: reconnect with growing pauses.
  lose(reason) {
    if (this.ended) return;
    if (!this.everLive) return this.fail(reason === 'paused' ? 'paused' : 'no-stream');
    const first = !this.lostAt;
    if (first) this.lostAt = Date.now();
    this.live = false;
    this.teardown();
    if (window.ghostInput) window.ghostInput.reset();
    const limit = this.pausedOnPc ? PAUSED_GIVE_UP_MS : GIVE_UP_MS;
    if (Date.now() - this.lostAt > limit) {
      return view.notice({
        kind: 'warn', icon: 'i-alert',
        title: `Lost the connection to ${displayName(this.c)}`,
        text: say`Check that the PC is on and, if you’re away from home, that Tailscale is on.`,
        actions: [
          { label: 'Close', onClick: () => this.end('user') },
          { label: 'Reconnect', primary: true, onClick: () => { this.lostAt = Date.now(); this.retry = 0; this.connect(); view.reconnecting(this); } }
        ]
      });
    }
    // While sharing is paused, check often (it's a tiny request) so the picture is back soon after Resume.
    const delays = this.pausedOnPc ? PAUSED_RETRY_DELAYS : RETRY_DELAYS;
    const delay = delays[Math.min(this.retry, delays.length - 1)];
    this.retry += 1;
    this.nextRetryAt = Date.now() + delay;
    view.reconnecting(this);
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => this.connect(), delay);
  }

  // A newer Ghost is waiting on the PC, or this viewer is older than the PC's.
  mentionUpdates(wasLost) {
    // Remember which Ghost this device last saw on the PC, so it can say when the PC has updated.
    const seen = this.c.seen || '';
    const updatedSince = !!seen && isNewerVersion(this.pcVersion, seen);
    if (/^\d+\.\d+\.\d+$/.test(this.pcVersion) && this.pcVersion !== seen) { this.c.seen = this.pcVersion; saveComputers(); }
    const whatsNew = { label: 'What’s new', onClick: () => openLink(releasePage(this.pcVersion)) };
    if (wasLost && this.updatingPc) {
      this.updatingPc = false;
      if (this.pcVersion !== this.versionBeforeUpdate) toast(`${displayName(this.c)} now runs Ghost ${this.pcVersion}`, { type: 'ok', id: 'update', duration: 9000, action: whatsNew });
      else toast(say`The update didn’t install. Ghost on the PC says why, and tries again later.`, { type: 'warn', id: 'update' });
      return;
    }
    if (wasLost) return;
    if (updatedSince) {
      // Ghost updated itself on the PC while this device was away.
      toast(`${displayName(this.c)} updated itself to Ghost ${this.pcVersion}`, { type: 'ok', icon: 'i-info', id: 'updated', duration: 9000, action: whatsNew });
    }
    if (this.pcUpdate) {
      toast(say`Ghost ${this.pcUpdate} is ready for this PC`, {
        type: 'info', icon: 'i-info', id: 'update', duration: 9000,
        action: { label: 'Update now', onClick: () => this.updatePc() }
      });
    } else if (isNewerVersion(this.pcVersion, VERSION) && !/^https?:$/.test(location.protocol)) {
      // The one-file viewer and the phone app don't update with the PC.
      toast(say`The PC runs Ghost ${this.pcVersion}, this viewer is ${VERSION}. Open the PC’s address in your browser for the newest viewer.`, { type: 'info', id: 'viewer-old', duration: 8000 });
    }
  }

  updatePc() {
    if (!this.pcUpdate) return;
    this.updatingPc = true;
    this.versionBeforeUpdate = this.pcVersion;
    this.signal({ type: 'update-now' });
    toast(`Updating Ghost on ${displayName(this.c)}… it reconnects by itself in about a minute.`, { type: 'info', spinner: true, id: 'update', duration: 60000 });
  }

  kicked(reason, message) {
    if (reason === 'updating') {
      // Ghost is installing its update on the PC: wait for it, then carry on by itself.
      if (!this.updatingPc) this.versionBeforeUpdate = this.pcVersion;
      this.updatingPc = true;
      this.pausedOnPc = true;
      if (this.everLive) {
        toast(message || say`Ghost is updating on the PC. It reconnects by itself.`, { type: 'info', spinner: true, id: 'update', duration: 60000 });
        return this.lose('paused');
      }
      return this.fail('paused');
    }
    if (reason === 'paused') {
      // Sharing was paused on the PC: wait for it to come back, then carry on by itself.
      this.pausedOnPc = true;
      if (this.everLive) return this.lose('paused');
      return this.fail('paused');
    }
    this.wasKicked = true;
    this.teardown();
    if (!this.everLive) {
      return connectScreen.fail(this.stage, reason === 'replaced' ? 'Another device took over' : reason === 'no-picture' ? say`The PC couldn’t show its screen` : say`The PC ended the session`, [message || ''].filter(Boolean), {});
    }
    this.live = false;
    view.notice({
      kind: 'warn',
      icon: 'i-info',
      title: reason === 'replaced' ? 'Another device took over' : say`Session ended on the PC`,
      text: message || '',
      actions: [
        { label: 'Close', onClick: () => this.end('user') },
        {
          label: reason === 'replaced' ? 'Take back control' : 'Reconnect',
          primary: true,
          onClick: () => { this.wasKicked = false; this.retry = 0; this.lostAt = Date.now(); this.connect(); view.reconnecting(this); }
        }
      ]
    });
  }

  teardown() {
    clearTimeout(this.stepTimer);
    clearTimeout(this.discTimer);
    clearInterval(this.pingTimer);
    clearInterval(this.watchTimer);
    clearInterval(this.statsTimer);
    this.files.abortAll();
    for (const ch of Object.values(this.channels)) {
      ch.onmessage = null;
      ch.onopen = null;
      try { ch.close(); } catch { /* ignore */ }
    }
    this.channels = {};
    if (this.pc) {
      const pc = this.pc;
      this.pc = null;
      pc.onicecandidate = null;
      pc.ontrack = null;
      pc.ondatachannel = null;
      pc.onconnectionstatechange = null;
      pc.oniceconnectionstatechange = null;
      try { pc.close(); } catch { /* ignore */ }
    }
    if (this.ws) {
      const ws = this.ws;
      this.ws = null;
      ws.onopen = null;
      ws.onmessage = null;
      ws.onclose = null;
      try { ws.close(); } catch { /* ignore */ }
    }
    this.pendingIce = [];
    this.prevInbound = null;
    this.sessionId = null;
  }

  end(reason) {
    if (this.ended) return;
    if (this.live) {
      this.send({ type: 'release-all' });
      view.saveThumbnail();
    }
    this.ended = true;
    this.live = false;
    this.connId += 1;
    clearTimeout(this.retryTimer);
    document.removeEventListener('visibilitychange', this.onVisible);
    window.removeEventListener('online', this.onVisible);
    // Give the "let go of everything" message a moment to leave.
    const pc = this.pc;
    const ws = this.ws;
    this.pc = null;
    this.ws = null;
    setTimeout(() => {
      this.pc = pc;
      this.ws = ws;
      this.teardown();
    }, 120);
    if (session === this) session = null;
    // The PC needs a moment to notice this device left: until then it still says "in use".
    const st = statuses.get(this.c.id);
    if (!this.wasKicked && (this.everLive || (st && st.state === 'busy'))) {
      statuses.set(this.c.id, { state: 'online', info: st ? st.info : null, at: Date.now() });
    }
    view.close();
    connectScreen.hide(false);
    if (reason !== 'switch') showHome({ probeDelay: 1500 });
  }
}

function classifyLink(remote, local) {
  if (!remote) return null;
  const type = remote.candidateType || '';
  const ip = remote.address || remote.ip || '';
  if (type === 'relay' || (local && local.candidateType === 'relay')) return 'Relayed';
  if (ip && local && (local.address || local.ip) === ip) return 'This computer';
  if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(ip) || /^fd7a:115c:a1e0:/i.test(ip)) return 'Tailscale';
  if (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|fe80:|fc|fd)/i.test(ip)) return 'Home network';
  if (/^127\.|^::1$/.test(ip)) return 'This computer';
  return ip ? 'Direct' : null;
}

function failText(kind, c, detail) {
  const name = displayName(c);
  switch (kind) {
    case 'unreachable':
      return {
        title: `Can’t reach ${name}`,
        tips: [
          say`Check that the PC is on and awake (not asleep), and that Ghost is running: look for the ghost icon ${remote.trayPlace}.`,
          say`Just restarted the PC? Ghost starts once someone has signed in to ${remote.system}.`,
          say`Away from home? Turn on Tailscale on this device and on the PC.`,
          `Check the address: ${prettyAddress(c.addr)}`
        ],
        edit: true
      };
    case 'no-signal':
      return {
        title: `${name} answered, but wouldn’t start a session`,
        tips: [say`Something between the two devices is blocking the live connection. Try again, or restart Ghost on the PC.`],
        edit: true
      };
    case 'outdated':
      return {
        title: `${name} needs Ghost`,
        tips: [
          say`Something answered at this address, but it isn’t Ghost. If the PC still runs NeonJump, that’s it.`,
          say`Install Ghost ${VERSION} on the PC. It replaces NeonJump and keeps your PIN and settings.`
        ],
        edit: true
      };
    case 'blocked':
      return {
        title: 'This page can’t open plain addresses',
        tips: [
          'You opened Ghost through a secure (https) link, and browsers block plain http addresses from secure pages.',
          say`Edit this computer to use the PC’s secure link instead.`
        ],
        edit: true
      };
    case 'paused':
      return {
        title: `Sharing is paused on ${name}`,
        tips: [say`On the PC, click the ghost icon ${remote.trayPlace} and choose Resume sharing.`]
      };
    case 'locked':
      return { title: 'Too many wrong PINs', tips: [detail || 'Wait a few minutes, then try again.'], retry: true };
    case 'refused':
      return { title: `${name} said no`, tips: [detail || 'Try again in a moment.'] };
    case 'no-answer':
      return {
        title: `${name} isn’t answering`,
        tips: [
          say`Ghost on the PC may be busy starting up. Try again in a few seconds.`,
          say`If the PC has just been turned on, sign in to ${remote.system} first: Ghost starts after you sign in.`
        ]
      };
    case 'no-stream':
    default:
      return {
        title: 'Your PIN worked, but the picture couldn’t get through',
        tips: [
          'Away from home? Make sure Tailscale is on, on both devices.',
          remote.firewall,
          detail ? `Details: ${detail}` : null
        ].filter(Boolean)
      };
  }
}

// Hands a finished file to the browser, which saves it (or asks where to).
function saveBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: name, style: 'display:none' });
  document.body.append(a);
  a.click();
  setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 60000);
}

// Any picture this browser can show, as a PNG.
async function toPng(blob) {
  const img = await createImageBitmap(blob);
  const canvas = h('canvas', { width: img.width, height: img.height });
  canvas.getContext('2d').drawImage(img, 0, 0);
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('unreadable'))), 'image/png'));
}

// ---------- Sending files to the PC, and getting files from it ----------
const FILE_CHUNK = 60 * 1024;
const MAX_AHEAD = 24 * 1024 * 1024;     // how much may be on its way before the PC confirms it

class FileSender {
  constructor(s) {
    this.s = s;
    this.queue = [];
    this.busy = false;
    this.waiters = new Map();
    this.current = null;
  }

  add(fileList) {
    const files = [...fileList].filter((f) => f && f.size >= 0);
    if (!files.length) return;
    if (!this.s.live) { toast('Connect first, then send files.', { type: 'warn' }); return; }
    this.queue.push(...files);
    this.pump();
  }

  async pump() {
    if (this.busy) return;
    this.busy = true;
    while (this.queue.length && this.s.live) {
      const f = this.queue.shift();
      try { await this.sendOne(f); } catch (err) { toast(`Couldn’t send ${f.name}: ${err.message}`, { type: 'error' }); }
    }
    this.queue = [];
    this.busy = false;
  }

  wait(id, type, ms) {
    return new Promise((resolve, reject) => {
      const key = `${id}:${type}`;
      const timer = setTimeout(() => { this.waiters.delete(key); reject(new Error(say`the PC didn’t answer`)); }, ms);
      this.waiters.set(key, (m) => { clearTimeout(timer); this.waiters.delete(key); resolve(m); });
    });
  }

  onMessage(data) {
    if (typeof data !== 'string') return this.onPullChunk(data);
    let m;
    try { m = JSON.parse(data); } catch { return; }
    if (typeof m.type === 'string' && m.type.startsWith('pull-')) return this.onPull(m);
    const job = this.current;
    if (job && job.id === m.id) {
      if (m.type === 'file-got') job.stored = Number(m.bytes) || 0;
      // The PC stopped saving (a full disk, for example).
      if (m.type === 'file-failed') { job.error = m.error || say`The PC couldn’t save this file.`; this.answer(m.id, { ok: false, error: job.error }); }
      if (job.wake) job.wake();
    }
    const w = this.waiters.get(`${m.id}:${m.type}`);
    if (w) w(m);
  }

  // ---------- Getting files from the PC ----------
  // The files are picked in a window on the PC (you see and use it through the picture).
  requestFromPc() {
    if (!this.s.live) { toast('Connect first.', { type: 'warn' }); return; }
    if (this.pull || this.pullAsked) { toast(say`Pick the files in the window on the PC.`, { type: 'info', id: 'pull-ask' }); return; }
    this.pullAsked = true;
    this.s.send({ type: 'file-pull' });
    toast(say`A file window opened on the PC. Pick the files there and press Send.`, { type: 'info', icon: 'i-download', id: 'pull-ask', duration: 9000 });
  }

  onPull(m) {
    const ask = document.querySelector('.toast[data-toast="pull-ask"]');
    if (ask) ask.remove();
    switch (m.type) {
      case 'pull-none':
        this.pullAsked = false;
        if (m.error) toast(m.error, { type: 'error' });
        return;
      case 'pull-skip':
        toast(m.tooBig ? `${m.name} is too big (${formatBytes(m.size)}). ${m.error}` : `${m.name}: ${m.error}`, { type: 'warn', duration: 7000 });
        return;
      case 'pull-start': {
        this.pullAsked = false;
        const job = { id: String(m.id), name: String(m.name || 'file'), size: Number(m.size) || 0, parts: [], got: 0, lastPaint: 0 };
        job.toast = toast(`Getting ${job.name}`, {
          spinner: true, progress: true, duration: 0, id: `file-${job.id}`,
          action: { label: 'Cancel', onClick: () => { this.s.send({ type: 'file-pull-cancel' }); } }
        });
        this.pull = job;
        return;
      }
      case 'pull-end': {
        const job = this.pull;
        this.pull = null;
        if (!job || job.id !== String(m.id)) return;
        if (job.got !== job.size) { job.toast.fail(`${job.name} arrived incomplete. Try again.`); return; }
        saveBlob(new Blob(job.parts, { type: 'application/octet-stream' }), job.name);
        job.toast.done(IS_TOUCH_DEVICE ? `${job.name} is ready: your browser asks where to save it` : `${job.name} is in this device’s Downloads`, 6000);
        return;
      }
      case 'pull-abort': {
        const job = this.pull;
        this.pull = null;
        if (job) { job.toast.dismiss(); toast(`Stopped getting ${job.name}`, { type: 'info', icon: 'i-x' }); }
        return;
      }
      default:
    }
  }

  onPullChunk(data) {
    const job = this.pull;
    if (!job || !(data instanceof ArrayBuffer)) return;
    job.parts.push(data);
    job.got += data.byteLength;
    const now = performance.now();
    if (now - job.lastPaint > 120 || job.got >= job.size) {
      job.lastPaint = now;
      job.toast.progress(job.size ? job.got / job.size : 1);
      job.toast.text(`Getting ${job.name} · ${formatBytes(job.got)} of ${formatBytes(job.size)}`);
    }
  }

  // Puts a picture on the PC's clipboard and pastes it there.
  async addPicture(blob) {
    try {
      const ready = /^image\/(png|jpeg)$/.test(blob.type) ? blob : await toPng(blob);
      this.queue.push(Object.assign(new File([ready], 'picture'), { picture: true }));
      this.pump();
    } catch { toast('This picture can’t be read here.', { type: 'error' }); }
  }

  async sendOne(file) {
    const ch = this.s.channels.files;
    if (!ch || ch.readyState !== 'open') throw new Error('not connected');
    const { picture = false } = file;
    const what = picture ? 'the picture' : file.name;
    const job = { id: uid(), cancelled: false, error: null, stored: null, wake: null };
    const { id } = job;
    this.current = job;
    const t = toast(`Sending ${what}`, {
      spinner: true, progress: true, duration: 0, id: `file-${id}`,
      action: { label: 'Cancel', onClick: () => { job.cancelled = true; if (job.wake) job.wake(); } }
    });
    // Waits for news: more room on the line, more saved on the PC, or a cancel.
    const news = () => new Promise((resolve) => {
      const done = () => { clearTimeout(timer); ch.removeEventListener('bufferedamountlow', done); job.wake = null; resolve(); };
      const timer = setTimeout(done, 1000);
      ch.addEventListener('bufferedamountlow', done);
      job.wake = done;
    });
    try {
      ch.send(JSON.stringify({ type: 'file-start', id, name: file.name, size: file.size, picture }));
      const ack = await this.wait(id, 'file-ack', 15000);
      if (!ack.ok) { t.fail(ack.error || say`The PC couldn’t save this file.`); return; }
      ch.bufferedAmountLowThreshold = 512 * 1024;
      let sent = 0;
      let lastPaint = 0;
      while (sent < file.size) {
        if (job.error) { t.fail(job.error); return; }
        if (job.cancelled || !this.s.live) {
          try { ch.send(JSON.stringify({ type: 'file-abort', id })); } catch { /* ignore */ }
          toast(`Stopped sending ${what}`, { type: 'info', icon: 'i-x' });
          return;
        }
        // Never far ahead of the network, nor of a slow disk on the PC.
        const farAhead = job.stored !== null && sent - job.stored > MAX_AHEAD;
        if (ch.bufferedAmount > 4 * 1024 * 1024 || farAhead) { await news(); continue; }
        const buf = await file.slice(sent, sent + FILE_CHUNK).arrayBuffer();
        if (ch.readyState !== 'open') continue;
        ch.send(buf);
        sent += buf.byteLength;
        const now = performance.now();
        if (now - lastPaint > 120 || sent >= file.size) {
          lastPaint = now;
          t.progress(sent / file.size);
          t.text(`Sending ${what} · ${formatBytes(sent)} of ${formatBytes(file.size)}`);
        }
      }
      const saved = this.wait(id, 'file-done', 120000);
      ch.send(JSON.stringify({ type: 'file-end', id }));
      t.text(picture ? say`Pasting the picture on the PC…` : say`Saving ${file.name} on the PC…`);
      const done = await saved;
      if (!done.ok) t.fail(done.error || say`The PC couldn’t save ${what}.`);
      else t.done(picture ? say`Pasted on the PC` : say`${done.savedAs || file.name} is in Downloads › Ghost on the PC`, picture ? 2500 : 5000);
    } finally {
      if (t.el.isConnected && t.el.querySelector('.spinner')) t.dismiss();
      this.current = null;
    }
  }

  // Answers everything still waiting for this file.
  answer(id, m) {
    for (const [key, fn] of [...this.waiters]) if (key.startsWith(`${id}:`)) fn({ id, ...m });
  }

  abortAll() {
    if (this.pull) { this.pull.toast.dismiss(); this.pull = null; }
    this.pullAsked = false;
    this.queue = [];
    const job = this.current;
    if (!job) return;
    job.cancelled = true;
    this.answer(job.id, { ok: false, error: 'The connection dropped before the file was complete.' });
    if (job.wake) job.wake();
  }
}

// ---------- Keep the screen on while connected ----------
const keepAwake = (() => {
  let lock = null;
  let video = null;
  let wanted = false;
  const NOSLEEP_MP4 = 'data:video/mp4;base64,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';
  function supported() { return !!(navigator.wakeLock && window.isSecureContext); }
  async function request() {
    if (!wanted || document.hidden) return;
    if (supported()) {
      try {
        lock = await navigator.wakeLock.request('screen');
        lock.addEventListener('release', () => { lock = null; });
        return;
      } catch { lock = null; }
    }
    if (video) { const p = video.play(); if (p && p.catch) p.catch(() => {}); }
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden && wanted) request(); });
  // Connected without a tap (Connect when Ghost opens)? Then the first tap starts it.
  document.addEventListener('pointerup', () => { if (wanted && video && video.paused) request(); });
  return {
    // Phones need a tap before a video may play: get it ready during one.
    prime() {
      if (supported() || video || !IS_TOUCH_DEVICE) return;
      if (!settings.keepAwake) return;
      video = document.createElement('video');
      video.setAttribute('playsinline', '');
      video.setAttribute('title', 'Keep screen on');
      video.loop = true;
      video.setAttribute('aria-hidden', 'true');
      video.className = 'nosleep';
      video.src = NOSLEEP_MP4;
      document.body.append(video);
      const p = video.play();
      if (p && p.catch) p.catch(() => {});
    },
    on() { wanted = !!settings.keepAwake; request(); },
    off() {
      wanted = false;
      if (lock) { lock.release().catch(() => {}); lock = null; }
      if (video) video.pause();
    }
  };
})();
