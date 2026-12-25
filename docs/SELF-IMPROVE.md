# How Ghost improves itself

Once a week a Claude session wakes up on its own, reads this file, **rethinks the whole
project**, makes it better, and opens one pull request. Jake reads it and clicks
**Merge** if he likes it (or closes it if he doesn't). Merging is the only step that
needs a person:

1. The improvement's pull request raises the version number (for example 2.0.0 → 2.1.0).
2. Once merged, GitHub builds Ghost for every platform and publishes the release by itself.
3. Ghost on the PC notices the new release within a few hours, downloads it, checks it,
   and installs it when nobody is connected. Devices reconnect by themselves.

## Rules for the improving session

**Look at everything, then choose.** Go through design, code, speed, looks and everyday use, and check the
scorecard in [IMPROVEMENTS.md](IMPROVEMENTS.md). Every version should bring something you can see (looks) and
something that makes daily use nicer. Choose what you can finish and test well, in this order:

1. A bug from an open GitHub issue, or one you can show (with a failing check) in the code.
2. Something on the "Ideas" list in [IMPROVEMENTS.md](IMPROVEMENTS.md).
3. Reliability: reconnecting, freezes, stuck keys, error messages that don't say what to do.
4. Quality-of-life touches for controlling a Windows PC or a Mac from an iPhone or a Mac.
5. Tests for code that has none.

Rebuilding a part is fine when it makes Ghost measurably better; changing code for its own sake isn't.
If an idea is too big to test well, add it to the Ideas list with a plan and do a smaller step of it.

**Never:**
- weaken security: the PIN, its hashing, the wrong-PIN lockout, who may connect, or the
  updater's fingerprint (SHA-256) check;
- remove a feature or change how something works that Jake relies on, unless it's broken;
- add a service, tracking, or anything that sends data anywhere except GitHub for updates;
- change `.github/workflows/` release steps, `desktop/updater.js` install behaviour, or the
  installer's restart step without saying so at the top of the pull request in plain words
  (a mistake there could stop Ghost from coming back after an update);
- merge your own pull request, push to `main`, or create tags. Jake merges.

**Always:**
- Know where things are: Ghost for Windows and Linux is `native/` (Rust); the Mac app is `desktop/*.js` (Electron); the viewer in `desktop/public/` is shared by both. A change to how devices connect belongs in both hosts.
- For the native program: `cd native && cargo test`, then the whole app with
  `cd tests && GHOST_APP=../native/target/debug/ghost xvfb-run -a -s "-screen 0 1280x900x24" npm run e2e`.
- Run every check: `for f in desktop/*.js desktop/public/js/*.js desktop/dashboard/*.js desktop/engine/*.js tools/*.js; do node --check "$f"; done`
  and `node --test desktop/test/*.test.js`. Add a test for what you changed when you can.
  For the viewer (keys, touch, pinch): `cd tests && npm ci && npx playwright install chromium && npm test`.
  For the whole app: `cd tests && xvfb-run -a npm run e2e` (needs `npm ci` in `desktop` first). The build runs it on
  Windows, Mac and Linux with the finished program.
  The Windows build also installs Ghost for real and checks the update roll-back (`tools/smoke-windows.ps1`):
  if your change touches the installer or start-up, wait for that job on your pull request.
- When it changes what you see, look at it: take pictures of Ghost's window and the viewer (Mac size and
  iPhone size) with Playwright. `tests/viewer/` shows how to open both without a real PC.
- Raise the version number everywhere: `VERSION`, `desktop/package.json` and `mobile/package.json`
  (`npm version X.Y.Z --no-git-tag-version`), `VERSION` in `desktop/public/js/core.js`,
  `version` in `native/Cargo.toml` (then `cargo check`, which updates `Cargo.lock`), the README badge and the SETUP-GUIDE title. Then run `node tools/build-viewer.js` and commit
  `mobile/www/index.html` too.
- Add a `## X.Y.Z` section at the top of `CHANGELOG.md`, written for a non-technical reader.
- Move what you did from "Ideas" to "Done" in `IMPROVEMENTS.md`, with the date and version, and update the scorecard.
- Write the pull request for a layperson: what changed, why it helps, how it was tested,
  and anything Jake should try after it installs.
- If another improvement pull request is still open and unmerged, don't open a second one.
  Improve that one only if Jake asked for changes in it; otherwise stop and say so.
