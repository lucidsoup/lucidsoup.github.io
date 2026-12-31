# Plugin shots

Each picture here is a real picture of a plugin window. The plugin's own code drew it. No picture is a mockup or stock art.

The store shows a shot in place of the painted jar. The jar sheet shows the same shot. A product without a shot keeps its painted jar.

## Where each shot comes from

Each shot comes from the build that is for sale. To find that build, compare the size of the zip in the store's `library` bucket with the zips of the Vst-Library releases.

| Product (slug) | Plugin | Build | Commit | Tool |
|---|---|---|---|---|
| hydra | Hydra | release hydra-4 | edd59a3 | `HydraSnapshot` (Dev/Snapshot.cpp) |
| blackwidow | BlackWidow | release blackwidow-3 | 90c1673 | `BlackWidowSnapshot` |
| mischief | Mischief | release mischief-2 | c8614b8 | `MischiefSnapshot` |
| grainstorm | Grainstorm | release loop-grain-6 | e146f64 | `GrainStormSnapshot` |
| loop-repeat | Loop Repeat | release loop-grain-6 | e146f64 | `LoopRepeatSnapshot` |
| euclid-rings | Euclid Rings | release euclid-rings-3 | b51cee5 | `EuclidRingsSnapshot` |
| mindbloom | Mindbloom | release mindbloom-10 | 627e38b | `MindbloomSnapshot` |
| syrup-vox | Syrup Vox | release syrup-vox-2 | e928f62 | `SyrupVoxSnapshot` |
| spectraeye | SpectraEye | release spectraeye-1 | 875407e | `SpectraEyeSnapshot` |
| osc-link | OSC Link (instrument) | release osc-link-2 | 6e63151 | `OSCLinkSnapshot0` |
| the-pantry | The Pantry | release pantry-5 | cfdab81 | `PantrySnapshot` |
| kelp | Kelp (not for sale yet) | branch add-kelp | 2032dea | `KelpSnapshot` |
| snap-to-c | Snap to C (not for sale yet) | branch main | cfdab81 | `SnapToCSnapshot`, with a test tone |
| bassboy | BassBoY | releases bassboy-windows-4, bassboy-linux-4 | 1669116 | `face_preview` (the editor's renderer) |
| souploop | SoupLoop (not for sale yet) | SoupLoop main | 07b2a31 | its page `plugin/ui/index.html`, drawn by WebKit |
| scratchsoup | ScratchSoup (not for sale yet) | SoupLoop main | 07b2a31 | its page `plugin/ui/scratchsoup.html`, drawn by WebKit |
| orbit | Orbit (not for sale yet: no build attached) | release orbit-2 | f005585 | `OrbitSnapshot` |
| nectar | Nectar (not for sale yet: no build attached) | branch | d909f71 | `NectarSnapshot` |
| feral | Feral (not for sale yet: no build attached) | branch | 0d9c290 | `FeralSnapshot` |
| gorgon | Gorgon (not for sale yet: no build attached) | branch | a255653 | `GorgonSnapshot` |
| time-chamber | Time Chamber (not for sale yet: no build attached) | branch | 1f982cd | `TimeChamberSnapshot` |
| vesper | Vesper (not for sale yet: no build attached) | branch | 8c1cfb1 | `VesperSnapshot` |
| ember | Ember (not for sale yet: no build attached) | branch squelch | 62ff78d | `EmberSnapshot` |
| mirage | Mirage (not for sale yet: no build attached) | branch squelch | 62ff78d | `MirageSnapshot` |
| shard | Shard (not for sale yet: no build attached) | branch squelch | 62ff78d | `ShardSnapshot` |
| synapse | Synapse (not for sale yet: no build attached) | branch squelch | 62ff78d | `SynapseSnapshot` |
| squelch | Squelch (not for sale yet: no build attached) | branch squelch | 62ff78d | `SquelchSnapshot` |

Notes:

- The JUCE plugins use their own snapshot tool. Build it with the `<PREFIX>_DEV_TOOLS` CMake option, then run it on a virtual screen (Xvfb). A tool that writes `body.png` gives the window with its cut-out shape. The store uses `body.png` when it exists, and `editor.png` when it does not.
- SoupLoop and ScratchSoup show their window as a web page in the plugin. The shot is that page at the window size of the plugin.
- Ether Radio has a shot in the build files, but it stays off the site (`OFF` in `app.js`).
- A product that is not for sale yet has no build attached. Its shot comes from the newest commit of that plugin in Vst-Library. The table gives the commit.
- The files are WebP, 1200 pixels wide or less.

## Products without a shot

| Product | Why there is no shot |
|---|---|
| The Whole Lab | It is a bundle of many plugins, not one plugin. |
| Drambo Instruments, Drambo FX Racks, Drambo Utilities | They are patches for the Drambo app. Only Drambo can show them. |
| SoupLoop Bridge | It is a Max for Live device. Only Max can show it. |
| DarkEffectFX | It is a command-line tool and a C library. It has no window. |
| HyperSleep | Not taken yet. It is an app, not a plugin, and its window needs its own build. |
| SynthSoup | It is firmware for a hardware synth. Its "Try it" already runs the real firmware in the page. |
