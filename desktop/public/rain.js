// Ghost: the falling green "digital rain" behind Ghost's screens.
// Light on battery: ~24 frames a second, paused when hidden, still when the
// device asks for reduced motion.
(function (global) {
  'use strict';
  const GLYPHS = 'ｱｲｳｴｵｶｷｸｹｺｻｼｽｾｿﾀﾁﾂﾃﾄﾅﾆﾇﾈﾉﾊﾋﾌﾍﾎﾏﾐﾑﾒﾓﾔﾕﾖﾗﾘﾙﾚﾛﾜﾝ012345789Z:・."=*+-<>¦|';

  function create(canvas, opts) {
    const o = Object.assign({ size: 15, speed: 1, density: 0.62, fps: 24 }, opts || {});
    const ctx = canvas.getContext('2d', { alpha: true });
    let w = 0, h = 0, dpr = 1, cols = 0, drops = [], raf = 0, last = 0, running = false;
    const reduce = global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)');

    function rand(n) { return Math.floor(Math.random() * n); }
    function glyph() { return GLYPHS[rand(GLYPHS.length)]; }

    function resize() {
      dpr = Math.min(global.devicePixelRatio || 1, 2);
      w = canvas.clientWidth || global.innerWidth;
      h = canvas.clientHeight || global.innerHeight;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      cols = Math.ceil(w / o.size);
      const old = drops;
      drops = [];
      for (let i = 0; i < cols; i++) {
        drops.push(old[i] || newDrop(true));
      }
      ctx.clearRect(0, 0, w, h);
      if (!running) frame(performance.now(), true);
    }

    function newDrop(anywhere) {
      const active = Math.random() < o.density;
      return {
        y: anywhere ? Math.random() * (h / o.size) : -rand(30),
        speed: (0.22 + Math.random() * 0.55) * o.speed,
        active,
        len: 8 + rand(22),
        chars: []
      };
    }

    function frame(now, still) {
      ctx.clearRect(0, 0, w, h);
      ctx.font = `${o.size}px 'GhostMono', 'MS Gothic', 'Hiragino Kaku Gothic ProN', 'Noto Sans JP', monospace`;
      ctx.textBaseline = 'top';
      for (let i = 0; i < cols; i++) {
        const d = drops[i];
        if (!d.active) {
          if (!still && Math.random() < 0.0016) drops[i] = newDrop(false);
          continue;
        }
        if (!still) d.y += d.speed;
        const head = Math.floor(d.y);
        while (d.chars.length < d.len) d.chars.push(glyph());
        if (!still && Math.random() < 0.06) d.chars[rand(d.chars.length)] = glyph();
        for (let j = 0; j < d.len; j++) {
          const row = head - j;
          if (row < 0) continue;
          const y = row * o.size;
          if (y > h) continue;
          const t = j / d.len;
          if (j === 0) {
            ctx.fillStyle = 'rgba(210,255,222,0.95)';
            ctx.shadowColor = 'rgba(0,255,65,0.9)';
            ctx.shadowBlur = 8;
          } else {
            ctx.shadowBlur = 0;
            ctx.fillStyle = `rgba(0,255,65,${(0.75 * (1 - t) * (1 - t)).toFixed(3)})`;
          }
          ctx.fillText(d.chars[j], i * o.size, y);
        }
        ctx.shadowBlur = 0;
        if ((head - d.len) * o.size > h) drops[i] = newDrop(false);
      }
    }

    function loop(now) {
      if (!running) return;
      raf = global.requestAnimationFrame(loop);
      if (now - last < 1000 / o.fps) return;
      last = now;
      frame(now, false);
    }

    function start() {
      if (running) return;
      if (reduce && reduce.matches) { frame(performance.now(), true); return; }
      running = true;
      last = 0;
      raf = global.requestAnimationFrame(loop);
    }
    function stop() {
      running = false;
      global.cancelAnimationFrame(raf);
    }

    global.addEventListener('resize', resize);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) { if (running) { stop(); canvas.dataset.paused = '1'; } }
      else if (canvas.dataset.paused) { delete canvas.dataset.paused; start(); }
    });
    resize();
    return {
      start,
      stop() { delete canvas.dataset.paused; stop(); },
      set(next) { Object.assign(o, next || {}); resize(); },
      get running() { return running; }
    };
  }

  global.GhostRain = { create };
})(window);
