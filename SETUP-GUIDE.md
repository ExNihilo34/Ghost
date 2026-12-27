# Ghost 3.10.0: setup guide

Ghost lets you see and use your Windows PC (or a Mac) from your iPhone, Android phone or another computer, at home or away. It works much like Jump Desktop (a list of your computers, touch gestures, a toolbar, keyboard keys, clipboard and file sending). It was called NeonJump until 1.0.4.

Setting it up takes about 10 minutes. The files are on the [Releases page](../../releases/latest).

---

## 1. Install Ghost on the PC (3 minutes)

1. On the PC, double-click **Ghost-Setup-3.10.0.exe**.
2. If Windows shows **"Windows protected your PC"**, click **More info**, then **Run anyway**. This appears because Ghost isn't signed with a paid certificate. It doesn't mean anything is wrong.
3. Click **Install**. If NeonJump is on the PC, it's closed and removed for you, and Ghost keeps your PC name and PIN.
4. If Windows asks whether Ghost may use networks, click **Allow**. Your other devices can't reach the PC without this.
5. Ghost opens. The first time, it asks you to:
   - **Name this PC**, for example *Office PC*. Your devices show this name.
   - **Choose a PIN** of at least 6 characters. Avoid easy ones like 123456, and don't reuse an important password. Anyone with your PIN and the PC's address can control it.

You can close the Ghost window. Ghost keeps running and shows a **ghost icon by the clock** (you may need to click the small **^** arrow to see it):

| Icon | Meaning |
|---|---|
| Green ghost | Sharing: your devices can connect |
| Bright ghost with a dot | A device is connected right now |
| Grey ghost | Sharing is paused: nobody can connect |

Right-click the icon to pause sharing, disconnect a device, release stuck keys, or quit.

The PC has to be **on and signed in to Windows**. Ghost keeps it from going to sleep while sharing is on.

### Is the computer you want to control a Mac?

1. Download **Ghost-3.10.0-arm64.dmg** (Macs with an Apple chip: M1 or newer) or **Ghost-3.10.0.dmg** (Intel), open it and drag Ghost to **Applications**. It needs macOS 12 or newer.
2. Open Ghost. If macOS refuses, go to **System Settings › Privacy & Security** and click **Open Anyway**.
3. macOS needs your OK twice before Ghost can work: once to **show the screen**, once to **press keys and move the pointer**. Ghost's window shows the exact steps for your version of macOS and has an **Open System Settings** button. When both say *allowed*, click **Restart Ghost**.
4. Name the Mac and choose a PIN, as above.

If you can see the Mac but your taps do nothing, the second OK is missing. After Ghost is updated on a Mac, macOS can ask for both again: remove Ghost from the list with **−** and add it again.

---

## 2. Connect from your Mac (2 minutes)

1. In Ghost on the PC, look under **Connect from your devices** and copy the address, for example `http://192.168.1.20:3000`.
2. On the Mac, open **Safari** or **Chrome** and go to that address.
3. Click your PC, type your PIN, and leave **Remember on this device** on (only on devices that are yours alone).

**Using it**

- Your mouse, trackpad and keyboard work as usual.
- Mac shortcuts are translated for Windows: **⌘C, ⌘V, ⌘X, ⌘Z, ⌘A** become Ctrl shortcuts, **⌘← / ⌘→** go to the start and end of a line, and **⌥⌫** deletes a word. (Controlling a Mac from a Windows PC works the other way round: your Ctrl shortcuts become ⌘.)
- Move the pointer to the **top edge** to show the toolbar. It has Windows shortcuts (Start menu, Task Manager and more), clipboard, sending files, picture quality and sound, full screen, and disconnect.
- Copy on the PC, and paste on the Mac (and the other way round).

**Another way:** double-click **Ghost-Viewer-3.10.0.html** on the Mac. It's the same viewer in a single file, so you don't need to remember the address. Click **Add computer** and type the address once.

> **Home Wi-Fi only:** on an address like `http://192.168.1.20:3000`, your PIN and the set-up of each connection are sent **unencrypted**. Anyone who can watch or tamper with that network could capture them and take control of the PC. Only use it on Wi-Fi you trust. The Tailscale address from step 5 encrypts everything, so you can use it at home too.

---

## 3. Connect from your iPhone (3 minutes)

1. Open **Safari** and go to the address from step 2.
2. Tap the **Share** button, then **Add to Home Screen**. Ghost now has its own icon and opens full screen, like an app.
3. Open Ghost from the home screen, tap your PC, and type your PIN.

**Gestures** (like Jump Desktop):

| Do this | To |
|---|---|
| Tap | Click |
| Double-tap | Double-click |
| Tap, then tap again and drag | Drag (select text, move windows) |
| Touch and hold | Right-click |
| Two-finger tap | Right-click |
| Two-finger drag | Scroll |
| Pinch | Zoom in and out (then drag with one finger to look around) |
| Three-finger tap | Show or hide the keyboard |

**The toolbar:** tap the small tab at the top of the screen to show it.

- **Keyboard**: opens the iPhone keyboard plus a row of PC keys (Esc, Tab, Ctrl, Alt, Shift, Win, arrows, F1 to F12). Tap Ctrl once for one shortcut, or twice to keep it held.
- **Hand / trackpad**: switches between **Touch** (tap exactly where you want to click) and **Trackpad** (drag anywhere to move a pointer, like a laptop trackpad).
- **⌘**: Windows shortcuts such as Start menu, Switch apps, Task Manager and Lock.
- **Clipboard**: copy text from the PC to your iPhone, or send text to the PC.
- **Files**: send photos or files to the PC (they land in **Downloads › Ghost**), get files from it, paste a picture, or save a picture of the screen.
- **Sliders**: picture quality (Auto, Sharp, Smooth, Data saver) and sound.
- **Power**: disconnect.

Turn the iPhone sideways for a bigger picture.

Prefer a real app? You can build one with Xcode on a Mac: see **Build it yourself → iPhone app** in the [README](README.md). It works the same way.

---

## 4. Connect from an Android phone (3 minutes)

1. On the phone, open the Ghost **Releases** page on GitHub, download **Ghost-3.10.0-Android.apk**, and tap it.
2. If Android says your browser isn't allowed to install unknown apps, tap **Settings**, turn on **Allow from this source**, and go back.
3. If Google Play Protect warns about the app, tap **More details**, then **Install anyway**. It warns because the app doesn't come from the Play Store.
4. Open Ghost, tap **Add computer**, type the PC's address from step 2, then tap your PC and type your PIN. The gestures and toolbar are the same as on the iPhone.

This is a test build, signed with a temporary key. If a newer version won't install over the old one, uninstall Ghost first, then install the new file. (Chrome's **Add to Home screen** on the PC's address works too, with no download.)

---

## 5. Use it away from home (5 minutes, once)

At home, your devices find the PC over your Wi-Fi. Away from home, use **Tailscale**, a free app that links your own devices privately. No router settings needed.

1. Install **Tailscale** on the PC, the phone and the Mac, from [tailscale.com/download](https://tailscale.com/download) or the App Store.
2. Sign in with the **same account** on all of them.
3. In Ghost on the PC, a new address appears marked **Anywhere · Tailscale**, within a minute. It starts with `http://100.`.
4. On the phone and the Mac, add that address in Ghost: **Add computer** (the + button), paste the address, save. It works on any Wi-Fi or on mobile data, as long as Tailscale is on.

**Optional: secure link.** In Ghost on the PC, the Tailscale card offers **Turn on secure link**. It gives an `https://` address that only your Tailscale devices can open. With it, the clipboard syncs by itself and your iPhone screen stays on while connected. Tailscale may ask you to turn on HTTPS once, in a page it opens.

---

## Updates

Ghost on a Windows PC updates itself: it checks for a new version every few hours and installs it while nobody is connected. If you're connected when an update is waiting, the viewer offers **Update now**; your device reconnects by itself about a minute later. You can see and control this in the Ghost window under **Settings › Updates**. The one-file viewer and the phone apps don't update themselves: download the new ones from the Releases page when you like.

If a new version ever fails to start after an update, Ghost puts the previous version back by itself within about a minute and a half, and skips the bad one.

## Handy extras

- **Control another computer from this PC.** Ghost's window › **Control another computer** opens a list of your computers. Choose **Add a computer**, type the address Ghost shows on the other one, and its PIN. Move the mouse to the top edge in full screen (**Ctrl+Alt+Enter**) to bring back the bar. Text too small? **Ctrl+Alt+plus** looks closer, **Ctrl+Alt+0** shows everything again. Windows and Linux; on a Mac use the browser.
- **Files, both ways.** The files button in the toolbar sends files to the PC (they land in Downloads › Ghost) or gets files from it: a normal "Open" window appears on the PC, you pick the files there through the live picture, and they download to your device.
- **Make the PC's screen fit your device.** Toolbar › picture button › **Screen size on the PC…** › **Fit this phone or tablet** (or pick a size). Turn on **Fit every time I connect** to have it done by itself. Ghost puts the PC's screen back to normal when you disconnect. Windows PCs only.
- **Connect when Ghost opens.** Computers screen › **⋯** on a computer › **Connect when Ghost opens**. Ghost then goes straight to it, unless someone else is using it.
- **Switch computers in one tap.** While connected, tap the computer's name in the bar at the top › **Switch to …**. If that computer is off, you stay where you are.
- **Save a picture of the screen.** Files button › **Save a picture of the screen**.
- **Paste a picture.** Copy a picture or take a screenshot on your device, then press **⌘V** (or **Ctrl+V**) to paste it on the PC. On a phone: files button › **Paste a picture**.
- **PC health.** Tap the PC's name (or the dot) in the toolbar: you see the delay as a live line, how busy its processor and memory are, free disk space and how long it has been on.
- **Zoom is remembered** on phones and tablets, separately for each PC.
- **Weak connection?** On the Automatic picture setting, Ghost lowers the frame rate first and keeps text sharp, then speeds up again when the connection recovers.
- **Waking a sleeping PC.** A sleeping PC can only be woken from inside your home network. If you have a second PC running Ghost there, connect to it, tap its name in the toolbar, and choose **Wake** for the sleeping one. Otherwise, in the computer list, open a PC's menu › **How to wake it** for its network card address to use with a Wake-on-LAN app or your router. Simplest of all: leave **Keep this PC awake** on.

## If you used NeonJump before

- The installer removes NeonJump. Ghost keeps your PC name and PIN, so you don't have to set anything again.
- Your devices use the **same address** as before. Your saved computers carry over in the browser.
- On the iPhone, delete the old **NeonJump** home-screen icon and add Ghost again (step 3), to get the new name and icon. The Ghost phone apps are new apps: uninstall the NeonJump app when Ghost works.
- If an old page says *"This PC now runs Ghost… Reload this page"*, reload it.
- Windows may ask once more whether Ghost may use networks. Click **Allow**.

---

## If something doesn't work

| What you see | What to do |
|---|---|
| **Can't reach** your PC | Check the PC is on and the ghost icon is by the clock. Away from home, check Tailscale is on, on both devices. |
| **Sharing is paused** | On the PC, open Ghost and click **Resume sharing**. Your device reconnects by itself. |
| You see a Mac, but **taps do nothing** | macOS hasn't allowed Ghost to control it. Open Ghost on the Mac and follow the steps at the top of its window. |
| **Wrong PIN** | After 5 wrong tries, that device waits 15 minutes. |
| A key or mouse button seems stuck | Right-click the ghost icon › **Release stuck keys and mouse**. On your device: tap the dot at the left of the toolbar › **Release stuck keys and mouse**. |
| **In use** on your computer list | Another device is connected. Connect anyway to take over. |
| The picture is blurry | Sliders › **Sharp**. On a slow connection, **Data saver**. |
| No sound | Sliders › turn on **Sound from the PC**. On the PC, Ghost's **Share this PC's sound** setting must be on too. On a Mac that setting starts off (it needs macOS 14.2 or newer): switch it on in Ghost's window on the Mac, choose **Allow** when macOS asks, then reconnect. If macOS doesn't ask, switch Ghost on under System Settings › Privacy & Security › **Screen & System Audio Recording** and restart Ghost. |
| A window ignores clicks and typing | It's running as administrator (Task Manager is one). Windows keeps those away from normal apps: use it at the PC. |

---

## What Ghost can't do (yet)

- **The Windows sign-in or lock screen, Ctrl+Alt+Del, and admin ("Do you want to allow…") prompts** can't be seen or controlled. Windows hides these from normal apps. If you lock the PC remotely, someone has to unlock it at the PC.
- It can't **wake a sleeping PC by itself from your phone**: that needs another awake device on your home network (see Handy extras). Ghost keeps the PC awake while sharing is on.
- The PC's **temperature** isn't shown: Windows only gives it to programs with admin rights.
- **One device at a time.** A second device takes over, and the first is told.
- On the iPhone over a plain `http://` address, copying from the PC needs one tap (**Copy here**), and the screen may dim after a while. The secure link (step 5) fixes both.
