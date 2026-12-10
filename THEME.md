# Chroma Vein theme (biomechanical cut)

This document tells you how the site theme works and how to change it.
It is written in ASD-STE100 Simplified Technical English.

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

All fonts are on this site, in `/fonts`. No page sends a request to a font service.

| Token             | Face            | Use                          |
|-------------------|-----------------|------------------------------|
| `--lucid-display` | Audiowide       | Headings and the wordmark.   |
| `--lucid-sans`    | Exo 2           | Body text.                   |
| `--lucid-mono`    | Share Tech Mono | Labels, readouts and code.   |
| (store only)      | Rubik Wet Paint | The Soup Lab drip headings.  |

The licence of each face is the SIL Open Font License 1.1. The licence texts are in `/fonts/OFL-*.txt`.

## Files

- `lucid.css` holds the palette tokens and imports `fonts.css`.
- `fonts.css` declares the self-hosted faces.
- `chroma.css` holds the biomechanical layer:
  - a vertebral column on the left and right sides of the window,
  - ribbed cables and organic veins behind the content,
  - film grain over the content,
  - an iridescent chrome edge and a ribbed strip on each pane,
  - a chrome fill on the wordmark and page titles.

Each themed page links `chroma.css` as its last stylesheet. Thus its rules win over the page's own `<style>` block.

## Pages

These pages use the full theme: `index.html`, `gallery.html`, `playground.html`, `plugins.html`, `sp404.html`, `watch.html`, `drumseek.html`, `admin.html`, `store/index.html` and `store/admin.html`.

SynthSoup, BlackboxFX and the video synth keep their own interiors. They get the new palette only in the shared chrome (menu and Stack).

## How to change the theme

1. To change a colour, change the token in `lucid.css` and the `--chroma-*` token in `chroma.css`.
2. Do a contrast check of each text colour against `#23192D`. Keep 4.5:1 or more.
3. To change a texture, edit the SVG in `chroma.css`. Encode `#` as `%23` in a data URI.
4. Increase the `?v=` value on each link to a stylesheet that you change. This removes the old copy from browser caches.

## Security and privacy

- Do not load a font, image or script from a third-party host.
- The page CSP allows fonts from `'self'` only. Do not add a font host to it.
- The textures are inline SVG (data URIs). The CSP allows `data:` for images.
