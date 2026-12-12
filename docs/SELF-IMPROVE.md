# How Ghost improves itself

Once a week a Claude session wakes up on its own, reads this file, makes **one small,
safe improvement** to Ghost, and opens a pull request. Jake reads it and clicks
**Merge** if he likes it (or closes it if he doesn't). Merging is the only step that
needs a person:

1. The improvement's pull request raises the version number (for example 1.2.0 → 1.2.1).
2. Once merged, GitHub builds Ghost for every platform and publishes the release by itself.
3. Ghost on the PC notices the new release within a few hours, downloads it, checks it,
   and installs it when nobody is connected. Devices reconnect by themselves.

## Rules for the improving session

**Pick one thing.** Choose the most useful item you can finish and test well, in this order:

1. A bug from an open GitHub issue, or one you can show (with a failing check) in the code.
2. Something on the "Ideas" list in [IMPROVEMENTS.md](IMPROVEMENTS.md).
3. Reliability: reconnecting, freezes, stuck keys, error messages that don't say what to do.
4. Small quality-of-life touches for controlling a Windows PC from an iPhone or a Mac.
5. Tests for code that has none.

Keep it small: about 300 changed lines at most. If an idea is bigger, add it to the Ideas list
with a plan and do a smaller step of it.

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
- Run every check: `for f in desktop/*.js desktop/public/js/*.js desktop/dashboard/*.js desktop/engine/*.js tools/*.js; do node --check "$f"; done`
  and `node --test desktop/test/*.test.js`. Add a test for what you changed when you can.
  For the viewer (keys, touch, pinch): `cd tests && npm ci && npx playwright install chromium && npm test`.
  The Windows build also installs Ghost for real and checks the update roll-back (`tools/smoke-windows.ps1`):
  if your change touches the installer or start-up, wait for that job on your pull request.
- When it changes what you see, try it: run Ghost in Electron under `xvfb-run` with
  `GHOST_PORT` set and look at the PC window and the viewer (Mac size and iPhone size)
  with Playwright.
- Raise the patch number everywhere: `VERSION`, `desktop/package.json` and `mobile/package.json`
  (`npm version X.Y.Z --no-git-tag-version`), `VERSION` in `desktop/public/js/core.js`,
  the README badge and the SETUP-GUIDE title. Then run `node tools/build-viewer.js` and commit
  `mobile/www/index.html` too.
- Add a `## X.Y.Z` section at the top of `CHANGELOG.md`, written for a non-technical reader.
- Move the item you did from "Ideas" to "Done" in `IMPROVEMENTS.md`, with the date and version.
- Write the pull request for a layperson: what changed, why it helps, how it was tested,
  and anything Jake should try after it installs.
- If another improvement pull request is still open and unmerged, don't open a second one.
  Improve that one only if Jake asked for changes in it; otherwise stop and say so.
