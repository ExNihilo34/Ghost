# Ghost improvement list

The weekly improvement session picks from here (see [SELF-IMPROVE.md](SELF-IMPROVE.md)).
Jake can add ideas at any time: edit this file on GitHub, or open an issue.

## Ideas

- Show the PC's temperature (needs a way that works without admin rights).
- One-tap wake from the iPhone app (the Capacitor phone app could send the wake-up packet itself on home Wi-Fi; a web page can't).
- Remember the PC screen size chosen per device and apply it on connect.
- Get a whole folder from the PC as one zip.
- Paste a picture from the iPhone clipboard to the PC.
- Two devices watching at once (second one view-only).
- End-to-end test of a full session (Electron + viewer) in the build.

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
