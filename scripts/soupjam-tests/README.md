# SoupJam room tests

These tests run SoupJam's room logic in Node. They do not need a browser.

`fakes.mjs` replaces PeerJS and the page with small stand-ins. The tests then
start a host and guests in one process and check what they do.

## Run the tests

1. Go to the root of the repository.
2. Run `node scripts/soupjam-tests/unit.mjs "$PWD/soupjam"`.
3. Run `node scripts/soupjam-tests/room.mjs "$PWD/soupjam"`.

4. Optional, on Linux: build the helper with `make -C pluginhost test`, then run
   `node scripts/soupjam-tests/integ.mjs "$PWD"`. This test needs `Xvfb` and
   `xdotool`.

Each test prints one line for each check, then the number of checks that passed.

## What the tests check

- `unit.mjs`: the Opus music settings, the picture-area calculation, and the
  host relay of a share message.
- `room.mjs`: the invite key, the door (wait, let in, say no), expired and
  replaced links, screen share calls between all people in the room, live sound to the room, remote control (ask, Mouse only, Mouse and keyboard,
  Stop, input without a grant), a call from outside the room, and a host that
  leaves.
- `integ.mjs`: `helper.js` against the real helper on a private X server. It
  checks the token in the page, the served files, arming, a pointer move that
  lands on the right pixel, disarming, and a render through the VST3 test
  plug-in.

## Limits

The tests do not use real WebRTC, a real screen picker or real audio. Test
those in Chrome, Edge or Firefox on a computer.
