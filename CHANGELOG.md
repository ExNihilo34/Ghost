# Changelog

All notable changes to Ghost (called NeonJump until 1.0.4). Versions follow MAJOR.MINOR.FIX.

## 3.10.0 (2026-12-27)
A wide PC screen on a small device.

### New
- **Fill the screen.** A wide monitor on an upright iPhone was a thin band across the middle, about a fifth of the screen. A new button in the bar fills the screen with the picture in one tap; drag with one finger to look around, and tap the button again to see everything. It only shows when it would help.
- **On a Mac or PC browser**, the size button now goes from fit to fill to actual size. Filled, the view follows the mouse to the part that doesn't fit.

### Nicer
- **The list of computers on a phone** shows each picture in the real shape of that computer's screen, whole, in place of a cut-off middle. A wide screen gets a low card, so more computers fit on one screen.
- **When a computer can't be reached**, Try again is one wide button on a phone, with Close and Edit computer side by side below it.
- **The bar keeps every button on screen** on narrow phones, also with two monitors and the new button. On the smallest phones the buttons move closer together.

### Behind the scenes
- Ghost's own tests no longer write into the real Ghost log folder of the computer they run on.
- Five new checks for all of the above in a real browser.

## 3.9.3 (2026-12-25)
A PC whose monitors went dark shows its picture again.

### Fixed
- **A black or frozen picture on Windows.** When the PC's monitors had switched themselves off, a connected device got a black picture. Ghost now switches the monitors on when a device connects or changes screens, and never sends the empty first picture Windows hands out.
- The log says for each screen why the older way of reading it is used, not only the first time.

## 3.9.2 (2026-12-24)
Ghost can't freeze itself any more.

### Fixed
- **A rare freeze.** When an update check ended at the very moment Ghost's window or its icon by the clock asked for news, both could wait for each other forever, and the computer was out of reach until Ghost was restarted. This was possible from 3.0.0 to 3.9.1. (Ghost 2 is not affected.)
- A stretched line in the viewer's keyboard menu.

## 3.9.1 (2026-12-24)
Updating and going back are surer.

### Fixed
- **Updating on Windows:** the installer now checks that Ghost and its window are both closed before it replaces them. What was still running could keep the old files in use.

### Behind the scenes
- The check on real Windows also goes back to the published Ghost 2.0.0 and updates from it, and compares name, PIN and choices.

## 3.9.0 (2026-12-24)
Lighter after a visit, and every shortcut in one place.

### New
- In Ghost's own viewer, the keyboard menu lists the window's own shortcuts (full screen, look closer, the bar), and each one can be clicked.

### Better
- On Linux, Ghost gives the memory for its pictures back once a device leaves. After eight visits it used 41 MB instead of 205 MB.

## 3.8.0 (2026-12-24)
Ghost tells you what changed after an update.

### New
- **What changed.** Ghost updates quietly, so its window now shows a short list of what is new since the version you had, until you press **Got it**. Several updates in a row add up.
- A native Mac program is in the source, written but not tried by a person yet. The Mac app you download is still the one from before, brought up to date.

### Fixed
- Look closer: one swipe on a trackpad no longer jumps all the way in or out, and AltGr letters on European keyboards reach the other computer.

## 3.7.0 (2026-12-24)
Read small text on a big screen from a small window.

### New
- **Look closer.** In Ghost's own viewer, Ctrl+Alt+plus makes the picture larger in steps, up to four times. Move the mouse to look around; clicks land where you see them. Ctrl+Alt+minus goes back a step and Ctrl+Alt+0 shows everything again. Ctrl+Alt with the mouse wheel and the display menu do the same, and the bar shows how close you are.

### Better
- "Actual size" also slides along with the mouse without a jump at the edges.

## 3.6.0 (2026-12-24)
Safer in rare moments, and saved files are one click away.

### New
- When a file or a picture of the screen is saved on this computer, the note has a **Show folder** button.

### Fixed
- **A changed PIN counts at once.** A device that was already waiting to be checked could still get in with the old PIN during the second it was changed. Now it is asked for the new one.
- **Damaged settings are never thrown away.** If neither the settings nor their spare copy can be read, Ghost starts afresh and keeps the old files beside the new ones. If another program holds the file for a moment, Ghost waits for it.
- On Windows, a folder picked by accident among files is skipped quietly, as on other systems.
- File names such as "con .txt", which Windows can't store, get another name.

## 3.5.0 (2026-12-24)
Wake a sleeping computer from the list.

### New
- **Wake:** a sleeping computer that Ghost has connected to before has a Wake button on its picture. Ghost sends the wake-up signal, sends it again every ten seconds, and connects by itself as soon as the computer answers. After two and a half minutes it says that it didn't work and what to check.

### Good to know
- This works on the same home network, for computers with waking over the network switched on (on a Mac: "Wake for network access"). The signal doesn't travel through Tailscale.

## 3.4.0 (2026-12-24)
Ghost's windows use the whole of a wide screen.

### Better
- **Connecting and the settings stand side by side** when Ghost's window is about 1540 points wide or more. No tabs, nothing hidden. Smaller windows keep their two tabs.
- **Bigger pictures of your computers** in the viewer's list on a wide window, and sharper ones: the last picture of each is now kept at nearly twice the size.

## 3.3.0 (2026-12-24)
A smoother picture on big screens, and sharper text.

### Better
- **Smoother on wide screens.** Ghost now makes the next picture while the last one is still being packed. On one test machine with a 3440 × 1440 screen, scrolling went from about 21 to 25 pictures a second. A click shows after about 0.07 s; Ghost 2 took 0.14 s there.
- **Still text gets really sharp.** Once the screen stands still, Ghost sends the fine detail in up to three steps. Before, small text could stay slightly soft after a big change.
- **"Smooth" is made for video now:** it packs moving pictures more than twice as fast. The other settings stay best for text and scrolling.
- **The menu of the connection says how it is doing in plain words,** and offers Data saver when the connection is slow.

### For people who build Ghost
- Building needs NASM now. Without it the video part was silently built several times slower; now the build stops and says so.

## 3.2.0 (2026-12-24)
Full screen now really means the other computer.

### New
- **The Windows key and Alt+Tab go over too** while you control a computer in full screen on Windows, just like Alt+F4 and Ctrl+Esc. Ctrl+Alt+Enter leaves full screen, and Ctrl+Alt+Del always stays with the computer you sit at. A short note says so each time.
- **Connect when this opens:** choose it in a computer's menu, and Ghost goes straight to it when it's ready and nobody else is using it. Your choice from Ghost 2 comes along.
- Ghost's windows open as large as you left them.
- While Ghost connects, the last picture of that computer shows faintly behind the rain, so you can see at once which one it is.

## 3.1.0 (2026-12-24)
Control another computer from Ghost's own window on Windows and Linux, without a browser.

### New
- **Control another computer** is back in Ghost's window, now as a native one. Your computers stand side by side, each with the last picture of its screen and whether it is ready, in use, paused or off.
- **Your list comes along.** Computers you added in Ghost 2, their remembered PINs and your viewer settings are brought over the first time you open it. (What you saved in a browser stays in that browser.) On Windows, remembered PINs are locked with your Windows account.
- **Every key goes over,** also Tab, Esc and most shortcuts. Two stay here: Ctrl+Alt+Enter for full screen, and Ctrl+Alt+M to use the bar above the picture with only the keyboard.
- When the other computer stops answering, the bar says so after three seconds instead of the picture just standing still.
- Drop files on the picture to send them; copy and paste text and pictures both ways; save a picture of the screen; change its screen size; switch screens or computers; wake a computer that sleeps.

### Good to know
- The other computer's sound plays on Windows, not yet on Linux.
- The Windows key and Alt+Tab still belong to the computer you sit at; the keyboard menu sends them. (Changed in 3.2.0.)

## 3.0.0 (2026-12-24)
Ghost for Windows and Linux is now one small native program. There is no web browser inside it any more: its window, its picture and its connection are Ghost's own. Your PIN, name and settings carry over, and your devices connect exactly as before.

### New
- **A new window.** How this PC is doing, and what you can do about it, stays in a panel on the left; how to connect and the settings are on the right. The rain, the green and the ghost are still there. It opens at once, stays sharp at every size, and can be used with only a keyboard or a screen reader.
- **Closing the window really closes it.** Ghost itself keeps running by the clock and no longer carries a hidden window around.
- A waiting update shows first in the settings, long PC names get smaller letters instead of being cut off, and "no network" has its own message.

### Smaller and lighter
- The Windows installer is about 9 MB (it was 104 MB), and the installed program is one file.
- While it waits for a device it uses about 11 MB of memory instead of 213 MB, and it is ready in a hundredth of a second (measured on one Linux machine).
- One program of a few parts takes the place of Electron, Chromium and Node.js, so there are far fewer things that need security updates.

### Changed
- The picture is always sent as H.264, made by the processor. Every phone, tablet and browser Ghost supports can show it.
- **Linux:** the `.deb` stays; a `.tar.gz` that needs no installing takes the place of the `.AppImage`. The two lines for Ubuntu's sandbox are no longer needed.
- "Control another computer" isn't in this window yet (it came back in 3.1.0). Until it is, open the other computer's address in your browser.

### Not changed
- The Mac app is still the Electron one, and so are the pages your phone and MacBook open. Those run inside a browser and have to stay web pages.

## 2.0.0 (2026-12-22)
Ghost rebuilt from the ground up: the same app and settings, with new insides, proper Mac support and a long list of fixes. Your PIN, name and computer list carry over.

### Controlling a Mac
- **Ghost now tells you when macOS is blocking your taps.** Until you allow it, macOS silently ignores every click and key from Ghost. Your iPhone now says so with the exact steps, and Ghost's window on the Mac shows them too, with a button to the right settings page (its name depends on the macOS version) and one to restart Ghost.
- **Mac keys and shortcuts.** Paste is ⌘V, the key row on the iPhone shows ⌘ ⌥ ⌃ ⇧, and the shortcuts menu has Spotlight, Mission Control, Force quit and more. The ⌘ key itself never worked on a Mac before; it does now.
- **Your own shortcuts work everywhere:** ⌘C from a Mac on a PC, Ctrl+C from a PC on a Mac, and the same for moving by word or line.
- **Double-clicks work.** macOS wants to be told which click in a row it's getting, and Ghost never said, so a double-click didn't open anything. Triple-clicks and dragging after a double-click work too.
- Ghost now finds Tailscale on a Mac properly. Before, asking it could open Tailscale's own window instead.
- After a restart of the Mac, Ghost starts quietly in the menu bar.
- If a Mac hasn't allowed Ghost to record its screen, your device says so within seconds, with what to do. Before, it kept trying forever.

### New
- **Hear your Mac** (macOS 14.2 or newer). Switch on **Share this Mac's sound** in Ghost's window on the Mac and choose **Allow** when macOS asks. (It may ask again after an update; the next time you open Ghost's window there.) Until now only Windows PCs could share their sound.
- **Paste a picture.** Copy a picture or take a screenshot, then press ⌘V or Ctrl+V to paste it on the other computer. On the iPhone: files button › **Paste a picture**. Copied files can be sent the same way.
- **Fit every time I connect** (Windows): the PC's screen can take your device's shape by itself each time, and goes back when you leave.
- **Connect when Ghost opens.** In a computer's ⋯ menu: Ghost goes straight to it when you open the app, if it's ready and nobody else is using it.
- **Save a picture of the screen,** in full size, from the files button. On an iPhone with the secure link it opens the share sheet, so it can go straight into Photos.
- **Switch computers in one tap.** While connected, tap the computer's name at the top: **Switch to Mac mini** goes straight there. If that one is off, you stay where you are.
- **Last connected:** Ghost's window lists the last five devices that connected, when, and for how long.
- **A live delay graph** in the status menu, and all figures there now update while it's open.
- **Lock the PC or Mac** now asks first, because Ghost can't unlock it again.

### Fixed
- Pressing Enter didn't submit the PIN or the "Add a computer" form.
- The first click right after connecting was sometimes lost.
- Scrolling sideways went the wrong way.
- The first movement of a very quick drag could get lost.
- Accents, emoji and some signs came out wrong when typed from a phone. On Windows and Linux they now arrive exactly as typed, and your clipboard is put back afterwards.
- ⌘+click and ⌥+click from a Mac didn't reach the PC as Ctrl+click and Alt+click.
- Full screen and the clipboard didn't work in Ghost's own viewer window.
- Displays were numbered one too high.
- The "Reconnecting" message had a stray word ("null") in it.
- On a phone held sideways, the computers' names were below the edge of the screen. The tiles are smaller there now.
- On a phone, the list view and the "Couldn't connect" screen didn't fit.
- Screen readers now get a name for every button and menu.
- If the picture stopped because the screen capture ended, Ghost now starts it again by itself.
- When a second device took over at just the wrong moment, both could lose the connection.
- An update that ran into a full disk could stop Ghost from looking for updates until its next start.
- If the installer can't finish an update, Ghost says so and waits for you, instead of showing "Installing" forever.
- A big file sent to a slow disk no longer fills up the memory, and a full disk is reported at once.

### Safer
- **Guessing the PIN is harder.** Sending many guesses at the same time, or hanging up before the answer, used to get extra tries. Every guess now waits its turn and counts.
- **A current Electron** (45, was 32), with years of security fixes in the parts that handle the picture.
- Updates are only installed when GitHub publishes a fingerprint for the file and it matches.
- Settings keep a spare copy, so a power cut can't make Ghost forget your PIN.
- **The safety net for updates now really works on Windows.** The installer couldn't set the old version aside when Ghost itself had started it (Windows doesn't move a folder that is in use), so a bad update might not have been undone. It now steps out of that folder first, and keeps trying for 15 seconds.

### Under the hood
- About 200 fewer building blocks inside the app (9 instead of 206). The download is about 23 MB bigger all the same, because the new Electron is. The web server, input and file code were rewritten as small parts with one job each.
- **The whole app is now tried from start to finish** on every build: a real Ghost shares a real screen, and a real viewer connects, clicks, types, copies, pastes and sends files.
- Macs now need macOS 12 or newer.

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
