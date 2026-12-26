# LucidSoup look: writhing spines, feedback and custom type

This document tells you how the site look works and how to change it.
It is written in ASD-STE100 Simplified Technical English.

Rule: the site does not use default layouts, default themes or default fonts. All faces, frames, buttons and backdrops are made for this site.

## Palette

| Role            | Colour    | Use                                   |
|-----------------|-----------|---------------------------------------|
| Ground          | `#23192D` | Page background (warm film shadow).   |
| Deep            | `#1D1526` | Deep panels and canvases.             |
| Void            | `#160F1D` | The Stack and other deep voids.       |
| Violet          | `#8A5CF6` | Fills, edges and glows. Not for text. |
| Violet (text)   | `#9A72FF` | Accent text. Contrast 5.0:1.          |
| Teal            | `#2EC4B6` | Second accent. Contrast 7.8:1.        |
| Magenta         | `#E84393` | Third accent. Contrast 4.5:1.         |
| Light teal      | `#7EE8DD` | Focus rings and small highlights.     |
| Ink             | `#F6F1FA` | Body text.                            |

The contrast values are against the ground colour (WCAG 2.x).

## Fonts

The faces were drawn for this site. They are not from a font library. All font files are in `/fonts`. No page sends a request to a font service.

| Token             | Face             | Use                                                        |
|-------------------|------------------|------------------------------------------------------------|
| `--lucid-display` | Lucid Vertebra   | Headings and the wordmark. Wide capitals. Each stem is a stack of vertebrae with serrated joints. |
| `--lucid-sans`    | Lucid Sinew      | Body text. Squared monoline. Weights 400 and 700.          |
| `--lucid-mono`    | Lucid Sinew Mono | Labels, readouts and code. Fixed width.                    |

To change a letter:

1. Edit the stroke data in `tools/type/glyphs.py`. Each glyph is a set of centre lines. A third value on a point gives a rounded corner.
2. Install the tools: `python3 -m pip install fonttools brotli shapely`.
3. Run `python3 tools/type/build_fonts.py fonts`.
4. Delete the `.ttf` files that the script also writes. The site uses the `.woff2` files only.
6. Increase the `?v=` value in `fonts.css`.

## The living backdrop (`spine.js`)

`spine.js` draws chrome spines on a full-window canvas with WebGL. Each frame goes into a video-feedback loop. The last frame is zoomed, turned, warped and shifted in hue. Then the spines are drawn on top.

- The pointer makes the feedback swirl.
- A tap or a click sends a ripple.
- The spines move with the scroll position.
- The animation clock is kept in `sessionStorage`. The next page continues from the same moment. Thus the change between pages has no seam.

The script does not run:

- in a frame,
- on a page that has `data-lucid-no-broth` on `<body>`,
- when WebGL is not available.

In these cases the static backdrop in `chroma.css` stays.

With "reduce motion" on, the script draws one still frame and stops. When the tab is hidden, the script stops. When the device is slow, the script lowers its resolution.

## Files

- `lucid.css` holds the palette tokens and imports `fonts.css`.
- `fonts.css` declares the custom faces.
- `spine.js` draws the living backdrop.
- `chroma.css` holds:
  - the pane frames: chamfered corners, rivets and a chain of vertebrae on each edge (a `border-image`),
  - the dark bodies of the main buttons,
  - the custom pointer, scroll bars, focus rings and text selection,
  - the fluid page changes (cross-document view transitions),
  - the rise of each pane as it scrolls into view,
  - the static backdrop for browsers without WebGL,
  - the film grain.
- `tools/theme/build_chroma.py` and `tools/theme/chroma.template.css` make `chroma.css`. The drawings are SVG in `build_chroma.py`.
- `splat.css` puts a soup-splatter outline on every button: a wet, wavy rim with lumps, drips and a spray of drops. The outline breathes slowly. On hover and focus it turns hot. On press it squashes. It covers `<button>`, `[role="button"]`, `a.button`, `.btn`, `.contact-link`, `.reach`, `.lucid-return` and `<input>` of type submit, button and reset. The items that float in the soup bowl on the home page (`button.bit`) do not get the outline. The spice jars in the store (`.el`) do not get the outline. The store sets `border-image: none` on them, because each jar stands on a shelf and has no box.
- `tools/theme/build_splat.py` and `tools/theme/splat.template.css` make `splat.css`. The drawing is a 9-slice SVG that the script makes with `shapely`.

Each themed page links `chroma.css` after its own `<style>` block and loads `spine.js`. Thus the rules in `chroma.css` win over the page's own `<style>` block.

Each page (themed or not) links `splat.css` as the last stylesheet in `<head>`.

## Pages

These pages use the full look: `index.html`, `gallery.html`, `playground.html`, `plugins.html`, `sp404.html`, `watch.html`, `drumseek.html`, `admin.html`, `store/index.html` and `store/admin.html`.

`gallery.html` and `playground.html` draw their own full-window pictures. They get the frames, buttons and fonts, but not the spine backdrop.

SynthSoup, BlackboxFX, the plugin host page and the video synth keep their own layouts. They use the custom faces and the soup-splatter buttons.

## How to change the look

1. To change a colour, change the token in `lucid.css` and the `--chroma-*` token in `tools/theme/chroma.template.css`.
2. Do a contrast check of each text colour against `#23192D`. Keep 4.5:1 or more.
3. To change a frame, pointer or texture, edit the SVG in `tools/theme/build_chroma.py`.
4. Run `python3 tools/theme/build_chroma.py tools/theme/chroma.template.css chroma.css`.
5. To change the button outline, edit `tools/theme/build_splat.py` and run `python3 tools/theme/build_splat.py tools/theme/splat.template.css > splat.css`.
6. Increase the `?v=` value on each link to a file that you change. This removes the old copy from browser caches.

## The welcome question (`dream.js`, `dream.css`)

The home page asks one question first: "Are you Dreaming?".

| Answer   | Result                                                                                       |
|----------|----------------------------------------------------------------------------------------------|
| Yes      | The bowl shows the visual pages: Visuals, Shaders, Playground, The Gallery, Watchlist.        |
| No       | The bowl shows the music pages and tools: SynthSoup, Play, DrumSeek, SP-404, Plugins, BlackboxFX, Soup Pantry. |
| Not sure | The bowl shows all pages.                                                                     |

About me and Contact are in the bowl for each answer.

- The answer stays in `sessionStorage` (key `lucid.dream`) for this tab only. When the tab closes, the answer is gone. The script sends no request.
- Each answer is a drop of soup with drips. The drips stretch and let go of drops. A "gooey" SVG filter (a blur, then a hard alpha edge) joins the blob, the drips and the drops. Yes is violet and magenta broth. No is teal and gold broth. When you select an answer, the soup melts away. To change the soup, edit `soup()` and `BROTH` in `dream.js`.
- The keys Y and N also give the answer.
- A link to a section (for example `/#portfolio`) does not show the question.
- Under the bowl, "wake up" or "fall asleep" changes the answer. "ask me again" shows the question again.
- To change which pages each answer shows, edit `PATHS` in `soup.js`. Each entry is `[ring, start]`. Use the same values as in `BITS`.
- To change the words over the bowl, edit `COPY` in `dream.js`.

### The lettering: Lucid Reverie

The question, the answers and the heading over the bowl use Lucid Reverie. Lucid Reverie is not a font file. Each letter is a set of stroke centre lines in `REVERIE` in `dream.js`. The script draws the letters as SVG.

- Coordinates: baseline y = 100, small-letter top y = 55, capital top y = 20, tail bottom y = 140. `w` is the advance width.
- An animated turbulence filter moves the strokes. A gradient in the site colours flows through them.
- Only the letters that the page uses are in `REVERIE`. To use a new word, add its letters first.
- Michael draws the final letters. The template is `art-templates/06_Dream_welcome.psd` in the project files. To use his letters, put each traced letter path in `REVERIE`. Nothing else changes.

### Motion

With "reduce motion" on, or with the soup stopped (the spoon under the bowl), the letters do not move and the answer shows without the animation.

## Security and privacy

- Do not load a font, image or script from a third-party host.
- The page CSP allows fonts and scripts from `'self'` only. Do not add a host to it.
- The textures, frames, button outlines and pointers are inline SVG (data URIs). The CSP allows `data:` for images.
- `spine.js` sends no request. It keeps only its clock value, in `sessionStorage`. It reads no data about the visitor.

## The store: Soup Pantry

The store (`store/`) is the Soup Pantry. It shows each product as a spice jar on a spice rack.

- Each shelf is one category. The shelf has the color of its category.
- Each jar holds one soup ingredient (for example Saffron, Star Anise or Black Pepper). The jar gets its ingredient from the position of the product in the catalog. The list of ingredients is `PANTRY` in `store/app.js`.
- The label on the jar shows the symbol of the product and the name of the ingredient.
- The lid of the jar has the color of the category.
- The top of the page shows a spice rack over a pot of soup. A ladle drips into the pot. A dial shows the heat.
- Do not change the category names in the database. The page shows "Pantry" where a category name has the word "Lab" (for example "Hardware Lab" shows as "Hardware Pantry").

## The showcase: All my work, About me and Contact

The site is the work showcase of Michael. These parts tell a visitor this.

- The welcome question has a small line over it: "LucidSoup · the work showcase of Michael". To change it, edit `dream-who` in `buildGate()` in `dream.js`.
- Under the logo, the line "The work of Michael, Creative Director at LucidSoup" (`.hero-who` in `index.html`).
- Under the bowl, three links: All my work (`#work`), About me (`#about`) and Contact (`#contact`).
- `#work` is a list of all the work, in three groups (Visuals, Music & instruments, Tools). Each card is a link. To add a piece, copy one `<a class="work-card">` and change the link and the words.
- `#about` has an art slot for a self portrait. The soup bowl icon stands in until the drawing comes. Draw it in `07_About_me.psd` (art templates), export it as `/art/about/me.png` (800 x 800, clear background) and change the `src` of `.me-art`.
- `#contact` has one mail link: `mike@shoresonic.com`. There is no form. The site stores nothing that a visitor types.
- The corner menu (`lucid.js`) has All my work, About me and Contact in the "Read" group.

The About me words are a draft. Michael edits them. The text uses only what he said about himself. It does not show his location.
