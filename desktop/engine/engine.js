// Ghost streaming engine. Runs hidden inside the PC app: captures the screen
// (and sound), streams it to the connected viewer over WebRTC, and passes the
// viewer's mouse and keyboard back to the app.
'use strict';

(() => {
  const host = window.ghostEngine;
  const log = (m) => { try { host.log(m); } catch { /* ignore */ } };

  // Picture presets the viewer can choose. Bitrates in kbit/s.
  const QUALITY = {
    auto:   { maxKbps: 20000, startKbps: 6000, fps: 60, hint: '',       degradation: 'balanced',            maxHeight: 0 },
    sharp:  { maxKbps: 30000, startKbps: 8000, fps: 30, hint: 'detail', degradation: 'maintain-resolution', maxHeight: 0 },
    smooth: { maxKbps: 20000, startKbps: 6000, fps: 60, hint: 'motion', degradation: 'maintain-framerate',  maxHeight: 1080 },
    saver:  { maxKbps: 2500,  startKbps: 1200, fps: 30, hint: 'detail', degradation: 'balanced',            maxHeight: 720 }
  };
  const CODECS = {
    h264: ['video/h264', 'video/vp8', 'video/vp9', 'video/av1'],
    vp9: ['video/vp9', 'video/h264', 'video/vp8', 'video/av1'],
    vp8: ['video/vp8', 'video/h264', 'video/vp9', 'video/av1'],
    av1: ['video/av1', 'video/vp9', 'video/h264', 'video/vp8']
  };
  // Messages a viewer may send that become mouse/keyboard input on this PC.
  const INPUT_TYPES = new Set(['mousemove', 'mousedown', 'mouseup', 'wheel', 'keydown', 'keyup', 'tap', 'combo', 'text', 'paste', 'release-all', 'ping']);

  let cfg = null;
  let ws = null;
  let wsTimer = null;
  let ready = false;
  let peer = null;
  let pcLocked = false;
  let pcAway = null;            // 'sleep' or 'shutdown' while this PC is going away

  function send(obj) {
    if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj));
  }

  function report(stats) {
    host.status({ ready, stats: stats || (peer ? peer.lastStats : null) });
  }

  // ---------- SDP tuning ----------
  // Start the picture sharp straight away (WebRTC normally starts blurry and
  // ramps up over several seconds), and ask for stereo sound.
  function tuneAnswer(sdp) {
    const nl = sdp.includes('\r\n') ? '\r\n' : '\n';
    const lines = sdp.split(nl);
    const rtp = { video: new Map(), audio: new Map() };
    const hasFmtp = { video: new Set(), audio: new Set() };
    let kind = null;
    for (const l of lines) {
      if (l.startsWith('m=')) kind = l.slice(2).split(' ')[0];
      const r = l.match(/^a=rtpmap:(\d+) ([^/]+)\//);
      if (r && rtp[kind]) rtp[kind].set(r[1], r[2].toLowerCase());
      const f = l.match(/^a=fmtp:(\d+) /);
      if (f && hasFmtp[kind]) hasFmtp[kind].add(f[1]);
    }
    const primary = (name) => !!name && !['rtx', 'red', 'ulpfec', 'flexfec-03'].includes(name);
    const q = QUALITY[peer && peer.quality] || QUALITY.auto;
    const bw = `x-google-start-bitrate=${q.startKbps};x-google-min-bitrate=300;x-google-max-bitrate=${QUALITY.sharp.maxKbps}`;
    const out = [];
    kind = null;
    for (const l of lines) {
      if (l.startsWith('m=')) kind = l.slice(2).split(' ')[0];
      let line = l;
      const f = l.match(/^a=fmtp:(\d+) (.*)$/);
      if (f && kind === 'video' && primary(rtp.video.get(f[1])) && !/x-google-/.test(f[2])) line = `${l};${bw}`;
      if (f && kind === 'audio' && rtp.audio.get(f[1]) === 'opus' && !/(^|;)\s*stereo=/.test(f[2])) {
        line = `${l};stereo=1;sprop-stereo=1;maxaveragebitrate=128000`;
      }
      out.push(line);
      const r = l.match(/^a=rtpmap:(\d+) ([^/]+)\//);
      if (r && kind === 'video' && primary(r[2].toLowerCase()) && !hasFmtp.video.has(r[1])) out.push(`a=fmtp:${r[1]} ${bw}`);
    }
    return out.join(nl);
  }

  function preferCodecs(transceiver, order) {
    if (!transceiver || typeof transceiver.setCodecPreferences !== 'function') return;
    const extra = /\/(rtx|red|ulpfec|flexfec-03)$/i;
    for (const source of [window.RTCRtpReceiver, window.RTCRtpSender]) {
      try {
        const caps = source && source.getCapabilities && source.getCapabilities('video');
        if (!caps) continue;
        const rank = (c) => { const i = order.indexOf(c.mimeType.toLowerCase()); return i === -1 ? order.length : i; };
        const main = caps.codecs.filter((c) => !extra.test(c.mimeType)).sort((a, b) => rank(a) - rank(b));
        const rest = caps.codecs.filter((c) => extra.test(c.mimeType));
        transceiver.setCodecPreferences([...main, ...rest]);
        return;
      } catch (err) { /* try the other list */ }
    }
  }

  function pickCodecOrder(device, prefs) {
    const wanted = prefs && CODECS[prefs.codec];
    if (wanted) return wanted;
    // H.264 is decoded by hardware on iPhones, iPads and Macs: smooth and easy on the battery.
    return CODECS.h264;
  }

  // ---------- One viewer session ----------
  class PeerSession {
    constructor({ sessionId, device, prefs }) {
      this.sessionId = sessionId;
      this.device = device || {};
      this.prefs = prefs || {};
      this.quality = QUALITY[this.prefs.quality] ? this.prefs.quality : 'auto';
      this.pc = null;
      this.stream = null;
      this.videoTx = null;
      this.audioTx = null;
      this.control = null;
      this.pointer = null;
      this.files = null;
      this.lastMoveSeq = -1;
      this.closed = false;
      this.lastStats = null;
      this.statsTimer = null;
      this.prevBytes = null;
      this.pendingIce = [];
      this.fileChain = Promise.resolve();
      this.fileId = null;
      this.pulling = false;
      this.pullCancelled = false;
      this.adapt = window.ghostAdapt.create();
      this.adaptFps = null;
    }

    async start() {
      const pc = new RTCPeerConnection({ iceServers: [], bundlePolicy: 'max-bundle' });
      this.pc = pc;
      pc.onicecandidate = (e) => { if (e.candidate) send({ type: 'ice', sessionId: this.sessionId, candidate: e.candidate }); };
      pc.onconnectionstatechange = () => {
        const st = pc.connectionState;
        if (st === 'connected') log(`Streaming to ${this.device.name || 'viewer'}`);
        if (st === 'disconnected' || st === 'failed' || st === 'closed') host.input({ type: 'release-all' });
      };

      this.control = pc.createDataChannel('control', { ordered: true });
      this.pointer = pc.createDataChannel('pointer', { ordered: false, maxRetransmits: 0 });
      this.files = pc.createDataChannel('files', { ordered: true });
      this.files.binaryType = 'arraybuffer';
      this.control.onopen = () => this.onControlOpen();
      this.control.onclose = () => host.input({ type: 'release-all' });
      this.control.onmessage = (e) => this.onMessage(e.data);
      this.pointer.onmessage = (e) => this.onMessage(e.data);
      this.files.onmessage = (e) => { this.fileChain = this.fileChain.then(() => this.onFile(e.data)).catch((err) => log(`File: ${err.message}`)); };

      const stream = await this.capture(cfg.shareSound && this.prefs.sound !== false);
      if (this.closed) { stream.getTracks().forEach((t) => t.stop()); return; }
      this.stream = stream;
      const video = stream.getVideoTracks()[0];
      const audio = stream.getAudioTracks()[0];
      const q = QUALITY[this.quality];
      if (video) {
        try { video.contentHint = q.hint; } catch { /* ignore */ }
        this.videoTx = pc.addTransceiver(video, {
          direction: 'sendonly',
          streams: [stream],
          sendEncodings: [{ maxBitrate: q.maxKbps * 1000, maxFramerate: q.fps, scaleResolutionDownBy: this.scaleFor(video, q) }]
        });
        preferCodecs(this.videoTx, pickCodecOrder(this.device, this.prefs));
      }
      // Sound travels in its own stream: viewers then don't hold the picture back to line it up with sound.
      if (audio) this.audioTx = pc.addTransceiver(audio, { direction: 'sendonly', streams: [new MediaStream([audio])] });

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      send({ type: 'offer', sessionId: this.sessionId, offer: { type: pc.localDescription.type, sdp: pc.localDescription.sdp } });
      this.statsTimer = setInterval(() => this.collectStats(), 2000);
    }

    async capture(withAudio) {
      try {
        return await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 60, max: 60 } }, audio: !!withAudio });
      } catch (err) {
        if (!withAudio) throw err;
        log(`Sound capture failed (${err.message}); sharing the picture only`);
        return navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 60, max: 60 } }, audio: false });
      }
    }

    scaleFor(track, q) {
      if (!q.maxHeight) return 1;
      const h = (track.getSettings && track.getSettings().height) || 0;
      return h > q.maxHeight ? h / q.maxHeight : 1;
    }

    async onAnswer(answer) {
      if (!this.pc || !answer || typeof answer.sdp !== 'string') return;
      try {
        await this.pc.setRemoteDescription({ type: 'answer', sdp: tuneAnswer(answer.sdp) });
      } catch (err) {
        log(`Tuned answer rejected (${err.message}); using it as sent`);
        await this.pc.setRemoteDescription({ type: 'answer', sdp: answer.sdp });
      }
      for (const c of this.pendingIce.splice(0)) await this.addIce(c);
      await this.applyQuality(this.quality);
    }

    async addIce(candidate) {
      if (!this.pc) return;
      if (!this.pc.remoteDescription) { this.pendingIce.push(candidate); return; }
      try { await this.pc.addIceCandidate(candidate); } catch { /* stale candidate */ }
    }

    sendControl(obj) {
      if (this.control && this.control.readyState === 'open') {
        try { this.control.send(JSON.stringify(obj)); } catch { /* closing */ }
      }
    }

    async onControlOpen() {
      this.sendControl({
        type: 'host-info',
        name: cfg.name,
        version: cfg.version,
        platform: cfg.platform,
        sound: !!this.audioTx,
        clipboard: !!cfg.clipboardSync,
        files: true,
        pull: true,
        health: true,
        quality: this.quality
      });
      if (pcLocked) this.sendControl({ type: 'host-state', locked: true });
      await this.sendDisplays();
    }

    async sendDisplays() {
      try {
        const res = await host.getDisplays();
        if (!res) return;
        this.sendControl({
          type: 'displays',
          activeId: res.activeId,
          displays: res.displays.map((d) => ({ id: d.id, label: d.label, primary: d.primary, bounds: d.bounds, pixels: d.pixels, index: d.index }))
        });
      } catch (err) { log(`Display list failed: ${err.message}`); }
    }

    async applyQuality(name) {
      const key = QUALITY[name] ? name : 'auto';
      this.quality = key;
      const q = QUALITY[key];
      const sender = this.videoTx && this.videoTx.sender;
      if (!sender || !sender.track) return;
      try { sender.track.contentHint = q.hint; } catch { /* ignore */ }
      try {
        const params = sender.getParameters();
        if (!params.encodings || !params.encodings.length) params.encodings = [{}];
        params.encodings[0].maxBitrate = q.maxKbps * 1000;
        params.encodings[0].maxFramerate = q.fps;
        params.encodings[0].scaleResolutionDownBy = this.scaleFor(sender.track, q);
        params.degradationPreference = q.degradation;
        await sender.setParameters(params);
        this.adapt = window.ghostAdapt.create();
        this.adaptFps = null;
      } catch (err) {
        // Older engines don't take degradationPreference: try again without it.
        try {
          const params = sender.getParameters();
          if (!params.encodings || !params.encodings.length) params.encodings = [{}];
          params.encodings[0].maxBitrate = q.maxKbps * 1000;
          params.encodings[0].maxFramerate = q.fps;
          params.encodings[0].scaleResolutionDownBy = this.scaleFor(sender.track, q);
          await sender.setParameters(params);
        } catch (err2) { log(`Quality change failed: ${err2.message}`); }
      }
      this.sendControl({ type: 'quality', preset: key });
    }

    async switchDisplay(id) {
      const res = await host.selectDisplay(String(id));
      if (!res || !this.videoTx) return;
      const old = this.videoTx.sender.track;
      const fresh = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 60, max: 60 } }, audio: false });
      const track = fresh.getVideoTracks()[0];
      if (!track || this.closed) { fresh.getTracks().forEach((t) => t.stop()); return; }
      await this.videoTx.sender.replaceTrack(track);
      if (old && old !== track) old.stop();
      await this.applyQuality(this.quality);
      await this.sendDisplays();
    }

    onMessage(raw) {
      if (typeof raw !== 'string' || raw.length > 1_100_000) return;
      let msg;
      try { msg = JSON.parse(raw); } catch { return; }
      if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return;

      if (msg.type === 'mousemove') {
        // Pointer moves travel on a fast lane that may arrive out of order: keep the newest,
        // and never one older than a click (that would nudge the pointer mid-click).
        if (typeof msg.seq === 'number') {
          if (msg.seq <= this.lastMoveSeq && this.lastMoveSeq - msg.seq < 1e6) return;
          this.lastMoveSeq = msg.seq;
        }
        host.input({ type: 'mousemove', x: msg.x, y: msg.y });
        return;
      }
      if (typeof msg.seq === 'number' && msg.seq > this.lastMoveSeq) this.lastMoveSeq = msg.seq;
      if (INPUT_TYPES.has(msg.type)) { host.input(msg); return; }

      switch (msg.type) {
        case 'clipboard':
          if (typeof msg.text === 'string') host.setClipboard(msg.text);
          break;
        case 'switch-display':
          this.switchDisplay(msg.displayId).catch((err) => log(`Switch display failed: ${err.message}`));
          break;
        case 'quality':
          if (msg.preset) this.applyQuality(String(msg.preset));
          else if (msg.maxBitrate) this.applyQuality(Number(msg.maxBitrate) <= 2000000 ? 'saver' : 'auto');
          break;
        case 'audio':
          if (this.audioTx && this.audioTx.sender.track) this.audioTx.sender.track.enabled = !!msg.enabled;
          break;
        case 'file-pull':
          this.pullFiles().catch((err) => { log(`Send file failed: ${err.message}`); this.pulling = false; });
          break;
        case 'file-pull-cancel':
          this.pullCancelled = true;
          break;
        case 'display-mode':
          this.displayMode(msg).catch((err) => log(`Screen size failed: ${err.message}`));
          break;
        default:
      }
    }

    // Change (or list) this PC's screen size for the connected device.
    async displayMode(msg) {
      const op = msg.op === 'fit' || msg.op === 'set' || msg.op === 'reset' ? msg.op : 'list';
      const res = await host.displayMode({ op, width: Number(msg.width) || 0, height: Number(msg.height) || 0 });
      this.sendControl({ type: 'display-mode', op, ...(res || { ok: false }) });
      if (res && res.ok && op !== 'list') await this.sendDisplays();
    }

    // Files from this PC to the viewer. The person picks them in a window on this PC.
    async pullFiles() {
      if (this.pulling) return;
      this.pulling = true;
      this.pullCancelled = false;
      try {
        const picked = await host.pull({ op: 'pick' });
        if (!picked || !picked.ok) { this.sendFileMsg({ type: 'pull-none', error: (picked && picked.error) || 'The PC couldn’t open its file window.' }); return; }
        if (!picked.files.length) { this.sendFileMsg({ type: 'pull-none' }); return; }
        const ch = this.files;
        for (const f of picked.files) {
          if (f.tooBig) { this.sendFileMsg({ type: 'pull-skip', name: f.name, size: f.size, error: 'Files up to 2 GB can be sent.' }); continue; }
          if (this.closed || this.pullCancelled || !ch || ch.readyState !== 'open') { await host.pull({ op: 'close', id: f.id }); continue; }
          this.sendFileMsg({ type: 'pull-start', id: f.id, name: f.name, size: f.size });
          let offset = 0;
          let ok = true;
          ch.bufferedAmountLowThreshold = 512 * 1024;
          while (offset < f.size) {
            if (this.closed || this.pullCancelled || ch.readyState !== 'open') { ok = false; break; }
            if (ch.bufferedAmount > 4 * 1024 * 1024) {
              await new Promise((r) => {
                const done = () => { ch.removeEventListener('bufferedamountlow', done); clearTimeout(tm); r(); };
                const tm = setTimeout(done, 1000);
                ch.addEventListener('bufferedamountlow', done);
              });
              continue;
            }
            const res = await host.pull({ op: 'read', id: f.id, offset, length: 60 * 1024 });
            if (!res || !res.ok || !res.data || !res.data.byteLength) { ok = false; break; }
            ch.send(res.data);
            offset += res.data.byteLength;
          }
          await host.pull({ op: 'close', id: f.id, done: ok });
          this.sendFileMsg(ok ? { type: 'pull-end', id: f.id } : { type: 'pull-abort', id: f.id });
        }
      } finally { this.pulling = false; }
    }

    sendFileMsg(obj) {
      if (this.files && this.files.readyState === 'open') {
        try { this.files.send(JSON.stringify(obj)); } catch { /* closing */ }
      }
    }

    async onFile(data) {
      if (typeof data === 'string') {
        let m;
        try { m = JSON.parse(data); } catch { return; }
        if (m.type === 'file-start') {
          const res = await host.file({ op: 'start', id: String(m.id), name: String(m.name || 'file'), size: Number(m.size) || 0 });
          this.fileId = res && res.ok ? String(m.id) : null;
          this.sendFileMsg({ type: 'file-ack', id: m.id, ok: !!(res && res.ok), error: res && res.error, savedAs: res && res.savedAs });
        } else if (m.type === 'file-end' && this.fileId === String(m.id)) {
          const res = await host.file({ op: 'end', id: this.fileId });
          this.fileId = null;
          this.sendFileMsg({ type: 'file-done', id: m.id, ok: !!(res && res.ok), savedAs: res && res.savedAs, folder: res && res.folder });
        } else if (m.type === 'file-abort' && this.fileId === String(m.id)) {
          await host.file({ op: 'abort', id: this.fileId });
          this.fileId = null;
        }
        return;
      }
      if (this.fileId && data instanceof ArrayBuffer) {
        await host.file({ op: 'chunk', id: this.fileId, data: new Uint8Array(data) });
      }
    }

    async collectStats() {
      if (!this.pc || this.closed) return;
      try {
        const report = await this.pc.getStats();
        let out = null;
        let rtt = null;
        const codecs = {};
        report.forEach((s) => {
          if (s.type === 'codec') codecs[s.id] = s.mimeType;
          if (s.type === 'outbound-rtp' && s.kind === 'video') out = s;
          if (s.type === 'candidate-pair' && s.nominated && s.state === 'succeeded' && typeof s.currentRoundTripTime === 'number') rtt = s.currentRoundTripTime;
        });
        if (!out) return;
        const now = out.timestamp;
        let kbps = null;
        if (this.prevBytes) kbps = Math.round(((out.bytesSent - this.prevBytes.bytes) * 8) / (now - this.prevBytes.t));
        this.prevBytes = { bytes: out.bytesSent, t: now };
        this.lastStats = {
          fps: Math.round(out.framesPerSecond || 0),
          kbps,
          width: out.frameWidth || null,
          height: out.frameHeight || null,
          codec: (codecs[out.codecId] || '').replace('video/', ''),
          encoder: out.encoderImplementation || '',
          limit: out.qualityLimitationReason || 'none',
          rtt: rtt == null ? null : Math.round(rtt * 1000)
        };
        let pcHealth = null;
        try { pcHealth = await host.health(); } catch { /* best effort */ }
        this.sendControl({ type: 'host-stats', ...this.lastStats, pc: pcHealth || undefined });
        host.status({ ready, stats: this.lastStats });
        this.adaptToConnection();
      } catch { /* stats are best effort */ }
    }

    // "Automatic" picture on a weak connection: lower the frame rate first and keep the
    // picture sharp (text stays readable); bring the frame rate back when there's room.
    adaptToConnection() {
      if (this.quality !== 'auto' || !this.lastStats) return;
      const sender = this.videoTx && this.videoTx.sender;
      if (!sender || !sender.track) return;
      const fps = this.adapt.step({ limit: this.lastStats.limit, kbps: this.lastStats.kbps, maxFps: QUALITY.auto.fps });
      if (fps === this.adaptFps || (this.adaptFps === null && fps === QUALITY.auto.fps)) { this.adaptFps = fps; return; }
      this.adaptFps = fps;
      try {
        const params = sender.getParameters();
        if (!params.encodings || !params.encodings.length) return;
        params.encodings[0].maxFramerate = fps;
        params.degradationPreference = fps < QUALITY.auto.fps ? 'maintain-resolution' : QUALITY.auto.degradation;
        sender.setParameters(params).catch(() => {});
        log(`Connection ${fps < QUALITY.auto.fps ? 'is weak' : 'recovered'}: picture now up to ${fps} frames a second`);
      } catch { /* best effort */ }
    }

    close() {
      if (this.closed) return;
      this.closed = true;
      clearInterval(this.statsTimer);
      host.input({ type: 'release-all' });
      try { this.pc && this.pc.close(); } catch { /* ignore */ }
      if (this.stream) this.stream.getTracks().forEach((t) => t.stop());
      if (this.videoTx && this.videoTx.sender.track) this.videoTx.sender.track.stop();
      if (this.fileId) host.file({ op: 'abort', id: this.fileId });
      this.pc = null;
    }
  }

  function endPeer(reason) {
    if (!peer) return;
    log(`Session ended: ${reason}`);
    peer.close();
    peer = null;
    report(null);
  }

  // ---------- Connection to this PC's Ghost server ----------
  function connect() {
    clearTimeout(wsTimer);
    if (ws && ws.readyState <= 1) return;
    ws = new WebSocket(`ws://127.0.0.1:${cfg.port}/`);
    ws.onopen = () => send({ type: 'host-join', token: cfg.token });
    ws.onmessage = (e) => onSignal(e.data).catch((err) => log(`Signal error: ${err.message}`));
    ws.onerror = () => {};
    ws.onclose = () => {
      ws = null;
      ready = false;
      endPeer('connection to the Ghost server closed');
      report(null);
      if (cfg && cfg.sharing) wsTimer = setTimeout(connect, 1500);
    };
  }

  function disconnect() {
    clearTimeout(wsTimer);
    if (ws) { ws.onclose = null; try { ws.close(); } catch { /* ignore */ } ws = null; }
    ready = false;
    endPeer('sharing paused');
    report(null);
  }

  async function onSignal(raw) {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    switch (msg.type) {
      case 'host-ready':
        ready = true;
        report(null);
        break;
      case 'auth-error':
        log(`The server refused this engine: ${msg.message}`);
        break;
      case 'replaced':
        log('Another engine took over');
        break;
      case 'viewer-ready':
        endPeer('a new viewer connected');
        peer = new PeerSession(msg);
        try {
          await peer.start();
        } catch (err) {
          log(`Could not start streaming: ${err && err.message}`);
          endPeer('screen capture failed');
          send({ type: 'kick-viewer', message: 'This PC could not capture its screen. Restart Ghost on the PC and try again.' });
        }
        break;
      case 'viewer-left':
        if (peer && peer.sessionId === msg.sessionId) endPeer('viewer left');
        break;
      case 'answer':
        if (peer && peer.sessionId === msg.sessionId) await peer.onAnswer(msg.answer);
        break;
      case 'ice':
        if (peer && peer.sessionId === msg.sessionId && msg.candidate) await peer.addIce(msg.candidate);
        break;
      default:
    }
  }

  function applyConfig(next) {
    const before = cfg;
    cfg = { ...(cfg || {}), ...(next || {}) };
    if (cfg.sharing) connect(); else disconnect();
    if (peer && before && before.name !== cfg.name) peer.sendControl({ type: 'host-info', name: cfg.name, version: cfg.version, platform: cfg.platform, sound: !!peer.audioTx, clipboard: !!cfg.clipboardSync, files: true, quality: peer.quality });
  }

  host.onConfig(applyConfig);
  host.onClipboard((text) => { if (peer && cfg.clipboardSync) peer.sendControl({ type: 'clipboard', text }); });
  host.onDisplaysChanged(() => { if (peer) peer.sendDisplays(); });
  host.onHostState((st) => {
    pcLocked = !!(st && st.locked);
    pcAway = (st && st.away) || null;
    if (peer) peer.sendControl({ type: 'host-state', locked: pcLocked, away: pcAway });
  });

  host.hello().then((c) => {
    if (!c) return log('No configuration from the app');
    applyConfig(c);
  });
})();
