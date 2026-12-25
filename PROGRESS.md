# Progress of the native rebuild

Newest first. Each entry is one finished version that was tested and saved as a commit.

## Final review, second part: 3.9.2
- **Found by the independent review:** after a download that was cut off, Ghost 3.9.1 stopped answering. The updater held its own lock and asked for the hub's, while the window or the tray icon held the hub's and asked for the updater's. Each waited for the other. It had been possible since 3.0.0.
- **Made to happen on purpose:** many update checks, twelve windows and the network asking at once froze 3.9.1 in 3 of 3 tries within 6 seconds.
- **After:** 0 of 3 tries of 25 seconds each, with about 100,000 checks asked for in each. The updater's lock is now always the last one taken. All other places that hold two locks were read; one more had the opposite order (during start-up) and was turned round.
- **Stays fixed:** a new start-to-finish test, `tests/e2e/freeze.test.js`, fails on 3.9.1 and passes now. It also runs on GitHub's Windows.

## Final review: 3.9.1
- **Windows installer tried under Wine** (a stand-in for Windows), for the first time: a first install, a quiet update, a broken update that is rolled back, going back to the published 2.0.0, and the update from 2.0.0 to this version. All five end as they should, with settings kept, and nothing of the old Ghost is left after the update.
- **Found and fixed on the way:** one request to close "Ghost.exe" closed only one of its two programs there. The installer now asks until none is left.
- **Added** to the check on GitHub's real Windows: back to 2.0.0 and forward again.
- **Still only GitHub or a person can tell:** real Windows with a real graphics card, its sound, tray icon and clipboard; waking a real computer; the native Mac part.
- **Known limits, unchanged:** the Windows sign-in screen and administrator questions can't be controlled; two devices can't watch at once; the PIN crosses plain home Wi-Fi unencrypted (use the Tailscale address).

## Run 10: 3.9.0, lighter after a visit
- **Before:** independent testing saw memory stay high after many connections. It was not lost, but the system's memory keeper (glibc) held on to it: 205 MB after eight visits. The viewer's own shortcuts were mentioned in passing notes only.
- **After:** Ghost hands the memory back 1.5 seconds after a visit ends: 41 MB after eight visits, and level from the second one on. (One Linux machine, test build, 1280 x 900, one run of eight visits each.) The keyboard menu lists all five shortcuts and each can be clicked.
- **Not measured:** Windows, which takes back free memory by itself.
- **Checked:** 64 tests inside the program, 12 viewer steps, 16 session steps.

## Run 9: 3.8.0, what changed
- **Before:** Ghost updates itself at night and nothing in its window says so. Someone coming from 2.0.0 would find a new program without a word.
- **After:** a card at the top of the window with one sentence for each version since theirs, at most five, the biggest step first. It is made from CHANGELOG.md, so it can't be forgotten: a test fails when this version has no entry.
- **Accepted when:** it shows after going from 2.0.0 to this version, stays over a restart, goes away for good with "Got it", and never shows on a new computer.
- **Also:** the native Mac part, written in a second work stream, is in the source with its own job on GitHub's Mac. It compiles for Apple chips. No person has used it, so the released Mac app is still the Electron one.
- **Independent review of 3.7.0** found two slips in looking closer (trackpads, AltGr). Both are fixed.
- **Checked:** 64 tests inside the program, 12 viewer steps, the card at three window sizes.

## Run 8: 3.7.0, look closer
- **Before:** an ultrawide screen shown in a laptop-sized window had text too small to read. The only choice was "Actual size", all or nothing.
- **After:** thirteen steps from "everything" to four times as large, by keyboard, wheel or menu. The bar shows the size and one click shows everything again.
- **Accepted when:** at 200 %, a click lands within 5 points of the spot under the mouse, the shortcut does not reach the other computer, and Ctrl+Alt+0 brings the old view back. A new viewer step checks all three.
- **Also measured:** the same session over a made-up slow line (one Linux machine, browser viewer, scrolling text). 3 Mbit/s with 40 ms delay each way: 49 pictures a second, click to picture 121 ms still and 156 ms while scrolling. With 1 % loss: 49 and 174 ms. 1.2 Mbit/s with 80 ms each way: 58 pictures a second, 231 ms. One run each; no comparison with 2.0.0, whose run did not finish on this setup.
- **Checked:** 61 tests inside the program, 12 viewer steps.

## Run 7: 3.6.0, what independent testing found
- **Before:** in 12 of 12 tries, one of 8 devices waiting in line got in with the old PIN just after it was changed. If both settings files were damaged, they were overwritten.
- **After:** 0 of 12 with the same script. The PIN is read when a device's turn comes and looked at again once it is connected. Unreadable settings are set aside.
- **Also:** all tests were run on the Windows program under Wine for the first time. 59 of 60 passed; the last one was a real mistake (a picked folder) and is fixed. A log line that would have failed the check on GitHub's Windows machine, which has no speakers, was reworded.
- **Visible:** notes about saved files have a Show folder button.
- **Checked:** 60 tests inside the program, 11 viewer steps (one new), and a browser connecting to the Windows program under Wine: PIN, picture, saving a picture, files both ways, quitting. Mouse and keyboard can't be checked that way.

## Run 6: 3.5.0, wake a sleeping computer from the list
- **Before:** you had to be connected to one computer to wake another, then go back and try the second one yourself.
- **After:** one click on Wake in the list; Ghost keeps asking and connects when it answers.
- **Checked:** 60 tests inside the program (one new: the signal goes only to the chosen computer, and Ghost connects once it answers), the 10 viewer steps, screenshots of both states.
- **Not checked here:** waking a real sleeping computer. The signal itself is the one 2.0.0 already sent.

## Run 5: 3.4.0, windows that use a wide screen
- **Before:** at 3440 × 1440 the window was one narrow column in the middle, with the settings behind a tab, and the pictures of your computers were as small as on a laptop.
- **After:** connecting and settings side by side from about 1540 points; pictures 1.5 times as wide there. Smaller windows are unchanged.
- **Checked:** 59 tests inside the program (one new: both halves are there and work), screenshots at 1180×760, 1720×1000 and 3440×1440, the 10 viewer steps.

## Run 4: 3.3.0, a smoother and sharper picture
- **Before:** capturing, colours and packing took turns, so a 3440 × 1440 screen scrolled at 21 pictures a second. After a big change, still text stayed at about 37 to 40 dB likeness to the original.
- **After:** two threads, with the next picture made just in time: 25.3 pictures a second in both tries. Still text is refined in steps the encoder really acts on (it ignored the old ones).
- **Also found:** the build on GitHub had no NASM, so released programs would have packed pictures without the fast code. The build now installs it, and stops without it.
- **Tried and dropped:** the encoder's film mode for everything. It is 2.5 times faster, but quick text scrolling needs about ten times the data. Only "Smooth" uses it.
- **Checked:** 58 tests inside the program, 10 of 10 viewer steps, and the whole start-to-finish test on the packaged program.
- **Not checked here:** a real graphics card; hardware packing is not used yet.

## Run 3: 3.2.0, full screen means every key
- **Before:** in full screen the Windows key and Alt+Tab opened things on the computer in front of you, on top of the one you were controlling.
- **After:** they go over, and only then. Ghost asks for them again every half second, so if it ever hung, Windows would have them back after a second and a half.
- **Also:** connect by itself when the list opens, windows keep their size, and the last picture shows while connecting.
- **Checked:** 10 of 10 steps with a real mouse and keyboard on Linux, and the Windows program under Wine controlling a real Ghost: the Windows key, Alt+Tab, Ctrl+Esc and Alt+F4 all arrive there, in the right order.
- **Not checked here:** real Windows.

## Run 2: 3.1.0, controlling another computer without a browser
- **Before:** 3.0.0 could be controlled, but not control; its window sent you to the browser.
- **After:** a native viewer: the list with last pictures, PIN, live picture, mouse, keys, clipboard, files, screens, screen size, reconnecting, and the list of Ghost 2 brought over.
- **Accepted when:** the viewer window, driven with a real mouse and keyboard on a second screen, controls a real Ghost: 9 of 9 steps, among them a frozen connection that comes back.
- **Checked:** 12 more tests inside the program; every screen at 400×480, 1180×760 and 3440×1400; larger letters (1.5 times); bringing the list over from storage written by a real Chromium.
- **Not checked here:** sound from the other computer (Windows only), and remembered PINs on real Windows.

## Run 1: 3.0.0, one native program for Windows and Linux
- **Before:** Electron 45 carrying Chromium and Node.js; the window was a web page.
- **After:** one Rust program. The host runs without any window; the window is a separate process of the same program, drawn directly (egui). Talks to it over a loopback connection with a one-time key.
- **Accepted when:** the start-to-finish test that drives a real session passes unchanged on the packaged program, and settings and PIN from 2.0.0 open as they are.
- **Checked:** 43 tests inside the program; 16 of 16 start-to-finish tests on the packaged Linux program with the existing browser viewer; the Windows program starts, serves and draws its window under Wine; the installer builds.
- **Not checked here:** real Windows and a real graphics card; the tray icon and installer there (the build on GitHub does the latter).
- **Two layouts were compared:** everything in one centered column, and a fixed status panel on the left with the changing part on the right. The second won: status and "stop sharing" never scroll away, and on a wide screen lines stay short.

## What the program must keep doing
Compared with 2.0.0, for 3.9.2. PASS means tried here; "Wine" is a stand-in for Windows.

| Function | Result | How it was checked |
|---|---|---|
| Share the screen, one device at a time, take over | PASS | start to finish on Linux; picture also under Wine |
| PIN check, lock-out, strict guard, PIN change | PASS | unit, start to finish, independent attack scripts |
| Mouse, wheel, keys, shortcuts, text, stuck-key release | PASS on Linux, UNTESTED on real Windows | start to finish |
| Clipboard both ways, pictures | PASS on Linux, UNTESTED on real Windows | start to finish |
| Files both ways | PASS | start to finish on Linux and under Wine |
| Several screens, screen size and back | PASS under Wine for sizes | command `--try-screens` |
| Sound of the PC | UNTESTED | needs real Windows |
| Pause, quit | PASS | start to finish |
| Tray icon, start at sign-in, stay awake, sleep notices | UNTESTED on real Windows | |
| Wake another computer | PASS for the signal, UNTESTED with a real sleeping computer | unit |
| Self-update: look, download, fingerprint | PASS | 14 kinds of bad answers, independent script |
| Keeps answering while everybody asks at once | PASS | `freeze.test.js` and an independent script |
| Install, update from 2.0.0, roll back | PASS under Wine | the build on GitHub repeats it on real Windows |
| Tailscale address, secure link, QR code | PASS with a stand-in for Tailscale | unit and window |
| First-use set-up, settings, device list, health | PASS | window tests and screenshots |
| Control another computer from Ghost's window | PASS, sound UNTESTED | start to finish on Linux |
| Computers saved in Ghost 2's window | PASS | storage written by a real Chromium |
| Browser viewer for phones and Macs | PASS, still a web page | iPhones and browsers can't run a native program |
| Mac app | unchanged (Electron) | native part written, compiled, UNTESTED |
