# pluginhost

Your own CLAP and VST3 plugins, running on your machine, played in your browser.

```sh
cd pluginhost
make
./pluginhost
```

It prints an address. Open it. Pick a plugin, drop a sound on it, move the
knobs, hear the result, save a WAV.

It also serves SoupJam, the multiplayer jam in `../soupjam/`, so that SoupJam
can host your VST3 and CLAP instruments. With `--allow-control`, a SoupJam
collaborator that you choose can also move your mouse and type during a screen
share. See [Windows](#windows), [The site](#the-site-soupjam) and
[Remote control](#remote-control).

## The thing you cannot get around

**A browser cannot load a `.clap`, a `.vst3` or a `.component`.** Those are
native shared libraries. There is no browser API that will `dlopen` one, there
is no flag, and there is no clever way round it — the sandbox exists precisely
to stop a web page running native code off your disk. Anything claiming to run
your plugin collection *inside* a tab is either running something else
(a web-native plugin, which is not your plugin) or has a local program doing the
real work and is not telling you.

So this is the local program. It loads the plugin; the browser does the
listening and the knobs.

## Why it serves the page itself

The obvious design — a page on `www.lucidsoup.com` talking to a helper on
`127.0.0.1` — is the one that breaks, and it breaks worst on Safari:

- **Safari refuses it outright.** WebKit will not load an `http://` subresource
  into an `https://` document, deliberately departing from the spec's exemption
  for loopback addresses. The request dies as mixed content before it is sent.
- **Chrome 142 began asking permission.** Its new Local Network Access prompt
  gates a public site reaching `127.0.0.1`, replacing the old Private Network
  Access preflight.

Serve the page from the same program that answers the audio calls and all of
that simply does not arise: one origin, no mixed content, no permission prompt,
no CORS, and the same behaviour in Safari, Chrome and Firefox. `page.html` in
this folder *is* the page you get at `127.0.0.1`.

SoupJam can use both ways. Its page on `www.lucidsoup.com` can also connect to
the helper; see [Connecting from the website](#connecting-from-the-website).
Safari still needs the page that the helper serves.

## What it does

```
GET  /                     the page, with a fresh token baked into it
GET  /soupjam/ and others  the site files (see "The site")
GET  /api/health           what is loaded, and what this helper can do
GET  /api/plugins          everything the scan found
GET  /api/params?id=…      a plugin's ports and its parameters (&fresh=1: reload it first)
POST /api/render           audio in, audio out
     /api/control/*        remote control (see "Remote control")
POST /api/input            remote control input
GET  /api/hello            website only: is a helper here, is this site connected
POST /api/connect          website only: ask the owner to connect the site
POST /api/disconnect       end the connection of the website
```

Rendering is offline, not a live stream, and that is a deliberate choice rather
than a shortcut. A plugin renders far faster than real time, so a selection
comes back in a fraction of its own length; the page re-renders as you move a
slider and you hear the change in about a tenth of a second. Streaming live
audio through a socket would add latency and dropouts to buy nothing, and for
the thing this is actually for — auditioning an effect on a sample and keeping
the good version — rendering is simply better. You get a WAV at the end rather
than a performance you have to capture.

Two details that are easy to get wrong and are handled here:

- **Latency is compensated.** A plugin with lookahead declares its latency, and
  its output arrives that many frames late. The render runs long by that much
  and drops the head, so what comes back lines up with what went in instead of
  being quietly shifted. `test/suite.mjs` holds this to a bit-exact standard.
- **Parameters settle before the audio starts.** Silence is fed in first so a
  plugin's parameter smoothing lands on the value you asked for, rather than
  gliding up to it audibly across the first few milliseconds.

## Where it looks for plugins

| | |
|---|---|
| Linux | `~/.clap`, `/usr/lib/clap`, `/usr/local/lib/clap` |
| | `~/.vst3`, `/usr/lib/vst3`, `/usr/local/lib/vst3` |
| macOS | `~/Library/Audio/Plug-Ins/CLAP`, `/Library/Audio/Plug-Ins/CLAP` |
| | `~/Library/Audio/Plug-Ins/VST3`, `/Library/Audio/Plug-Ins/VST3` |
| Windows | `%COMMONPROGRAMFILES%\CLAP`, `%LOCALAPPDATA%\Programs\Common\CLAP` |
| | `%COMMONPROGRAMFILES%\VST3`, `%LOCALAPPDATA%\Programs\Common\VST3` |
| anywhere | every path in `CLAP_PATH` and `VST3_PATH`, and every `--scan PATH` |

`CLAP_PATH` and `VST3_PATH` are lists. Separate the folders with `;` on
Windows and with `:` on Linux and macOS.

On Windows, a VST3 plugin is a bundle folder (`X.vst3\Contents\x86_64-win\X.vst3`)
or one DLL file with the name `X.vst3`. The helper accepts the two. A CLAP
plugin on Windows is one DLL file with the name `X.clap`.

```sh
./pluginhost --scan ~/Downloads/some-plugin.clap
./pluginhost --scan /my/plugins --port 9000 --verbose
```

Scanning opens each plugin, reads its descriptors and closes it again.

Each new or changed plugin file is opened in a separate short-lived process, six
at a time, with a limit of 25 seconds. A plugin that crashes or hangs there is
left out and named in the log. What was found is kept in `plugins.txt`, so later
starts take a second or two. `--rescan` looks at everything again. The file is in
`%LOCALAPPDATA%\SoupJamHelper` on Windows, `~/Library/Application Support/SoupJamHelper`
on a Mac and `~/.cache/SoupJamHelper` on Linux.

On Windows the scan also looks for the usual plugin folder names on every fixed
disk. For any other folder, type `pluginhost --add-folder DIR` once. The folder is
kept in `plugin-folders.txt`, in the folder above the program.

The list of plugins stays on the computer. Only a plugin that somebody puts on a
SoupJam track is named to the room.

## Downloads

The workflow `.github/workflows/soupjam-helper.yml` builds and tests the helper on
Windows, macOS and Linux after each change on `main`. It puts one zip for each
system in the release `soupjam-helper`. `scripts/pack-soupjam-helper.sh` makes the
folder that goes in the zip.

## Two formats, and the one that is missing

- **CLAP** is a pure C ABI in MIT-licensed headers, with no SDK to download and
  no licence to agree to. It was first for that reason, not because it is the
  most common format.
- **VST3** works too, and more easily than its reputation suggests. The main
  VST3 SDK is C++ and dual-licensed GPLv3 / proprietary, which would be both a
  dependency and a licence decision — but Steinberg also publish
  [vst3_c_api](https://github.com/steinbergmedia/vst3_c_api), a **single header
  under a BSD 3-clause licence** that describes the same ABI in plain C. That is
  what `vst3_backend.c` is written against, so VST3 costs this project one more
  file and no licence entanglement at all.
- **Audio Units** are the one still missing. They are macOS-only, want
  Objective-C and `AudioToolbox`, and cannot be compiled or tested anywhere but
  a Mac — so that one has to be built and proven on your machine rather than
  guessed at from a Linux container.

Everything above the backends is format-blind: the scan, the render protocol and
the page never learn which kind a plugin is, beyond printing a label.

### What differs between the two, and is hidden from you

- **Parameters.** CLAP gives plain values with their own range. VST3 normalises
  everything to 0..1 and keeps the real number private, surfacing it only as
  display text. The page gets a range and a value either way.
- **Categories.** VST3 writes `Fx|Delay`; CLAP writes a list. Both arrive as the
  same comma-separated vocabulary.
- **Clearing a tail.** CLAP has `reset()`. VST3 has nothing of the kind, so the
  plugin is switched inactive and active again between renders, which is the
  supported way and is what stops one render's reverb opening the next.
- **The controller.** A VST3 plugin's audio and its parameter names often live
  in two different objects, sometimes two different classes that have to be
  introduced to each other by hand. Both arrangements are tested.

## Windows

The helper runs on Windows 11 x64. The build is a cross-compile with
mingw-w64. The suite runs against that build under Wine, and it passes on a real
Windows 11 computer with a build made by `zig cc`.

### Build on Linux or in WSL

1. Install the compiler: `sudo apt install mingw-w64`.
2. Go to the `pluginhost` folder.
3. Type `make win`.

The result is `pluginhost.exe`. It needs no other DLL.

### Build on Windows with MSYS2 (not tested)

1. Install [MSYS2](https://www.msys2.org/).
2. Open the "MSYS2 UCRT64" shell.
3. Type `pacman -S git make mingw-w64-ucrt-x86_64-gcc`.
4. Go to the `pluginhost` folder.
5. Type `make win WINCC=gcc`.

### Run

Keep `pluginhost.exe` in the `pluginhost` folder of the repository. Then the
helper finds the site in the folder above it.

From the repository root, type:

```bat
pluginhost\pluginhost.exe --allow-control
```

Then open `http://127.0.0.1:7777/soupjam/`. The helper opens this address for
you, unless you give `--no-open`.

To stop the helper, push Ctrl+C or close its window. If remote control holds a
key or a button at that time, the helper releases it first.

Windows can show a firewall prompt. The helper listens on `127.0.0.1` only, so
you do not have to permit access to a network.

### What is different on Windows

- Paths can contain all Unicode characters. The helper reads the command line
  and the environment as UTF-16, and opens files with the wide (`W`) functions.
- The token comes from `BCryptGenRandom`.
- The helper finds its folder with `GetModuleFileNameW`.
- A VST3 module gets `InitDll` and `ExitDll` if it exports them.

## Jam in SoupJam with your plug-ins

Use this procedure to play SoupJam with your VST3 plug-ins, and to let a
friend control your screen. Your friend needs only a browser.

1. Get the newest SoupJam: pull `main` of this repository.
2. Build the helper (see [Windows](#windows), or type `make` on Linux).
3. From the repository root, start the helper:
   `pluginhost\pluginhost.exe --allow-control` (Windows) or
   `./pluginhost/pluginhost --allow-control` (Linux).
   Without `--allow-control`, a window asks you the first time somebody wants
   control.
4. Open `http://127.0.0.1:7777/soupjam/` in Chrome, Edge or Firefox.
5. Push **Start a jam**. Push **Invite**, then push **Copy link**. Send the
   link to your friend.
6. When your friend knocks, push **Let in**.

The invite link opens SoupJam on `www.lucidsoup.com`, not on `127.0.0.1`.
Your friend does not need the helper.

### VST3 instruments and effects

- Push **+ Plug-in** to add a track with a VST3 instrument.
- On any track, push **+ Add an effect…** to add a VST3 effect. A track can
  have two effects.
- Your computer renders the loop of the track. The room hears the rendered
  loop. All people can play the notes and turn the knobs.
- SoupJam tunes the instrument to A4 = 432 Hz. To keep the tuning of the
  plug-in, set **Tune** to "as is".
- If you leave, the last loop continues to play. A person whose helper has
  the same plug-ins can push **Render here**.

### Voice chat and the sound of a share

- Push **Talk** to open your microphone. Push it again to mute.
- To send sound with a screen, turn on the sound switch in the browser's
  window when you choose the screen. **Sound: on** on your tile switches it.
  **Add sound** adds it later.
- SoupJam's own sound is left out. If the browser cannot do that, the sound
  starts off.

### Screen share and control

- Push **Share screen** and select a whole screen. Control does not work with
  a window or a tab.
- Your friend pushes **Ask to control** on your screen. You select
  **Mouse only**, **Mouse and keyboard**, or **No**.
- A banner shows while your friend has control. Push **Stop** to end it.
  Control also stops when you stop the share, when your friend leaves, or
  when you close the page.
- On Windows, when you move your own mouse or push a key, the remote input
  pauses.

### Audio from Reason or another DAW

Your friend does these steps on their computer:

1. Send the output of the DAW to an input that the browser can see. Use the
   loopback input of the audio interface, or a virtual cable (VB-CABLE on
   Windows, BlackHole on a Mac).
2. In SoupJam, go to **Audio in** and select that input.
3. Push **Send live to the room**. All people hear it now, a moment late.
4. To add a part that loops in time, push **● Rec** on a Sampler track while
   the song plays.
5. Set the DAW to the tempo of the jam, and tune it to A4 = 432 Hz
   (−31.77 cents).

## Connecting from the website

1. Start the helper.
2. In SoupJam on `www.lucidsoup.com`, push **Connect my helper**.
3. If the browser asks for local network access, allow it.
4. Push **Yes** in the window that the helper opens.

- Only the origin `https://www.lucidsoup.com` can connect. Other sites get 403.
- The website gets a key, not the token. The key works only together with that
  origin. The helper keeps it in `website-key.txt` in its notes folder, so the
  website connects again after a restart.
- **Disconnect** deletes the key, for all browsers on the computer.
- A connected website can do what the helper's own page can do. Remote control
  still asks the owner in a separate window.

## The site (SoupJam)

The helper serves the files of one folder, the "site". SoupJam is in this
site, so SoupJam and the API have the same origin. Thus Safari and Chrome do
not block SoupJam when it calls the API (see
[Why it serves the page itself](#why-it-serves-the-page-itself)).

- `--site DIR` sets the folder.
- If you do not give `--site`, the helper looks for `soupjam/index.html` in
  these folders, in this sequence: the folder above the helper's own folder
  (the repository root), the current folder, and the folder above the current
  folder. It uses the first folder that has the file.
- If no folder has the file, the helper serves no site. Then
  `/api/health` gives `"site":false`.

`/` continues to serve `page.html`, the plugin page. `/soupjam` sends you to
`/soupjam/`, and `/soupjam/` serves `soupjam/index.html`.

### What the helper serves, and what it refuses

The helper serves a file only if all of these conditions are true:

- The method is `GET`.
- The path starts with `/` and has 512 characters or fewer.
- The path has correct percent escapes. The helper decodes them one time, and
  then it does the checks below on the decoded path.
- No segment starts with `.`. This refuses `..`, `.git` and `.env`.
- No segment is empty, and no segment ends with `.` or a space.
- The path has no `\`, `:`, `%`, `*`, `?`, `"`, `<`, `>`, `|` and no control
  character.
- No segment is a Windows device name (`CON`, `PRN`, `AUX`, `NUL`, `COM1` to
  `COM9`, `LPT1` to `LPT9`), with or without an extension.
- The extension is one of these: `.html .js .mjs .css .json .webmanifest .svg
  .png .jpg .jpeg .gif .webp .ico .woff .woff2 .ttf .otf .wav .mp3 .ogg .txt`.
- After the helper follows all links, the real path is in the site folder.
  The real path must also obey the rules above. On POSIX the helper uses
  `realpath`. On Windows it uses `GetFinalPathNameByHandleW`, which also
  follows junctions. A device such as `NUL` is not a file on a disk, so the
  helper refuses it.
- The file is 64 MB or smaller.

**Caution:** The helper serves all files in the site folder that obey these
rules. Do not use `--site` with a folder that contains private files.

### The token

The API needs a token. The helper puts the token into two files only:

- In `soupjam/index.html`, it replaces each `__SOUPJAM_HELPER_TOKEN__`.
- In `pluginhost/page.js` (the script of the plugin page), it replaces each
  `__PLUGINHOST_TOKEN__`.

The helper changes no other file. It sends these two files only to a request
from its own origin, or to a top-level navigation. It refuses them to a
`<script>` or `<iframe>` on another site, because that site could then read
the token. The browser tells the helper which request it is with the
`Sec-Fetch-Site`, `Sec-Fetch-Mode` and `Sec-Fetch-Dest` headers.

### Headers

All responses have these headers:

- `x-content-type-options: nosniff`
- `x-frame-options: DENY`
- `cross-origin-opener-policy: same-origin`
- `cross-origin-resource-policy: same-origin`
- `referrer-policy: no-referrer`
- `cache-control: no-store`

There are no CORS headers. An SVG file also gets
`content-security-policy: sandbox`, so an SVG that you open directly cannot
run a script in this origin.

## Threads

The plugin formats have rules about which thread can call which function.
Thus all plugin calls (the scan, `/api/params` and `/api/render`) use one
thread, the main thread.

All other requests use a short-lived thread of their own. These are the files,
`/api/health`, `/api/plugins` and remote control. Thus a long render does not
stop the mouse, the page or a health check.

- At most 32 request threads run at the same time. A burst of requests waits
  up to 2 seconds for a free thread. After that, the helper answers 503.
- At most 8 plugin jobs wait for the plugin thread. At most 4 of them are
  renders, because each render body stays in memory. After that, the helper
  answers 503.
- Each `recv` has a 10-second timeout. The request head must arrive in
  10 seconds in total. A render body must arrive in 120 seconds. Thus a slow
  client cannot keep a thread.

## Remote control

Remote control lets a SoupJam collaborator move the mouse and type on this
computer during a screen share. This is dangerous. Thus the helper has these
safety rules:

1. **It is off until the owner allows it.** Without `--allow-control`, all
   `/api/control/*` and `/api/input` requests get 403, except
   `POST /api/control/allow`. That request makes the helper show a yes/no window
   of its own. No web page can push its buttons. "No" is the default button.
   After "Yes", control is available until the helper stops.
2. **It says so.** The helper writes a line when control becomes available, or a
   warning when it starts with `--allow-control` (which skips the window).
3. **SoupJam grants it to one person at a time.** The owner of the computer
   chooses the person in SoupJam. The owner also chooses "mouse only" or
   "mouse and keyboard".
4. **It needs a heartbeat.** SoupJam arms control for 3 seconds and sends the
   arm request again each second. If the helper gets no heartbeat for
   3 seconds, it disarms. Thus a closed tab or a lost network stops control.
5. **It releases everything on disarm.** When control disarms for any reason,
   the helper releases all keys and mouse buttons that remote input pushed.
   It also does this when the helper stops. No key stays down.
6. **It acts on one monitor.** Positions are fractions of the monitor that
   SoupJam armed. The helper cannot move the pointer outside that monitor.
7. **It has a rate limit.** The helper applies at most 240 input records each
   second. It drops the extra records. It always applies a release.
8. **The local user wins (Windows only).** On Windows, the helper watches the
   real mouse and keyboard with low-level hooks. If you move the mouse, click
   or push a key, the helper pauses remote input for 1.5 seconds. It also
   releases all remote keys and buttons. The API then gives `"paused":true`.
   On Linux and macOS this rule is not available yet. On those systems, stop
   control in SoupJam or stop the helper.
9. **The token and the origin check apply.** All control requests need the
   token header. A request from another origin or with another `Host` gets
   403.

### Limits of each system

- **Windows:** A normal program cannot send input to a window that runs as
  administrator. Nothing can operate the UAC prompt, the lock screen or the
  Ctrl+Alt+Del screen. Windows drops this input. Do not run the helper as
  administrator to change this, because then the remote person gets an
  administrator's keyboard. The helper is per-monitor DPI aware (v2). Thus all
  coordinates are physical pixels. Keys go in as scan codes, so a key is the
  same physical key as in the browser. The characters that a key types come
  from the keyboard layout of this computer.
- **Linux:** Remote control needs an X11 session. The helper loads
  `libX11.so.6`, `libXtst.so.6` and `libXinerama.so.1` when it starts. It does
  not link them. If a library or the display is missing, `/api/health` gives
  `"control":false`, and the control requests get 503 with the reason. On
  Ubuntu, install the libraries with `sudo apt install libxtst6 libxinerama1`.
  **Wayland is not supported.** On Wayland, remote control reaches X11
  (XWayland) windows only. The helper does not use `uinput`.
- **macOS (not tested by hand):** The code builds and starts on a Mac, but nobody
  has used it to control one yet. macOS must give the helper Accessibility access.
  Go to System Settings > Privacy & Security > Accessibility, and switch on
  your terminal or `pluginhost`. Without this access, `/api/health` gives
  `"control":false`. On macOS, screen coordinates are points, not physical
  pixels, because Quartz events use points.

## API

All `/api/*` requests need the header `x-pluginhost-token: TOKEN`. All JSON
errors have the form `{"error":"…"}`.

### `GET /api/health`

```json
{"ok":true,"name":"pluginhost","version":2,"platform":"windows",
 "plugins":3,"clap":1,"vst3":2,"control":true,"site":true}
```

- `platform` is `"windows"`, `"linux"` or `"mac"`.
- `control` is `true` only if the helper started with `--allow-control` and
  the input part of this system works.
- `site` is `true` if the helper serves a site.

### `POST /api/control/allow`

This shows the question to the person at this computer and answers when they
do. 200: control is available. 403: they said no. 409: the question is already
on the screen. 503: not possible here; the error gives the reason. In
`/api/health`, `"canallow":true` means that the helper has this request.

### `GET /api/control/screens`

```json
{"ok":true,"screens":[{"index":0,"x":0,"y":0,"w":2560,"h":1440,"primary":true}]}
```

The coordinates are in the virtual desktop, in physical pixels (points on
macOS). The primary monitor is first. The other monitors follow from left to
right, then from top to bottom.

### `GET /api/control/keys`

```json
{"ok":true,"keys":["KeyA","KeyB","…","ContextMenu"]}
```

The keys are `KeyboardEvent.code` names. The browser sends a key as its index
in this list. The sequence does not change. New keys go at the end only.

### `POST /api/control/arm?screen=N&keys=0|1`

This arms control for 3 seconds on monitor `N`. `keys=0` permits the mouse
only. `keys=1` permits the mouse and the keyboard. Send it again each second
as the heartbeat.

```json
{"ok":true,"armed":true,"paused":false}
```

If monitor `N` does not exist, the answer is 400.

### `POST /api/control/disarm`

This disarms now and releases all held keys and buttons.

```json
{"ok":true,"armed":false,"paused":false}
```

### `POST /api/input`

The body is binary and little-endian. It contains 0 to 64 records. Each
record has 12 bytes:

| Offset | Type | Field |
|---|---|---|
| 0 | `u8` | `kind`: 1 move, 2 button down, 3 button up, 4 wheel, 5 key down, 6 key up |
| 1 | `u8` | `button`: 0 left, 1 middle, 2 right |
| 2 | `u16` | `key`: the index in the keys list |
| 4 | `f32` | `a` |
| 8 | `f32` | `b` |

- For a move, a button down and a button up, `a` and `b` are `x` and `y` as
  fractions of the armed monitor. The helper clamps them to 0 to 1. The pixel
  is `floor(a × width)`, but not more than `width − 1`.
- For a wheel, `a` and `b` are `dx` and `dy` in lines, the same as the
  browser's `WheelEvent` deltas: positive is right and down. The helper clamps
  them to −20 to 20.
- If control is armed for the mouse only, the helper ignores key records.
- A key up or button up for a key or button that remote input did not push
  has no effect.

```json
{"ok":true,"paused":false,"applied":3}
```

`applied` is the number of records that the helper applied. The rate limit
can make it smaller than the number of records that you sent.

| Status | Cause |
|---|---|
| 400 | A record has an unknown kind, a button above 2, a key past the list, or a value that is not finite (NaN or infinity). The body length is not a multiple of 12. The helper applies no record. |
| 409 | Control is not armed. |
| 413 | The body has more than 64 records. |
| 503 | `--allow-control` is on, but this system cannot do remote control. The error gives the reason. |

## Is this safe to run?

It loads native code from your own disk, which is exactly what any DAW does, and
the care taken is proportionate:

- **It listens on `127.0.0.1` only.** There is no flag to change that.
- **Every API call needs a token**, fresh on each start and substituted into the
  page as it is served, so it never reaches the address bar, your history, or a
  referer header.
- **A foreign `Origin` is refused.** Another website, in your browser, cannot
  drive it even if it guesses the port. The one exception is
  `https://www.lucidsoup.com`, after the owner says yes. See
  [Connecting from the website](#connecting-from-the-website).
- **Lengths off the socket are checked before anything is read through them.**
- **The `Host` header must be `127.0.0.1` or `localhost`.** This stops DNS
  rebinding, where another site points its own name at `127.0.0.1`.
- **Remote control is off by default.** See [Remote control](#remote-control).

It holds no audio between requests. On disk it keeps only the scan list, your
plug-in folders and the key of the website, all on this computer.

## Tests

```sh
make test
```

The suite builds two plugins that exist to be measured rather than listened to:
`test/gainplug.clap` and `test/gainvst.vst3`. Both compute
`out = in[n-64] * gain + offset` and both declare those 64 frames of latency —
one through `clap.latency`, one through `getLatencySamples()` — so a correct host
hands back the input **bit for bit** at unity gain. An off-by-one in the delay
compensation, a planar/interleaved mix-up, or a parameter that never reached the
plugin all show up as a failure instead of as something that merely sounds
plausible.

The same block of assertions runs against both formats, because the point of the
backend split is that a plugin's format stops mattering the moment it loads. The
VST3 fixture publishes **two** effects on purpose: one object that is its own
edit controller, and one component that names a separate controller class — the
arrangement most commercial plugins use, and the path a host is likelier to get
wrong. 79 checks in all, plus a format-swap test that catches one backend
leaving buffers behind when the other takes over.

`make test` then runs `test/control.mjs`. It checks the site, the threads and
remote control:

- It asks for files that must not be served (`/../host.c`,
  `/soupjam/%2e%2e/pluginhost/host.c`, `/.git/config`, a `.c` file and more)
  and makes sure that each one is refused.
- It makes sure that the token goes into `soupjam/index.html` only.
- It starts a slow render and measures `/api/health` during the render.
- It starts its own Xvfb with two Xinerama monitors. Then it sends input and
  reads the result from the X server with `xdotool` and `xev`: the pointer
  position, the keys, the buttons, the release on disarm, the heartbeat
  timeout, the rate limit and the release when the helper stops.

These checks need `xvfb`, `xdotool` and `x11-utils`. If a tool is missing, the
check shows `SKIP` and the reason. A skipped check is not a pass.

`make test-win` builds `pluginhost.exe` and the Windows fixtures, and runs the
two suites under Wine (`wine64` from the Ubuntu archive). Under Wine, a small
Windows program (`test/winprobe.c`) reads the cursor and the key state. That
checks the Windows input path: monitor list, pointer position, scan codes,
release on disarm and the heartbeat timeout.

## Options

| | |
|---|---|
| `--port N` | listen on `127.0.0.1:N` (default 7777, or the next free one up to 7786 when another program has it; a second start opens the helper that already runs) |
| `--scan PATH` | also scan this folder, or load this one `.clap` |
| `--add-folder DIR` | look in this folder now and every time after this |
| `--only-scan` | leave out the usual plugin folders and look only at `--scan` paths |
| `--rescan` | look at every plugin again, not only new or changed ones |
| `--page FILE` | serve this `page.html` at `/` |
| `--site DIR` | serve the files in `DIR` (see [The site](#the-site-soupjam)) |
| `--allow-control` | permit remote control (see [Remote control](#remote-control)) |
| `--token TOK` | use this token instead of a fresh random one |
| `--no-open` | do not try to open a browser |
| `-v` | log what each plugin says |

## Credits

Neither set of headers is vendored here. `make` fetches both, each pinned to a
tag in the `Makefile`:

- **CLAP** — MIT, by Alexandre Bique and contributors,
  [free-audio/clap](https://github.com/free-audio/clap).
- **VST3 C API** — BSD 3-clause, Steinberg Media Technologies GmbH,
  [steinbergmedia/vst3_c_api](https://github.com/steinbergmedia/vst3_c_api).
  VST3 is a trademark of Steinberg Media Technologies GmbH.

## Live pictures (SoupTV)

`video.c` gives the page Spout pictures (Windows: a texture shared on the graphics card) and NDI
pictures (all systems, when the free NDI runtime is installed; none of it is included here).
`GET /api/video` lists them, `GET /api/video/stream?id=…&w=1280` sends one, picture after picture,
until the page hangs up. Both need the token. Nothing looks for NDI before the page first asks.
`test/video.mjs` checks both against real senders. NDI® is a registered trademark of Vizrt NDI AB.
