# The JUCE plug-ins, running in the page

This folder runs the JUCE plug-ins in the store page. It is not a simulation.

- Each `<slug>/` folder has one plug-in, built to WebAssembly from the source of its build
  for sale.
- `index.html?p=<slug>` is the player. The store jar sheet shows it in a frame.
- `plugins.js` lists the plug-ins and what a plug-in cannot do in a page.
- `../fonts/` has the fonts that JUCE draws with (Liberation and DejaVu, SIL OFL 1.1).

The build steps and the changes to JUCE are in Vst-Library, `tools/juce_web`.
Use `tools/juce_web/deploy.sh` to update this folder. Do not change the built files here.

## Privacy and security

- The player loads only files from this site. It sends nothing and keeps nothing.
- A plug-in cannot open a network socket.
- A plug-in gets a file only when the user picks it in the page. The file stays on the user's
  computer.
- A web-page editor (SoupLoop, ScratchSoup) runs in a frame with `sandbox="allow-scripts"`
  only. That frame has no network and no access to the player page.
- The microphone and MIDI start only when the user pushes their buttons.
