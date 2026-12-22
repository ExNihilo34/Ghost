# Security

Ghost lets another device see and control your PC, so treat its PIN like a password.

## Safe use
- Choose a PIN of at least 6 characters that you don't use anywhere else. Ghost stores it on the PC only as a salted hash, never as plain text.
- Never port-forward port 3000 on your router. For use away from home, use [Tailscale](https://tailscale.com).
- On the home-Wi-Fi address (such as `http://192.168.1.20:3000`), the PIN and the set-up of each connection are sent **unencrypted**. Anyone who can watch or tamper with that network could capture them and take control of the PC. Only use that address on a network you trust. For full protection, use the Tailscale address (starting with `100.`) or Ghost's optional `https://` secure link, even at home: Tailscale encrypts everything between your devices. Never connect over shared or public Wi-Fi without Tailscale.
- Once connected, the picture, sound, mouse, keyboard, clipboard and files travel over an encrypted WebRTC connection, directly between your device and the PC.
- Only the Ghost app on the PC itself can turn sharing on. Five wrong PINs lock a device out for 15 minutes, and 25 wrong PINs from anywhere pause all new sign-ins for 5 minutes. Tries are checked one at a time, so sending many at once, or hanging up early, doesn't get anyone extra ones. One device can be connected at a time, and the PC shows a notification when one connects (unless you turn that off). Ghost's window lists the last five devices that connected, so a stranger would stand out; that list stays on the PC.
- Ghost only installs an update from its own GitHub releases, and only if the download matches the fingerprint (SHA-256) GitHub publishes for it.
- **Remember on this device** keeps the PIN in that device's browser or app. Only use it on devices that are yours alone.
- Quit Ghost from its icon by the clock when you don't need it, or pause sharing.

## Reporting a problem
If you find a security issue, please report it privately through this repository's **Security** tab ("Report a vulnerability") instead of opening a public issue.

If that button isn't shown, open a GitHub issue that only asks for a private way to get in touch. Don't include any details of the problem in it; you'll get a reply with a private way to send them.
