# SoupJam room tests

These tests run SoupJam's room logic in Node. They do not need a browser.

`fakes.mjs` replaces PeerJS and the page with small stand-ins. The tests then
start a host and guests in one process and check what they do.

## Run the tests

1. Go to the root of the repository.
2. Run `node scripts/soupjam-tests/unit.mjs "$PWD/soupjam"`.
3. Run `node scripts/soupjam-tests/room.mjs "$PWD/soupjam"`.

4. Run `node scripts/soupjam-tests/rooms.mjs "file://$PWD/soupjam"` and
   `node scripts/soupjam-tests/locks.mjs "file://$PWD/soupjam"` and
   `node scripts/soupjam-tests/drums.mjs "file://$PWD/soupjam"`.
4. Run `node scripts/soupjam-tests/engine.mjs "$PWD"`.
5. Run `node scripts/soupjam-tests/stems.mjs "file://$PWD/soupjam"`.
5. Run `node scripts/soupjam-tests/apc.mjs "$PWD/soupjam"` and
   `node scripts/soupjam-tests/midi.mjs "file://$PWD/soupjam"`.
6. Optional, on Linux: build the helper and its test plug-ins with
   `make -C pluginhost test`. Then run
   `node scripts/soupjam-tests/plug.mjs "$PWD"` and
   `node scripts/soupjam-tests/integ.mjs "$PWD"`. The second test needs `Xvfb`
   and `xdotool`.

Each test prints one line for each check, then the number of checks that passed.

## What the tests check

- `unit.mjs`: the Opus music settings, the picture-area calculation, and the
  host relay of a share message.
- `room.mjs`: the invite key, the door (wait, let in, say no), expired and
  replaced links, screen share calls between all people in the room, the sound of a share, voice chat, live sound to the room, remote control (ask, Mouse only, Mouse and keyboard,
  Stop, input without a grant), a call from outside the room, and a host that
  leaves.
- `drums.mjs`: the small mixer that every drum has.
- `patch.mjs`: devices that control each other through the matrix's cables: clock, circles, all at once.
- `tv.mjs`: which links SoupTV plays, and the shape of its eye.
- `desk.mjs`: the mixer: where strips go, cables that must not take the sound away, gate and comp.
- `gear.mjs`: the sound of MIDI device tracks: which input belongs to which device, sending it live, letting go.
- `always.mjs`: "Always let in": passes, and going in and out of rooms.
- `safe.mjs`: attacks on a room: crafted messages, a stranger in the host's place, stolen ids, floods,
  removing someone. A second address of an older `soupjam` folder tests both versions together.
- `midiroom.mjs`: the MIDI matrix with the devices of several people (run like `midi.mjs`).
- `locks.mjs`: which changes a locked track refuses, and from whom.
- `rooms.mjs`: room passwords (right, wrong, made up, too many tries, changed)
  and the list of active rooms.
- `apc.mjs`: the Akai APC40: pads, faders, knobs, buttons and lights, with a
  stand-in for the MIDI port.
- `midi.mjs`: MIDI clock in and out, keys, recording, notes to devices and the
  Digitakt buttons, with stand-in MIDI ports and a clock the test moves.
- `engine.mjs`: A4 = 432, and how rendered plug-in loops start, continue,
  join in mid-loop, stop when muted, and wait after a tempo change. It uses a
  stand-in for the browser's audio.
- `plug.mjs`: `plugins.js` against the real helper and the test plug-ins. It
  checks that an instrument loop renders at A4 = 432 Hz (and at 440 Hz with
  Tune "as is"), that notes land on the right frames with the right velocity,
  that an effect after it works and its latency is compensated, and what does
  and does not render again.
- `integ.mjs`: `helper.js` against the real helper on a private X server. It
  checks the token in the page, the served files, arming, a pointer move that
  lands on the right pixel, disarming, and a render through the VST3 test
  plug-in.

## Limits

The tests do not use real WebRTC, a real screen picker or real audio. Test
those in Chrome, Edge or Firefox on a computer.
