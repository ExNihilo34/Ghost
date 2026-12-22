# Ghost improvement list

The weekly improvement session picks from here (see [SELF-IMPROVE.md](SELF-IMPROVE.md)).
Jake can add ideas at any time: edit this file on GitHub, or open an issue.

## Ideas

- Show the PC's temperature (needs a way that works without admin rights).
- One-tap wake from the iPhone app (the Capacitor phone app could send the wake-up packet itself on home Wi-Fi; a web page can't).
- Get a whole folder from the PC as one zip.
- Check the PIN without ever sending it (a "SRP" exchange), so it stays secret even on plain home Wi-Fi.
- The sound of a Mac or Linux computer.
- Two devices watching at once (second one view-only).
- A paid Apple certificate, so macOS keeps its permissions after an update.

## Scorecard

Measured the same way each time, so every rethink can show whether Ghost really got better.

| | 1.3.1 | 2.0.0 |
|---|---|---|
| Packages in `desktop/node_modules` | 592 | 293 |
| Packages inside the installed app | 206 | 9 |
| Known security problems in those (`npm audit --omit=dev`) | 0 | 0 |
| Electron | 32 (no longer supported) | 45 |
| Automatic checks | 33 | 93 |
| Whole app tried from start to finish | no | Windows, Mac and Linux |

## Done

- 2026-12-11, 1.2.0: Ghost updates itself on Windows, and improves itself weekly through
  pull requests that Jake approves.
- 2026-12-12, 1.3.0: all nine first ideas at once, at Jake's request: update safety net (roll back by itself),
  Wake-on-LAN (from another Ghost PC, plus saved network card addresses), fit the PC's screen to the device,
  PC health in the status menu, frame rate before sharpness on weak connections, zoom remembered per PC,
  files from the PC, clearer asleep/locked/sign-in help, and browser tests for keys, gestures and pinch.
  Temperature was left out (needs admin rights).
- 2026-12-13, 1.3.1: a "What's new" note in the viewer when the PC has updated itself since this device last
  connected, with a button to that version's notes (also after Update now).
- 2026-12-22, 2.0.0: rebuilt from the ground up at Jake's request. New core in small parts, the web server without
  express, a direct input library instead of nut-js, stricter PIN protection, Electron 45, proper Mac control (keys,
  shortcuts, permission help), picture paste, screen size fitted on every connect, last connected devices, a live
  delay graph, installer that waits for locked files, and a test of the whole app from start to finish.
