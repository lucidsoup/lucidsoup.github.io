# BassBoY, running in the page

This folder runs the real BassBoY in the browser. It is not a simulation.

- `bassboy.wasm`: BassBoY's own engine (`core.rs`, `bass.rs`, `fx.rs`) and its own head
  (`face.rs`). It is built from the source of the build for sale: Vst-Library commit 1669116
  (releases bassboy-windows-4 and bassboy-linux-4), with `crates/bassboy-web` from
  lucidsoup/Vst-Library pull request 14.
  SHA-256: `81da5224d1728e45561b1d88384f6400cfc719861df2504207471cad8049c115`
- `worklet.js`: runs the engine in an AudioWorklet.
- `bassboy.js`: draws the head on the canvas and gives it the pointer, the keys and MIDI.

## To build bassboy.wasm again

In Vst-Library, on branch claude/bassboy-web-try:

```sh
crates/bassboy-web/build.sh ../lucidsoup.github.io/store/try/bassboy
```

Then change `V` in `bassboy.js` and the `?v=` in `index.html`, so browsers load the new files.

## Privacy

The page loads nothing from another site. It sends nothing and stores nothing. Web MIDI starts
only when you push "Use my MIDI keyboard", and the browser asks you first.
