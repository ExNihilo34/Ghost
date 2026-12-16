# Changelog

All notable changes to Ghost (called NeonJump until 1.0.4). Versions follow MAJOR.MINOR.FIX.

## 1.3.1 (2026-12-13)
A small one from Ghost's weekly self-improvement.

### New
- **"What's new" after the PC updates.** When Ghost has updated itself on the PC since your iPhone or Mac last connected, the viewer now says so ("Study PC updated itself to Ghost 1.3.1") with a **What's new** button that opens that version's notes. The message after you press **Update now** has the button too. Each device remembers the last version it saw, so you hear about each update once.

## 1.3.0 (2026-12-12)
Nine improvements from Ghost's idea list, all at once.

### New
- **A safety net for updates.** When Ghost updates itself, the installer now sets the working version aside, starts the new one and waits for it to say "I'm running". If it doesn't within 90 seconds, the previous version is put back and started, so the PC stays reachable, and Ghost skips the bad version. This is tried for real on Windows with every build.
- **Get files from the PC.** The files button now offers **Get files from the PC**: an "Open" window appears on the PC, you pick files there through the live picture, and they download to your iPhone or Mac (up to 2 GB each). Sending files to the PC works as before.
- **Fit the PC's screen to your device** (Windows). Picture menu › **Screen size on the PC…**: **Fit this phone or tablet** picks the PC resolution closest to your device's shape, or choose a size yourself. Ghost puts the screen back when you disconnect.
- **PC health** in the status menu (tap the PC's name): processor, memory, free disk space and how long the PC has been on.
- **Wake-on-LAN.** A PC running Ghost can wake another computer on the same home network: connect to it, open the status menu and choose **Wake …**. Each PC's network card address is saved in your computer list (**How to wake it**) for use with any Wake-on-LAN app or router. A phone's browser can't send the wake-up signal itself, so there is no one-tap wake from outside the house.
- **Zoom is remembered** per PC on phones and tablets, including the spot you were looking at.

### Better
- **Weak connections:** on the Automatic setting Ghost now lowers the frame rate first (60 → 30 → 20 → 15) and keeps the picture sharp, so text stays readable, then steps back up once the connection has been fine for 10 seconds.
- **Clearer help when the PC can't be reached.** If the PC goes to sleep, shuts down or restarts while you're connected, Ghost tells your device why before the picture stops, keeps trying, and reconnects when it's back. The locked-PC message now explains what to do, and the "can't reach" tips mention sleep and signing in after a restart.
- Finished file transfers no longer show a leftover Cancel button.

### Under the hood
- 30 automatic checks run on every build: 13 drive the real viewer in a browser (taps, double-taps, press-and-hold, two-finger scroll, pinch, trackpad mode, Mac shortcuts, stuck-key release) and 17 cover updates, wake-up packets, screen sizes, weak-connection handling and PC health.
- Not included: the PC's temperature. Windows only gives it to programs with admin rights, and Ghost deliberately runs without them.

## 1.2.0 (2026-12-11)
Ghost now keeps itself up to date, and gets a little better every week.

### New
- **Ghost updates itself on Windows.** Every few hours it checks GitHub for a newer Ghost. It downloads it in the background, checks the file's fingerprint (SHA-256) so a damaged or swapped file is never installed, and installs it quietly once nobody has been connected for a few minutes. Ghost restarts in the tray by itself and your devices reconnect on their own. A notification says when it's done.
- **Updates** in the Ghost window on the PC: see whether Ghost is up to date, **Check now**, **Update now** and **What's new**. Turn off **Update Ghost by itself** if you'd rather click Update now yourself. The tray menu offers **Update to Ghost X now** too.
- **Update the PC from your iPhone or Mac.** When an update is waiting, the viewer says so when you connect, with an **Update now** button (also in the status menu). Your device waits while the PC restarts, then reconnects by itself.
- The one-file viewer and the phone apps tell you when the PC runs a newer Ghost than they do.
- On a Mac or Linux PC, Ghost tells you when a new version is out and opens the download page.
- **Weekly improvements.** Once a week, Claude picks one small improvement from Ghost's list, makes and tests it, and opens a pull request on GitHub. Merge it and the new version builds, publishes and installs itself. See `docs/SELF-IMPROVE.md` and the idea list in `docs/IMPROVEMENTS.md` (add your own ideas there).

### Changed
- Releases are made by themselves when a new version number reaches `main`, and the finished files go straight onto the release instead of GitHub's small Actions storage, which had filled up and blocked releases. A release is published only once every file is on it.
- Every build now runs Ghost's checks and tests first.

## 1.1.0 (2026-12-08)
NeonJump is now **Ghost**: a new name, a new green-on-black "digital rain" look, and it works much like Jump Desktop. The PC app, the viewer and the phone apps were rebuilt from the ground up. Installing Ghost on a PC replaces NeonJump and keeps its PC name and PIN.

### New
- A list of your computers, each with a live status (Ready, In use, Paused, Offline) and a picture of its screen from last time, with favorites and search.
- A clear "Connecting" screen that shows each step. If something fails, it says why in plain words, with **Try again** and **Edit computer** buttons.
- Touch gestures like Jump Desktop: tap, double-tap, tap-and-drag, hold or two-finger tap to right-click, two-finger scroll that keeps gliding, pinch to zoom, three-finger tap for the keyboard, and a Touch or Trackpad mode.
- A toolbar that tucks away: keyboard, mouse mode, Windows shortcuts, clipboard, send files (they land in Downloads › Ghost), picture quality and sound, monitors, full screen and disconnect.
- On phones, a row of PC keys (Esc, Tab, Ctrl, Alt, Shift, Win, arrows, F1 to F12) with sticky and locked Ctrl, Alt and Shift. Mac shortcuts (⌘C, ⌘V, ⌘Z, ⌘← and ⌘→, ⌥⌫ and more) are translated for Windows.
- Reconnects by itself after Wi-Fi drops or sleep. If sharing is paused on the PC, your device waits and picks up again as soon as it's resumed.
- A new Ghost window on the PC: two-step setup, a big status panel, who's connected (with a Disconnect button), addresses with Copy and QR code, Tailscale help with an optional `https://` secure link, and settings.
- The viewer as a single file (`Ghost-Viewer-<version>.html`) that works when opened straight from a Mac or PC, with no address to remember. It's also what the phone apps run.
- New Windows installer: per-user (no admin prompt), black and green, replaces NeonJump, and starts Ghost again when it's done.

### Fixed
- The iPhone viewer had no pinch zoom and only basic touch, some taps didn't register, and double-taps didn't count as double-clicks on Windows.
- Fast mouse movement could pile up and make the PC lag behind your hand, and a late movement could nudge the pointer right after a click. Late movements are now skipped.
- The picture started blurry and was capped at 4 Mbps. It now starts sharp and can go higher. Sound no longer waits for the picture, which cut delay.
- Sideways scrolling didn't work.
- Letters typed on a phone were sent as text, so shortcuts like Ctrl+C didn't work. They're now sent as real keys.
- The PIN was saved on the PC in plain text. It's now stored as a salted hash, and NeonJump's copy is deleted.
- The PC hid its real network addresses from the connection set-up (a Chrome privacy feature), which made connections over Tailscale unreliable.
- A short network hiccup wasn't noticed, so the picture could freeze instead of reconnecting. Both sides now check on each other, and the PC lets go of held keys and buttons if a device goes quiet.
- Mac: clicking Ghost in the Dock after closing its window opens it again, and **Start Ghost when you sign in** works on a Mac too.

### Changed
- The "Machine ID" is gone: the address and PIN are enough. Devices still on the old NeonJump page are told to reload it.
- The phone apps are new apps (`com.ghost.mobile`), with the ghost icon and a black start screen.
- `npm run build:win` now makes the Ghost installer in one step on Windows, Mac or Linux (it needs NSIS). The Android app is named `Ghost-<version>-Android.apk`, and the one-file viewer is built and published with every release.
- Automatic builds still check every push and pull request, but keep the finished files only for releases and for builds started by hand (for 3 days), and the secret scan no longer stores a report file. Keeping every file from every build had filled GitHub's storage, which stopped the builds.

## After 1.0.4 (NeonJump, never released on its own)
These changes were made to NeonJump on GitHub after 1.0.4. Ghost 1.1.0 replaces that code: it includes these fixes, or does the same in its own way, except where Ghost works differently (for example, it has no Machine ID).

### Fixed
- The PC's connection service no longer stops when a device sends it a broken message.
- If another program is already using port 3000, NeonJump now says so and closes, instead of getting stuck at start-up or opening that program's page.
- Switching monitors while sharing no longer cuts the PC's sound.
- In a web browser, Send Clipboard now asks you to paste the text to send, instead of always failing.
- 'Start at login' is hidden on Linux and 'Share automatically' on Mac and Linux, where they did nothing.
- Mac: clicking NeonJump in the Dock after closing its window opens it again.
- The phone apps now have the NeonJump icon and start screen instead of Capacitor's.
- The optional hand-made Windows installer (`npm run build:win:nsis`) now also builds on Windows.

### Changed
- Automatic builds use current tools (Node.js 24), run for pull requests, install the exact locked versions of everything, and run with read-only access except when publishing a release. A release now stops if its tag doesn't match the version number.
- The secret scan is described accurately: it checks every push and pull request and flags any key it finds, but it can't stop an upload.
- GitHub's Dependabot now checks the desktop and phone apps' parts once a week and suggests fixes and minor updates as pull requests to review (at most two open at a time for each app). Big version jumps, such as a new Electron, are left out because they need testing on real devices. Nothing is updated until a pull request is merged.
- The desktop app now opens its own page at 127.0.0.1 instead of localhost, so another program on the PC can't stand in for it. Because of this, the Connect tab forgets the saved PC address, Machine ID and 'Use Cmd as Ctrl' choice once: enter them again after updating.

### Documentation
- New Android install steps, with a note that the Android download is a test build (uninstall it before installing a newer one). Both Mac download files are named, with how to open the unsigned Mac app.
- iPhone steps now say where to get the files and include CocoaPods and Developer Mode.
- New Linux install steps for the `.deb` and the `.AppImage`, including the extra step Ubuntu 24.04 and later need when NeonJump closes straight away. Controlling a Linux PC needs an X11 session: Ubuntu 24.04 and earlier offer one at sign-in, but the standard desktop on Ubuntu 25.10 and later doesn't, so there a Linux PC can connect to other PCs but can't be controlled.
- iPhone steps now tell you to set your own Bundle Identifier in Xcode, because the built-in one can only belong to one Apple account and Xcode refuses it once someone else has it.
- The Tailscale step says to restart NeonJump to see the new address.
- Build steps list what the iPhone and Android builds need, and the release steps list the version files to update first.
- SECURITY.md has a private fallback if the "Report a vulnerability" button isn't shown.
- The README, setup guide and SECURITY.md now say plainly that on the home-Wi-Fi address the Machine ID and PIN are sent unencrypted, and recommend the Tailscale address on any network you don't fully trust.
- New "Known limitations" section in the README: the PC app is still built on Electron 32, which no longer gets security fixes. Moving to a current version is planned once it can be tested on real devices.
- The README no longer sends phone users to the web-browser page, which on a phone can only watch and tap. Phones should use the NeonJump app; the browser page is for computers.

## 1.0.4 (2026-12-03)
First public release on GitHub. No changes to how the app works.
- Added LICENSE (MIT), CHANGELOG, VERSION and SECURITY.md
- README now has Download and Install sections
- Version numbers made consistent across every file (some still said 1.0.1)
- Added an automatic secret scan (gitleaks) to every GitHub build
- Expanded .gitignore so common key, log and backup files are left out of uploads by default

## 1.0.3
- Last private build before the GitHub move.
