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
- The app is not signed.
- Sending the sound of the computer with a shared screen works on Windows only.
