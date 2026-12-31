# The SoupJam app

SoupJam in a window of its own, with the VST3 helper built in. It is made with
Electron and shows the same page as `www.lucidsoup.com/soupjam`.

## Run it from the source

1. Build the helper (see `pluginhost/README.md`).
2. Run `cd app && npm install && npm start`.

## Make the installers

1. Run `sh scripts/pack-soupjam-helper.sh windows pluginhost/pluginhost.exe app/bundle`.
   Use `mac` or `linux` and `pluginhost/pluginhost` on the other systems.
2. Run `cd app && npm ci && npm run pack`. The result is in `app/dist`.
3. Run `node app/test/app.mjs` to test it.

A push to `main` makes them for all systems and puts them in the release
`soupjam-app`.

## How it works

- The app starts `pluginhost` with `--with-parent`, so the helper ends when the
  app ends. If a plug-in crashes the helper, the app starts it again.
- The port is always 17877 if it is free. The browser engine keeps songs and
  settings for each address, so the port must not change.
- `soupjam://join?room=CODE#k=KEY` opens an invite.
- The app is not signed. `soupjam/install-mac.sh` installs it on a Mac with one line, without the
  question that macOS asks about a program from a browser.
- The app updates itself. `main.js` is the installed part and only picks which copy
  of the rest to start: the page, the helper and `shell.js`. `update.js` looks for a
  newer copy in the release `soupjam-app` when the app starts, every ten
  minutes and when someone pushes **Update** (which also restarts into the same jam),
  checks its SHA-256 and keeps it in the user's data folder. A copy that does not
  start is marked bad and the installed one runs again.
- A change to `main.js` or a new Electron needs a new installer. When an update
  cannot run on the old installed part, raise `LOADER` in `main.js`; the app then
  asks for a fresh download.
- `node app/test/update.mjs` tests this. `SOUPJAM_UPDATE_URL=off` turns updates off.
- Sending the sound of the computer with a shared screen works on Windows, and
  on macOS 14.2 or later, where macOS asks first. `test/macsound.mjs` tests that on a Mac.
