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
  const INPUT_TYPES = new Set(['mousemove', 'mousedown', 'mouseup', 'wheel', 'keydown', 'keyup', 'tap', 'combo', 'text', 'paste', 'clipboard', 'release-all', 'ping']);

  const SOUND_WAIT_MS = 5000;         // how long the picture waits for the sound
  const PICTURE_WAIT_MS = 9000;       // ...and the viewer for the picture
  const GOT_EVERY = 1024 * 1024;      // how often a file's progress is confirmed

  let cfg = null;
  let ws = null;
  let wsTimer = null;
  let ready = false;
  let peer = null;
  let hostState = {};           // locked, about to sleep, input not allowed (see hostState in main.js)

  function send(obj) {
    if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj));
  }

  // Keeps the app informed: is this engine ready, and how is the picture doing?
  function report() {
    host.status({ ready, stats: peer ? peer.lastStats : null });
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

  // ---------- Asking the system for its screen and sound ----------
  /** @param {number} [ms]  give up after this long */
  function askForScreen(audio, ms) {
    const wanted = navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 60, max: 60 } }, audio });
    if (!ms) return wanted;
    let timer;
    const tooSlow = new Promise((_, reject) => {
      timer = setTimeout(() => {
        wanted.then((late) => late.getTracks().forEach((t) => t.stop()), () => {});
        reject(new Error('no answer'));
      }, ms);
    });
    return Promise.race([wanted, tooSlow]).finally(() => clearTimeout(timer));
  }

  // → the Mac's sound, or null. Waits as long as macOS's own question is on the screen.
  async function macSound() {
    try {
      const stream = await askForScreen(true);
      for (const t of stream.getVideoTracks()) t.stop();
      const track = stream.getAudioTracks()[0];
      if (track && track.readyState !== 'ended') return track;
      log('macOS isn’t letting Ghost hear this Mac’s sound');      // it hands over sound that has already ended
    } catch (err) { log(`Sound capture failed: ${err.message}`); }
    return null;
  }

  // ---------- One viewer session ----------
  class PeerSession {
    constructor({ sessionId, device, prefs }) {
      this.sessionId = sessionId;
      this.device = device || {};
      this.prefs = prefs || {};
      this.quality = Object.hasOwn(QUALITY, this.prefs.quality) ? this.prefs.quality : 'auto';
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
      this.fileGot = 0;
      this.recapturing = null;
      this.pulling = false;
      this.pullCancelled = false;
      this.adapt = window.ghostAdapt.create();
      this.adaptFps = null;
      this.askedSound = false;
      this.soundTrack = null;
    }

    async start() {
      const pc = new RTCPeerConnection({ iceServers: [], bundlePolicy: 'max-bundle' });
      this.pc = pc;
      pc.onicecandidate = (e) => { if (e.candidate) send({ type: 'ice', sessionId: this.sessionId, candidate: e.candidate }); };
      pc.onconnectionstatechange = () => {
        const st = pc.connectionState;
        if (st === 'connected') {
          log(`Streaming to ${this.device.name || 'viewer'}`);
          if (soundLater) this.addSound().catch((err) => log(`Sound failed: ${err.message}`));
        }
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

      const withSound = cfg.shareSound && this.prefs.sound !== false;
      const soundLater = withSound && cfg.platform === 'darwin';
      const stream = await this.capture(withSound && !soundLater);
      if (this.closed) { stream.getTracks().forEach((t) => t.stop()); return; }
      this.stream = stream;
      const video = stream.getVideoTracks()[0];
      this.watchTrack(video);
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
      if (audio || soundLater) this.audioTx = pc.addTransceiver(audio || 'audio', { direction: 'sendonly', streams: [new MediaStream(audio ? [audio] : [])] });

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      send({ type: 'offer', sessionId: this.sessionId, offer: { type: pc.localDescription.type, sdp: pc.localDescription.sdp } });
      this.statsTimer = setInterval(() => this.collectStats(), 2000);
    }

    // The screen, with sound if that works. Sound may not keep the picture waiting, and the
    // picture not the viewer: without permission, macOS simply doesn't answer.
    async capture(withAudio) {
      if (!withAudio) return askForScreen(false, PICTURE_WAIT_MS);
      try { return await askForScreen(true, SOUND_WAIT_MS); } catch (err) {
        log(`Sound capture failed (${err.message}); sharing the picture only`);
        return askForScreen(false, PICTURE_WAIT_MS);
      }
    }

    // On a Mac the sound comes after the picture. The first time, macOS puts a question on the
    // Mac's screen and holds the sound back until it's answered, which can be done from here.
    async addSound() {
      if (!this.audioTx || this.askedSound) return;
      this.askedSound = true;
      const track = await macSound();
      if (!track) return;
      if (this.closed) { track.stop(); return; }
      this.soundTrack = track;
      track.enabled = this.prefs.sound !== false;
      await this.audioTx.sender.replaceTrack(track);
      this.sendInfo();
    }

    // The system can end a capture by itself (a graphics driver restart, a screen that was
    // unplugged or changed size): start a new one, so the picture comes back without reconnecting.
    watchTrack(track) {
      if (track) track.addEventListener('ended', () => { if (!this.closed && this.videoTx && this.videoTx.sender.track === track) this.recapture('the screen capture ended'); });
    }

    // Captures the shown screen afresh and swaps it in, trying for about half a minute.
    recapture(why) {
      if (!this.recapturing) this.recapturing = this.tryRecapture(why).finally(() => { this.recapturing = null; });
      return this.recapturing;
    }

    async tryRecapture(why) {
      log(`Capturing the screen again: ${why}`);
      for (let attempt = 0; attempt < 12 && !this.closed; attempt++) {
        if (attempt) await new Promise((r) => setTimeout(r, Math.min(500 * attempt, 4000)));
        try {
          const fresh = await this.capture(false);
          const track = fresh.getVideoTracks()[0];
          if (this.closed || !track) { fresh.getTracks().forEach((t) => t.stop()); continue; }
          const old = this.videoTx.sender.track;
          this.watchTrack(track);
          await this.videoTx.sender.replaceTrack(track);
          if (old && old !== track) old.stop();
          await this.applyQuality(this.quality);
          return true;
        } catch (err) { log(`Capture failed: ${err.message}`); }
      }
      return false;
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
      this.sendInfo();
      this.sendControl({ type: 'host-state', ...hostState });
      await this.sendDisplays();
    }

    // What this computer is and can do, so the viewer shows only what works.
    sendInfo() {
      this.sendControl({
        type: 'host-info',
        name: cfg.name,
        version: cfg.version,
        platform: cfg.platform,
        sound: !!(this.audioTx && this.audioTx.sender.track),
        clipboard: !!cfg.clipboardSync,
        files: true,
        pull: true,
        picture: true,
        lock: true,
        quality: this.quality
      });
    }

    async sendDisplays() {
      try {
        const res = await host.getDisplays();
        if (res && res.displays) this.sendControl({ type: 'displays', activeId: res.activeId, displays: res.displays });
      } catch (err) { log(`Display list failed: ${err.message}`); }
    }

    async applyQuality(name) {
      const key = Object.hasOwn(QUALITY, name) ? name : 'auto';
      this.quality = key;
      const q = QUALITY[key];
      const sender = this.videoTx && this.videoTx.sender;
      if (!sender || !sender.track) return;
      sender.track.contentHint = q.hint;
      try {
        const params = sender.getParameters();
        if (!params.encodings || !params.encodings.length) return;      // not negotiated yet: onAnswer comes back here
        Object.assign(params.encodings[0], { maxBitrate: q.maxKbps * 1000, maxFramerate: q.fps, scaleResolutionDownBy: this.scaleFor(sender.track, q) });
        params.degradationPreference = q.degradation;
        await sender.setParameters(params);
        this.adapt = window.ghostAdapt.create();
        this.adaptFps = null;
      } catch (err) { log(`Quality change failed: ${err.message}`); }
      this.sendControl({ type: 'quality', preset: key });
    }

    async switchDisplay(id) {
      const res = await host.selectDisplay(String(id));
      if (!res || !res.activeId || !this.videoTx) return;
      if (this.recapturing) await this.recapturing;       // that one may still show the old screen
      await this.recapture('another screen was chosen');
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
        case 'switch-display':
          this.switchDisplay(msg.displayId).catch((err) => log(`Switch display failed: ${err.message}`));
          break;
        case 'quality':
          this.applyQuality(String(msg.preset));
          break;
        case 'lock':
          host.lock();
          break;
        case 'audio':
          this.prefs.sound = !!msg.enabled;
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
        if (!picked || !picked.ok) { this.sendFileMsg({ type: 'pull-none', error: (picked && picked.error) || 'That computer couldn’t open its file window.' }); return; }
        if (!picked.files.length) { this.sendFileMsg({ type: 'pull-none' }); return; }
        const ch = this.files;
        for (const f of picked.files) {
          if (!f.id) { this.sendFileMsg({ type: 'pull-skip', name: f.name, size: f.size, tooBig: !!f.tooBig, error: f.tooBig ? 'Files up to 2 GB can be sent.' : f.error }); continue; }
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
        const id = String(m.id);
        if (m.type === 'file-start') {
          if (this.fileId) await host.file({ op: 'abort', id: this.fileId });
          const res = await host.file({ op: 'start', id, name: String(m.name || 'file'), size: Number(m.size) || 0, picture: m.picture === true });
          this.fileId = res.ok ? id : null;
          this.fileGot = 0;
          this.sendFileMsg({ type: 'file-ack', id, ok: res.ok, error: res.error, savedAs: res.savedAs });
        } else if (this.fileId !== id) {
          // Left over from a file that already failed.
        } else if (m.type === 'file-end') {
          this.fileId = null;
          const res = await host.file({ op: 'end', id });
          this.sendFileMsg({ type: 'file-done', id, ok: res.ok, error: res.error, savedAs: res.savedAs, folder: res.folder });
        } else if (m.type === 'file-abort') {
          this.fileId = null;
          await host.file({ op: 'abort', id });
        }
        return;
      }
      if (!this.fileId || !(data instanceof ArrayBuffer)) return;
      const id = this.fileId;
      const res = await host.file({ op: 'chunk', id, data: new Uint8Array(data) });
      if (!res.ok) {
        this.fileId = null;
        this.sendFileMsg({ type: 'file-failed', id, error: res.error });
        return;
      }
      // Tell the sender how much is safely stored, so it never runs far ahead of a slow disk.
      const before = Math.floor(this.fileGot / GOT_EVERY);
      this.fileGot += data.byteLength;
      if (Math.floor(this.fileGot / GOT_EVERY) > before) this.sendFileMsg({ type: 'file-got', id, bytes: this.fileGot });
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
        const pc = await host.health();
        this.sendControl({ type: 'host-stats', ...this.lastStats, pc: pc.memTotal ? pc : undefined });
        report();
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
      if (this.soundTrack) this.soundTrack.stop();
      if (this.fileId) host.file({ op: 'abort', id: this.fileId });
      this.pc = null;
    }
  }

  function endPeer(reason) {
    if (!peer) return;
    log(`Session ended: ${reason}`);
    peer.close();
    peer = null;
    report();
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
      report();
      if (cfg && cfg.sharing) wsTimer = setTimeout(connect, 1500);
    };
  }

  function disconnect() {
    clearTimeout(wsTimer);
    if (ws) { ws.onclose = null; try { ws.close(); } catch { /* ignore */ } ws = null; }
    ready = false;
    endPeer('sharing paused');
    report();
  }

  async function onSignal(raw) {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    switch (msg.type) {
      case 'host-ready':
        ready = true;
        report();
        break;
      case 'auth-error':
        log(`The server refused this engine: ${msg.message}`);
        break;
      case 'replaced':
        log('Another engine took over');
        break;
      case 'viewer-ready':
        endPeer('a new viewer connected');
        await startPeer(new PeerSession(msg));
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

  async function startPeer(next) {
    peer = next;
    try {
      await next.start();
    } catch (err) {
      if (peer !== next) return;       // another device took over meanwhile: leave that one alone
      log(`Could not start streaming: ${err && err.message}`);
      endPeer('screen capture failed');
      send({ type: 'kick-viewer', reason: 'no-picture', message: cfg.platform === 'darwin'
        ? 'The Mac hasn’t allowed Ghost to record its screen. On the Mac, open System Settings, then Privacy & Security, then Screen & System Audio Recording, switch Ghost on, and restart Ghost.'
        : 'That computer couldn’t capture its screen. Restart Ghost there and try again.' });
    }
  }

  function applyConfig(next) {
    const before = cfg;
    cfg = { ...(cfg || {}), ...(next || {}) };
    if (cfg.sharing) connect(); else disconnect();
    hostState = cfg.state || {};
    // Just switched on at the Mac itself: let macOS ask its question now, while someone is there.
    if (cfg.platform === 'darwin' && cfg.shareSound && before && before.platform && !before.shareSound) macSound().then((t) => t && t.stop());
    if (peer && before && (before.name !== cfg.name || before.clipboardSync !== cfg.clipboardSync)) peer.sendInfo();
  }

  host.onConfig(applyConfig);
  host.onClipboard((text) => { if (peer && cfg.clipboardSync) peer.sendControl({ type: 'clipboard', text }); });
  host.onDisplaysChanged(() => { if (peer) peer.sendDisplays(); });
  host.onHostState((st) => {
    hostState = st || {};
    if (peer) peer.sendControl({ type: 'host-state', ...hostState });
  });

  host.hello().then((c) => {
    if (c && c.token) applyConfig(c); else log('No configuration from the app');
  });
})();
