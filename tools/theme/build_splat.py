"""Build splat.css: the soup-splatter outline for every button on lucidsoup.com.

Run from the repository root:
    python3 tools/theme/build_splat.py tools/theme/splat.template.css > splat.css

The drawing is a 9-slice image for CSS border-image, slice 36. The ring
centre line is 18 units in from each edge. The top and bottom middle parts
are 224 units long and the side middle parts are 112 units long. The wobble
of each part is zero at both ends, so a 'round' repeat gives a seamless ring
on a button of any size.
"""
import math, random, sys
from urllib.parse import quote
from shapely.geometry import Point, box
from shapely.ops import unary_union

S, C = 36, 18                  # slice, ring centre line
LH, LV = 224, 112              # middle length: top/bottom, left/right
W, H = 2 * S + LH, 2 * S + LV  # image size
RES = 10                       # circle resolution (quarter segments)

def place(edge, u, off):
    """Local (u 0..1 along the middle part, off outward) to image coords."""
    if edge == 'top':    return (S + u * LH, C - off)
    if edge == 'bottom': return (W - S - u * LH, H - C + off)
    if edge == 'right':  return (W - C + off, S + u * LV)
    if edge == 'left':   return (C - off, H - S - u * LV)

def wob(u, waves, phase):
    return (1.7 * math.sin(2 * math.pi * waves * u) * math.cos(phase)
            + 1.0 * math.sin(2 * math.pi * (waves + 1) * u) * math.sin(phase))

def width(u, waves, phase):
    return 3.3 + 2.4 * math.sin(math.pi * waves * u + phase * 0) ** 2 * (0.55 + 0.45 * math.cos(phase * 1.7))

def disc(x, y, r):
    return Point(x, y).buffer(r, RES)

def build(seed=11):
    rnd = random.Random(seed)
    parts, hi = [], []
    region = {'top': box(S, 0, W - S, S), 'bottom': box(S, H - S, W - S, H),
              'left': box(0, S, S, H - S), 'right': box(W - S, S, W, H - S)}
    for idx, edge in enumerate(['top', 'right', 'bottom', 'left']):
        horiz = edge in ('top', 'bottom')
        L = LH if horiz else LV
        waves = 4 if horiz else 2
        phase = 0.7 + idx * 1.3
        g = []
        steps = int(L * 1.5)
        for i in range(steps + 1):
            u = i / steps
            g.append(disc(*place(edge, u, wob(u, waves, phase)), width(u, waves, phase)))
        # bulges: wet lumps on the ring
        for _ in range(4 if horiz else 2):
            u = rnd.uniform(0.1, 0.9)
            r = rnd.uniform(4.6, 6.6)
            x, y = place(edge, u, wob(u, waves, phase) + rnd.uniform(-.5, .5))
            g.append(disc(x, y, r))
            hi.append((x - r * .3, y - r * .35, r * .3))
        # spray: droplets outside the ring
        for _ in range(10 if horiz else 5):
            r = rnd.uniform(0.9, 2.6)
            u = rnd.uniform(0.03 + r / L, 0.97 - r / L)
            g.append(disc(*place(edge, u, rnd.uniform(7.5, 16.4 - r)), r))
        # drips: they hang out of the bottom edge; short ones on the sides
        drips = {'bottom': [(0.27, 13.8), (0.64, 8.5)], 'left': [(0.58, 6.5)], 'right': [(0.33, 7.5)]}.get(edge, [])
        for u0, length in drips:
            for j in range(30):
                s = j / 29
                g.append(disc(*place(edge, u0 + 0.004 * math.sin(s * 3), 1.5 + s * length), 3.4 - 1.6 * s))
            g.append(disc(*place(edge, u0 + 0.004 * math.sin(3), 2.2 + length), 3.0 if edge == 'bottom' else 2.2))
        parts.append(unary_union(g).intersection(region[edge]))
    corners = [((S, S), math.pi, 1.5 * math.pi, box(0, 0, S, S)),
               ((W - S, S), 1.5 * math.pi, 2 * math.pi, box(W - S, 0, W, S)),
               ((W - S, H - S), 0, 0.5 * math.pi, box(W - S, H - S, W, H)),
               ((S, H - S), 0.5 * math.pi, math.pi, box(0, H - S, S, H))]
    for k, ((cx, cy), a0, a1, reg) in enumerate(corners):
        g = []
        for i in range(61):
            v = i / 60
            a = a0 + (a1 - a0) * v
            g.append(disc(cx + 18 * math.cos(a), cy + 18 * math.sin(a), 3.3 + 2.0 * math.sin(math.pi * v) ** 2))
        am = (a0 + a1) / 2 + rnd.uniform(-.3, .3)
        bx, by = cx + 18 * math.cos(am), cy + 18 * math.sin(am)
        big = rnd.uniform(6.2, 7.6) if k % 2 == 0 else rnd.uniform(4.8, 6.0)
        g.append(disc(bx, by, big))
        for j in range(5):
            la = am + rnd.uniform(-1.4, 1.4)
            d = big + rnd.uniform(0.3, 2.4)
            g.append(disc(bx + d * math.cos(la), by + d * math.sin(la), rnd.uniform(1.4, 3.0)))
        hi.append((bx - big * .3, by - big * .35, big * .3))
        x0, y0, x1, y1 = reg.bounds
        for j in range(9):
            la = am + rnd.uniform(-.9, .9)
            d = big + rnd.uniform(4, 13)
            r = rnd.uniform(.8, 2.2)
            px, py = bx + d * math.cos(la), by + d * math.sin(la)
            if x0 + r < px < x1 - r and y0 + r < py < y1 - r:
                g.append(disc(px, py, r))
        parts.append(unary_union(g).intersection(reg))
    return unary_union(parts).simplify(0.12, preserve_topology=True), hi

def path_of(geom):
    out = []
    for p in getattr(geom, 'geoms', [geom]):
        if p.is_empty or p.geom_type != 'Polygon':
            continue
        for ring in [p.exterior] + list(p.interiors):
            c = list(ring.coords)[:-1]
            pts = [f'{round(x, 1):g} {round(y, 1):g}' for x, y in c]
            out.append('M' + ' '.join(pts) + 'Z')
    return ''.join(out)

def svg(shape, hi):
    d = path_of(shape)
    hl = ''.join(f"<ellipse cx='{x:.1f}' cy='{y:.1f}' rx='{r:.1f}' ry='{r * .7:.1f}'/>" for x, y, r in hi)
    return (f"<svg xmlns='http://www.w3.org/2000/svg' width='{W}' height='{H}' viewBox='0 0 {W} {H}'>"
            f"<defs><linearGradient id='g' gradientUnits='userSpaceOnUse' x1='0' y1='0' x2='{W}' y2='{H}'>"
            "<stop offset='0' stop-color='#e84393'/><stop offset='.5' stop-color='#8a5cf6'/><stop offset='1' stop-color='#2ec4b6'/></linearGradient></defs>"
            f"<path d='{d}' fill='url(#g)'/>"
            f"<g fill='#f6f1fa' fill-opacity='.5'>{hl}</g></svg>")

def uri(s):
    return 'url("data:image/svg+xml,' + quote(' '.join(s.split()), safe=" =:/'-.,();") + '")'

if __name__ == '__main__':
    shape, hi = build()
    art = svg(shape, hi)
    if len(sys.argv) > 2:
        open(sys.argv[2], 'w').write(art)
    sys.stdout.write(open(sys.argv[1]).read().replace('@@SPLAT@@', uri(art)))
