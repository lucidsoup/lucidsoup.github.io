# The icons in the store bottles

Each file here is the icon of one store item. The shelf shows the icon in the item's bottle.
`icons.js` lists the icons by the item's slug. An item without an icon shows its symbol.

## Sources

- The plug-in icons are the plug-ins' own `Apple/Icon1024.png` from Vst-Library (branch
  `library`). Ember, Mirage, Shard, Squelch and Synapse come from the source of their builds
  for sale. They are made smaller to 320 x 320 WebP.
- `whole-lab.webp` is the LucidSoup Suite icon (all the plug-ins).
- `synthsoup.png` is the Soup Cat head, `/icons/soup-cat-head.png`.
- BassBoY, SoupLoop, ScratchSoup, The Pantry and OSC Link have no app icon. Their icons are
  square parts of their real window shots (`../shots/`). Replace them when there is drawn art.

## Items without an icon

SoupLoop Bridge, DarkEffectFX, HyperSleep and the three Drambo racks. To add one, put `<slug>.webp` (or `.png`) here and add
it to `icons.js`.
