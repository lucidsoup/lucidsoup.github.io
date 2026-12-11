"""Build the LucidSoup type family from glyphs.py.

Outputs (woff2 + ttf for checks) into the directory named on the command line:
  lucid-vertebra.woff2   display, unicase, segmented stems
  lucid-sinew-400.woff2  text regular
  lucid-sinew-700.woff2  text bold
  lucid-sinew-mono.woff2 monospaced text
"""
import sys, os
from shapely.geometry import LineString, LinearRing, Polygon, box, MultiPolygon
from shapely.geometry.polygon import orient
from shapely.ops import unary_union
from shapely import affinity
from shapely.validation import make_valid
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.ttLib import TTFont

sys.path.insert(0, os.path.dirname(__file__))
import glyphs as GL

OUT = sys.argv[1]
os.makedirs(OUT, exist_ok=True)


def fillet(pts, closed):
    """pts: list of (x,y[,r]). Replace each corner that has r>0 by a quadratic curve."""
    P = [(p[0], p[1], p[2] if len(p) > 2 else 0) for p in pts]
    n = len(P)
    out = []
    for i, (x, y, r) in enumerate(P):
        if r <= 0 or (not closed and (i == 0 or i == n - 1)):
            out.append((x, y)); continue
        px, py, _ = P[i - 1]
        nx, ny, _ = P[(i + 1) % n]
        d1 = ((x - px) ** 2 + (y - py) ** 2) ** .5
        d2 = ((nx - x) ** 2 + (ny - y) ** 2) ** .5
        rr = min(r, d1 * .5, d2 * .5)
        if rr < 1:
            out.append((x, y)); continue
        ax, ay = x + (px - x) * rr / d1, y + (py - y) * rr / d1
        bx, by = x + (nx - x) * rr / d2, y + (ny - y) * rr / d2
        steps = 14
        for k in range(steps + 1):
            t = k / steps
            qx = (1 - t) ** 2 * ax + 2 * (1 - t) * t * x + t * t * bx
            qy = (1 - t) ** 2 * ay + 2 * (1 - t) * t * y + t * t * by
            out.append((qx, qy))
    return out


def geom(spec, s, xform=None):
    parts = []
    for st in spec['strokes']:
        closed = st[-1] == 'close'
        pts = st[:-1] if closed else st
        if xform:
            pts = [xform(p) for p in pts]
        line = fillet(pts, closed)
        if closed:
            g = LinearRing(line).buffer(s / 2, join_style='mitre', mitre_limit=3, quad_segs=8)
        else:
            g = LineString(line).buffer(s / 2, cap_style='flat', join_style='mitre', mitre_limit=3, quad_segs=8)
        parts.append(g)
    for f in spec['fills']:
        pts = [xform(p) if xform else p for p in f]
        parts.append(make_valid(Polygon([(p[0], p[1]) for p in pts])).buffer(0))
    if not parts:
        return None
    g = make_valid(unary_union(parts)).buffer(0)
    if spec['band']:
        lo, hi = spec['band']
        g = g.intersection(box(-2000, lo, 4000, hi))
    for c in spec['cuts']:
        x0, y0, x1, y1 = c
        if xform:
            (x0, y0), (x1, y1) = xform((x0, y0)), xform((x1, y1))
        g = g.difference(box(min(x0, x1), y0, max(x0, x1), y1))
    return g


def polys(g):
    if g is None or g.is_empty:
        return []
    if isinstance(g, Polygon):
        return [g]
    return [p for p in getattr(g, 'geoms', []) if isinstance(p, Polygon)] + \
        [q for p in getattr(g, 'geoms', []) if not isinstance(p, Polygon) for q in polys(p)]


def draw(g):
    pen = TTGlyphPen(None)
    for p in polys(g):
        p = orient(p.simplify(0.8, preserve_topology=True), sign=-1.0)
        if p.is_empty or p.area < 40:
            continue
        rings = [p.exterior] + list(p.interiors)
        for r in rings:
            c = [(round(x), round(y)) for x, y in list(r.coords)[:-1]]
            dedup = [c[0]] + [q for a, q in zip(c, c[1:]) if q != a]
            if len(dedup) < 3:
                continue
            pen.moveTo(dedup[0])
            for q in dedup[1:]:
                pen.lineTo(q)
            pen.closePath()
    return pen.glyph()


def segment(g, levels, gap):
    """Vertebra joints: remove thin zig-zag bands so each stem reads as a stack
    of interlocking bones, each joint showing a chevron."""
    if g is None:
        return g
    amp, per = 26, 150
    for y in levels:
        pts, x, up = [], -300.0, True
        while x < 2600:
            pts.append((x, y + (amp if up else -amp) / 2))
            x += per / 2; up = not up
        g = g.difference(LineString(pts).buffer(gap / 2, cap_style='flat', join_style='mitre', mitre_limit=4))
    return g


def make(name, style, weight, s, wide=1.0, mono=None, display=False, file=None):
    sk = GL.build(s, wide)
    # composed double quotes
    for base, new in (('quoteleft', 'quoteleft2'), ('quoteright', 'quoteright2')):
        b = sk[base]; d = b['w']
        sk[new] = dict(w=d * 2 + 70, strokes=[], cuts=[], rings=[], band=b['band'],
                       fills=b['fills'] + [[(x + d + 70, y) for x, y in f] for f in b['fills']])
    cmap = dict(GL.CMAP)
    if display:
        for c in 'abcdefghijklmnopqrstuvwxyz':
            cmap[c] = c.upper()
    order = ['.notdef'] + sorted(set(cmap.values()))
    glyf, hmtx = {}, {}
    side = 52 if display else int(28 + s * .18)
    levels = [GL.CAP * f for f in (.17, .33, .67, .83)]
    for gn in order:
        if gn == '.notdef':
            pen = TTGlyphPen(None)
            for pts in ([(60, 0), (60, 700), (440, 700), (440, 0)], [(110, 50), (390, 50), (390, 650), (110, 650)]):
                pen.moveTo(pts[0]); [pen.lineTo(p) for p in pts[1:]]; pen.closePath()
            glyf[gn] = pen.glyph(); hmtx[gn] = (500, 60); continue
        spec = sk[gn]
        xform = None
        if mono:
            w = spec['w']
            k = min(1.0, (mono - 2 * side) / max(w, 1))
            xform = (lambda k: (lambda p: (p[0] * k,) + tuple(p[1:])))(k)
        try:
            g = geom(spec, s, xform)
        except Exception as e:
            raise SystemExit(f'{name} {gn}: {e}')
        if display and gn not in ('period', 'comma', 'colon', 'semicolon', 'hyphen', 'endash', 'emdash', 'minus',
                                  'quotesingle', 'quotedbl', 'quoteleft', 'quoteright', 'quoteleft2', 'quoteright2',
                                  'bullet', 'periodcentered', 'ellipsis', 'triagrt', 'star4', 'underscore', 'space'):
            g = segment(g, levels, 22)
        if g is None or g.is_empty:
            glyf[gn] = TTGlyphPen(None).glyph()
            adv = mono or int(spec['w'] + side * 2)
            hmtx[gn] = (adv, 0); continue
        x0, _, x1, _ = g.bounds
        if mono:
            shift = (mono - (x1 - x0)) / 2 - x0
            adv = mono
        else:
            shift = side - x0
            adv = int(round(x1 - x0 + 2 * side))
        g = affinity.translate(g, xoff=shift)
        gl = draw(g)
        glyf[gn] = gl
        hmtx[gn] = (adv, int(round(side if not mono else (mono - (x1 - x0)) / 2)))
    fb = FontBuilder(1000, isTTF=True)
    fb.setupGlyphOrder(order)
    fb.setupCharacterMap({ord(c): g for c, g in cmap.items()})
    fb.setupGlyf(glyf)
    # recompute lsb from real bounds
    gt = fb.font['glyf']
    met = {}
    for gn in order:
        gg = gt[gn]
        gg.recalcBounds(gt)
        met[gn] = (hmtx[gn][0], getattr(gg, 'xMin', 0) if gg.numberOfContours else 0)
    fb.setupHorizontalMetrics(met)
    fb.setupHorizontalHeader(ascent=930, descent=-270)
    full = f"{name} {style}".strip()
    fb.setupNameTable(dict(familyName=name, styleName=style, uniqueFontIdentifier=f"LucidSoup:{full.replace(' ', '')}:2026",
                           fullName=full, psName=full.replace(' ', ''), version="Version 1.000",
                           copyright="Copyright 2026 LucidSoup. Drawn for lucidsoup.com.",
                           designer="LucidSoup", vendorURL="https://lucidsoup.com/"))
    fb.setupOS2(sTypoAscender=780, sTypoDescender=-220, sTypoLineGap=200, usWinAscent=930, usWinDescent=270,
                usWeightClass=weight, sxHeight=GL.XH, sCapHeight=GL.CAP, achVendID='LSUP', fsType=0,
                fsSelection=(0x20 if weight >= 700 else 0x40))
    fb.setupPost(isFixedPitch=1 if mono else 0)
    fb.setupHead(unitsPerEm=1000, created=3880000000, modified=3880000000, macStyle=(1 if weight >= 700 else 0))
    ttf = os.path.join(OUT, file + '.ttf')
    fb.save(ttf)
    f = TTFont(ttf)
    f.flavor = 'woff2'
    f.save(os.path.join(OUT, file + '.woff2'))
    return ttf


fonts = [
    make('Lucid Vertebra', 'Regular', 400, 150, wide=1.16, display=True, file='lucid-vertebra'),
    make('Lucid Sinew', 'Regular', 400, 76, file='lucid-sinew-400'),
    make('Lucid Sinew', 'Bold', 700, 122, file='lucid-sinew-700'),
    make('Lucid Sinew Mono', 'Regular', 400, 72, mono=600, file='lucid-sinew-mono'),
]
for t in fonts:
    print(t, os.path.getsize(t.replace('.ttf', '.woff2')))
