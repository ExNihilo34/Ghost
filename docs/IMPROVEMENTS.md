# Ghost improvement list

The weekly improvement session picks from here (see [SELF-IMPROVE.md](SELF-IMPROVE.md)).
Jake can add ideas at any time: edit this file on GitHub, or open an issue.

## Ideas

- The native Mac app (`native/src/platform/mac.rs`): written, compiled and tried only by GitHub's Mac. Once a person has used it, let it replace the Electron one.
- iOS 27 closes the app that `npm run ios:setup` makes, because Capacitor 6 knows no scenes. Update Capacitor or add the scene part.
- Use the graphics card to pack the picture (3.x packs it on the processor).
- Show the PC's temperature (needs a way that works without admin rights).
- One-tap wake from the iPhone app (the Capacitor phone app could send the wake-up packet itself on home Wi-Fi; a web page can't).
- Get a whole folder from the PC as one zip.
- Check the PIN without ever sending it (a "SRP" exchange), so it stays secret even on plain home Wi-Fi.
- The sound of a Linux computer. (A Mac's works since 2.0.0: it arrives on GitHub's Macs, but nobody has listened to it on a real one yet.)
- Rest while nothing on the screen moves. Tried for 2.0.0 (10 frames a second after 4 quiet seconds) and left out: a still
  screen really is sent 60 times a second, but both `setParameters` and `applyConstraints` make the encoder start over and
  send the whole picture again, which would slow down the first click after a pause. Needs a way around that, and a try on real Windows hardware.
- Two devices watching at once (second one view-only).
- Right-click and middle click on a Mac: macOS delivers them to the right window, but the test browser on GitHub's Macs didn't show them,
  so the start-to-finish test only writes down whether they arrive there. Try both on a real Mac, and make the test strict again.
- GitHub's Macs are sometimes all taken; a Mac job that waits 15 minutes is cancelled. Then press **Re-run failed jobs** on the build's page.
- Clicks in a row are counted with macOS's standard speed (half a second). Someone who changed the double-click speed in System Settings won't notice, except for very slow double-clicks.
- A paid Apple certificate, so macOS keeps its permissions after an update.

## Scorecard

Measured the same way each time, so every rethink can show whether Ghost really got better.

| | 1.3.1 | 2.0.0 | 3.9.2 (Windows and Linux) | 3.10.0 |
|---|---|---|---|---|
| Packages in `desktop/node_modules` | 592 | 293 | only for the Mac app | not measured again |
| Packages inside the installed app | 206 | 9 | none from npm; one program with its Rust parts built in | not measured again |
| Known security problems in those (`npm audit --omit=dev`) | 0 | 0 | not measured the same way | not measured again |
| Size of the Windows installer | 87 MB | 109 MB (the new Electron) | 10 MB | not measured again |
| Electron | 32 (no longer supported) | 45 | none (the Mac app: 45) | not measured again |
| Automatic checks | 33 | 105 | 82 more: 64 in the native program, 12 for its viewer, 6 on real Windows | 5 more, for the viewer on phones and Macs |
| From a click to the changed picture, on one Linux machine without a graphics card | not measured | about 0.07 s | about 0.07 s at 3440 × 1440, where 2.0.0 took 0.14 s (3.3.0, middle of 15 clicks) | not measured again |
| From tapping a computer to seeing it, on the same machine | not measured | about 0.2 s | about 0.2 s, starting the window included (3.2.0) | not measured again |
| Memory after eight visits, same machine | not measured | not measured | 41 MB (205 MB before 3.9.0) | not measured again |
| Whole app tried from start to finish | no | Windows, Mac and Linux | Linux; Windows and Mac by the build | not measured again |
| Memory while waiting for a device, window closed, on one Linux machine (middle of five tries) | not measured | 213 MB | 11 MB | not measured again |
| From starting Ghost to answering devices, same machine (middle of five tries) | not measured | 143 ms | 9 ms | not measured again |
| How much of an upright iPhone the picture of a 3440 × 1440 screen can use | not measured | 19 % | 19 % | 100 % with one tap (Fill the screen) |
| Computers visible at once in the phone list (two with pictures, one without) | not measured | 1 and a half | 1 and a half | 2 and the start of the third |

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
- 2026-12-24, 3.0.0: Ghost for Windows and Linux rewritten as one native program (Rust), with its own window instead of a web page.
- 2026-12-24, 3.1.0 to 3.9.2: Ghost's own viewer for controlling other computers, every key in full screen, a smoother and sharper picture, wide-screen layout, Wake, look closer, a note of what changed after an update, safer PIN change and update.
- 2026-12-27, 3.10.0 (first weekly rethink): a wide PC screen on a small device. Fill the screen in one tap on a phone, fit, fill or actual size on a Mac, phone list pictures in the screen's real shape, a bar that always fits, tidier buttons when a computer can't be reached, and tests that stay out of the real Ghost folder.
