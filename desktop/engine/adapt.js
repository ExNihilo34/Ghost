// Ghost: how the "Automatic" picture copes with a weak connection.
//
// When the connection (or this PC) can't keep up, WebRTC normally blurs the picture.
// For a desktop that's the wrong trade: blurry text is unreadable. So Ghost lowers
// the frame rate first, one step at a time, and only raises it again once the
// connection has been comfortable for a while.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ghostAdapt = factory();
})(typeof self !== 'undefined' ? self : this, () => {
  'use strict';
  const LADDER = [60, 30, 20, 15];
  const DOWN_AFTER = 2;     // readings in a row (one every 2 s) that are struggling
  const UP_AFTER = 5;       // readings in a row that are fine

  function create() {
    let rung = 0;
    let bad = 0;
    let good = 0;
    return {
      /**
       * Feed one reading; returns the most frames a second to send from now on.
       * @param {{ limit: string, kbps?: number|null, maxFps?: number }} r  limit: 'none' | 'bandwidth' | 'cpu' | 'other'
       */
      step(r) {
        const top = LADDER.findIndex((f) => f <= ((r && r.maxFps) || 60));
        const first = top < 0 ? 0 : top;
        if (rung < first) rung = first;
        const struggling = !!r && (r.limit === 'bandwidth' || r.limit === 'cpu');
        if (struggling) { bad += 1; good = 0; } else { good += 1; bad = 0; }
        if (bad >= DOWN_AFTER && rung < LADDER.length - 1) { rung += 1; bad = 0; }
        else if (good >= UP_AFTER && rung > first) { rung -= 1; good = 0; }
        return LADDER[rung];
      },
      get fps() { return LADDER[rung]; }
    };
  }

  return { create, LADDER };
});
