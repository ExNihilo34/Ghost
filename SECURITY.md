# Security

NeonJump lets another device see and control your PC, so treat its PIN like a password.

## Safe use
- Choose a PIN of at least 6 characters that you don't use anywhere else.
- Never port-forward port 3000 on your router. For use away from home, use [Tailscale](https://tailscale.com).
- On the home-Wi-Fi address (such as `192.168.1.20:3000`), the Machine ID, the PIN and the set-up of each connection are sent **unencrypted**. Anyone who can watch or tamper with that network could capture them and take control of the PC. Only use that address on a network you trust. For full protection, use the Tailscale address (starting with `100.`) even at home: Tailscale encrypts everything between your devices. Never connect over shared or public Wi-Fi without Tailscale.
- Only the NeonJump app on the PC itself can start sharing. Five wrong PINs lock a device out for 15 minutes.
- Quit NeonJump from the system tray when you don't need it.

## Reporting a problem
If you find a security issue, please report it privately through this repository's **Security** tab ("Report a vulnerability") instead of opening a public issue.

If that button isn't shown, open a GitHub issue that only asks for a private way to get in touch. Don't include any details of the problem in it; you'll get a reply with a private way to send them.
