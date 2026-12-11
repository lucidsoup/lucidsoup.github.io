"""Skeleton definitions for the LucidSoup custom type family.

Every glyph is a set of stroke centre-lines. A vertex may carry a corner
radius as a third value; the corner is replaced by a quadratic curve, which
gives the squared-off 'squircle' look. Fills (filled polygons) are allowed
for a few symbols. Cuts are boxes that are removed after the strokes are
thickened.

Coordinates: UPM 1000, cap 700, x-height 520, ascender 740, descender -190.
"""
CAP, XH, ASC, DSC = 700, 520, 740, -190


def G(width, strokes=(), fills=(), cuts=(), band=None, rings=()):
    return dict(w=width, strokes=list(strokes), fills=list(fills), cuts=list(cuts),
                band=band, rings=list(rings))


def ring(x0, y0, x1, y1, r):
    """Closed rounded box on centre-lines."""
    return [(x0, y0, r), (x1, y0, r), (x1, y1, r), (x0, y1, r), 'close']


def build(s, wide=1.0):
    """Return glyph skeletons for stroke weight s. wide scales letter widths."""
    h = s / 2.0
    g = {}

    def W(v):
        return v * wide

    # vertical guide centres
    def caps():
        B, T = h, CAP - h
        M = CAP / 2.0
        out = {}
        R = 150 if s < 120 else 170

        def box(w):
            return h, W(w) - h  # left/right centre x
        w = 560; L, Rr = box(w)
        out['A'] = G(W(w), [[(L, 0), (L, T, R), (Rr, T, R), (Rr, 0)], [(L, CAP * .42), (Rr, CAP * .42)]], band=(0, CAP))
        w = 560; L, Rr = box(w)
        out['B'] = G(W(w), [[(L, B), (L, T), (Rr - 20, T, R * .6), (Rr - 20, M, R * .6), (L, M)],
                            [(L, M), (Rr, M, R * .7), (Rr, B, R * .7), (L, B), 'close']])
        w = 560; L, Rr = box(w)
        out['C'] = G(W(w), [ring(L, B, Rr, T, R)], cuts=[(W(w) * .55, CAP * .31, W(w) + 50, CAP * .69)])
        w = 580; L, Rr = box(w)
        out['D'] = G(W(w), [[(L, B), (Rr, B, R), (Rr, T, R), (L, T), 'close']])
        w = 520; L, Rr = box(w)
        out['E'] = G(W(w), [[(W(w), T), (L, T, R * .8), (L, B, R * .8), (W(w), B)], [(L, M), (W(w) * .82, M)]], band=(0, CAP))
        out['F'] = G(W(w), [[(W(w), T), (L, T, R * .8), (L, 0)], [(L, M), (W(w) * .82, M)]], band=(0, CAP))
        w = 580; L, Rr = box(w)
        out['G'] = G(W(w), [ring(L, B, Rr, T, R), [(W(w) * .52, CAP * .44), (Rr, CAP * .44)]],
                     cuts=[(W(w) * .5, CAP * .44 + h, W(w) + 50, CAP * .7)])
        w = 580; L, Rr = box(w)
        out['H'] = G(W(w), [[(L, 0), (L, CAP)], [(Rr, 0), (Rr, CAP)], [(L, M), (Rr, M)]], band=(0, CAP))
        out['I'] = G(s, [[(h, 0), (h, CAP)]], band=(0, CAP))
        w = 500; L, Rr = box(w)
        out['J'] = G(W(w), [[(Rr, CAP), (Rr, B, R), (L, B, R), (L, CAP * .3)]], band=(0, CAP))
        w = 560; L, Rr = box(w)
        out['K'] = G(W(w), [[(L, 0), (L, CAP)], [(L, CAP * .42), (W(w) + 10, CAP)],
                            [(L + (W(w) - L) * .36, CAP * .42 + (CAP * .58) * .36), (W(w) + 10, 0)]], band=(0, CAP))
        w = 500; L, Rr = box(w)
        out['L'] = G(W(w), [[(L, CAP), (L, B, R * .8), (W(w), B)]], band=(0, CAP))
        w = 720; L, Rr = box(w)
        out['M'] = G(W(w), [[(L, 0), (L, T, R * .5), (W(w) / 2, CAP * .32), (Rr, T, R * .5), (Rr, 0)]], band=(0, CAP))
        w = 600; L, Rr = box(w)
        out['N'] = G(W(w), [[(L, 0), (L, T, R * .4), (Rr, B, R * .4), (Rr, CAP)]], band=(0, CAP))
        w = 620; L, Rr = box(w)
        out['O'] = G(W(w), [ring(L, B, Rr, T, R)])
        w = 560; L, Rr = box(w)
        out['P'] = G(W(w), [[(L, 0), (L, T), (Rr, T, R * .75), (Rr, CAP * .42, R * .75), (L, CAP * .42)]], band=(0, CAP))
        w = 620; L, Rr = box(w)
        out['Q'] = G(W(w), [ring(L, B, Rr, T, R), [(W(w) * .58, CAP * .26), (W(w) + 40, -60)]], band=(-90, CAP))
        w = 560; L, Rr = box(w)
        out['R'] = G(W(w), [[(L, 0), (L, T), (Rr, T, R * .75), (Rr, CAP * .44, R * .75), (L, CAP * .44)],
                            [(W(w) * .5, CAP * .44), (W(w) + 10, 0)]], band=(0, CAP))
        w = 560; L, Rr = box(w)
        out['S'] = G(W(w), [[(W(w), T), (L, T, R * .85), (L, M, R * .85), (Rr, M, R * .85), (Rr, B, R * .85), (0, B)]], band=(0, CAP))
        w = 560; L, Rr = box(w)
        out['T'] = G(W(w), [[(0, T), (W(w), T)], [(W(w) / 2, T), (W(w) / 2, 0)]], band=(0, CAP))
        w = 580; L, Rr = box(w)
        out['U'] = G(W(w), [[(L, CAP), (L, B, R), (Rr, B, R), (Rr, CAP)]], band=(0, CAP))
        w = 600
        out['V'] = G(W(w), [[(0, CAP + 40), (W(w) / 2, -20), (W(w), CAP + 40)]], band=(0, CAP))
        w = 860
        out['W'] = G(W(w), [[(0, CAP + 40), (W(w) * .25, -20), (W(w) * .5, CAP * .7), (W(w) * .75, -20), (W(w), CAP + 40)]], band=(0, CAP))
        w = 600
        out['X'] = G(W(w), [[(0, CAP + 30), (W(w), -30)], [(0, -30), (W(w), CAP + 30)]], band=(0, CAP))
        out['Y'] = G(W(w), [[(0, CAP + 30), (W(w) / 2, CAP * .44)], [(W(w), CAP + 30), (W(w) / 2, CAP * .44), (W(w) / 2, 0)]], band=(0, CAP))
        w = 560
        out['Z'] = G(W(w), [[(0, T), (W(w) - h * .2, T), (h * .2, B), (W(w), B)]], band=(0, CAP))
        return out

    def lower():
        B, X, A, D = h, XH - h, ASC - h, DSC + h
        r = 115 if s < 120 else 130
        out = {}

        def box(w):
            return h, W(w) - h
        w = 500; L, Rr = box(w)
        out['a'] = G(W(w), [ring(L, B, Rr, X, r), [(Rr, X), (Rr, 0)]], band=(0, XH))
        out['b'] = G(W(w), [ring(L, B, Rr, X, r), [(L, ASC), (L, B)]], band=(0, ASC))
        out['c'] = G(W(w) - 20, [ring(L, B, Rr - 20, X, r)], cuts=[((W(w) - 20) * .55, XH * .33, W(w) + 50, XH * .67)])
        out['d'] = G(W(w), [ring(L, B, Rr, X, r), [(Rr, ASC), (Rr, B)]], band=(0, ASC))
        out['e'] = G(W(w), [ring(L, B, Rr, X, r), [(L, XH * .5), (Rr, XH * .5)]],
                     cuts=[(W(w) * .55, XH * .17, W(w) + 50, XH * .5 - h)])
        w = 340; L, Rr = box(w)
        out['f'] = G(W(w), [[(W(w) * .36, 0), (W(w) * .36, A, r * .8), (W(w), A)], [(0, X), (W(w) * .86, X)]], band=(0, ASC))
        w = 500; L, Rr = box(w)
        out['g'] = G(W(w), [ring(L, B, Rr, X, r), [(Rr, XH), (Rr, D, r), (L - h * .3, D)]], band=(DSC, XH))
        out['h'] = G(W(w), [[(L, ASC), (L, 0)], [(L, X), (Rr, X, r), (Rr, 0)]], band=(0, ASC))
        out['i'] = G(s, [[(h, 0), (h, XH)]], fills=[[(0, XH + 70), (s, XH + 70), (s, XH + 70 + s), (0, XH + 70 + s)]], band=(0, ASC))
        w = 260
        out['j'] = G(W(w), [[(W(w) - h, XH), (W(w) - h, D, r * .8), (0, D)]],
                     fills=[[(W(w) - s, XH + 70), (W(w), XH + 70), (W(w), XH + 70 + s), (W(w) - s, XH + 70 + s)]], band=(DSC, ASC))
        w = 480; L, Rr = box(w)
        out['k'] = G(W(w), [[(L, ASC), (L, 0)], [(L, XH * .38), (W(w) + 10, XH)],
                            [(L + (W(w) - L) * .4, XH * .38 + XH * .62 * .4), (W(w) + 10, 0)]], band=(0, ASC))
        w = 210
        out['l'] = G(W(w), [[(h, ASC), (h, B, r * .6), (W(w), B)]], band=(0, ASC))
        w = 780; L, Rr = box(w)
        mid = W(w) / 2
        out['m'] = G(W(w), [[(L, 0), (L, XH)], [(L, X), (mid, X, r * .8), (mid, 0)], [(mid, X), (Rr, X, r * .8), (Rr, 0)]], band=(0, XH))
        w = 500; L, Rr = box(w)
        out['n'] = G(W(w), [[(L, 0), (L, XH)], [(L, X), (Rr, X, r), (Rr, 0)]], band=(0, XH))
        out['o'] = G(W(w), [ring(L, B, Rr, X, r)])
        out['p'] = G(W(w), [ring(L, B, Rr, X, r), [(L, X), (L, DSC)]], band=(DSC, XH))
        out['q'] = G(W(w), [ring(L, B, Rr, X, r), [(Rr, X), (Rr, DSC)]], band=(DSC, XH))
        w = 380; L, Rr = box(w)
        out['r'] = G(W(w), [[(L, 0), (L, XH)], [(L, X), (Rr, X, r), (Rr, XH * .7)]], band=(0, XH))
        w = 460; L, Rr = box(w)
        out['s'] = G(W(w), [[(W(w), X), (L, X, r * .75), (L, XH / 2, r * .75), (Rr, XH / 2, r * .75), (Rr, B, r * .75), (0, B)]], band=(0, XH))
        w = 360; L, Rr = box(w)
        out['t'] = G(W(w), [[(W(w) * .36, ASC * .92), (W(w) * .36, B, r * .8), (W(w), B)], [(0, X), (W(w) * .9, X)]], band=(0, ASC))
        w = 500; L, Rr = box(w)
        out['u'] = G(W(w), [[(L, XH), (L, B, r), (Rr, B)], [(Rr, XH), (Rr, 0)]], band=(0, XH))
        w = 500
        out['v'] = G(W(w), [[(0, XH + 40), (W(w) / 2, -20), (W(w), XH + 40)]], band=(0, XH))
        w = 760
        out['w'] = G(W(w), [[(0, XH + 40), (W(w) * .25, -20), (W(w) * .5, XH * .7), (W(w) * .75, -20), (W(w), XH + 40)]], band=(0, XH))
        w = 500
        out['x'] = G(W(w), [[(0, XH + 30), (W(w), -30)], [(0, -30), (W(w), XH + 30)]], band=(0, XH))
        k = (W(w) / 2) / (XH + 20)
        out['y'] = G(W(w), [[(0, XH + 40), (W(w) / 2, -20)], [(W(w), XH + 40), (W(w) / 2 + (W(w) / 2) * (DSC - 20) / (XH + 20) - 0, DSC - 20)]], band=(DSC, XH))
        w = 460
        out['z'] = G(W(w), [[(0, X), (W(w) - h * .2, X), (h * .2, B), (W(w), B)]], band=(0, XH))
        return out

    def figures():
        B, T, M = h, CAP - h, CAP / 2.0
        R = 140 if s < 120 else 160
        out = {}
        w = 560
        L, Rr = h, w - h
        out['zero'] = G(w, [ring(L, B, Rr, T, R), [(w * .34, CAP * .3), (w * .66, CAP * .7)]])
        out['one'] = G(w, [[(w * .2, CAP * .78), (w * .54, CAP + 20)], [(w * .54, CAP), (w * .54, 0)]], band=(0, CAP))
        out['two'] = G(w, [[(0, T), (Rr, T, R * .8), (Rr, M, R * .8), (L, M, R * .8), (L, B), (w, B)]], band=(0, CAP))
        out['three'] = G(w, [[(0, T), (Rr, T, R * .8), (Rr, B, R * .8), (0, B)], [(w * .26, M), (Rr, M)]], band=(0, CAP))
        out['four'] = G(w, [[(L, CAP), (L, CAP * .36), (w, CAP * .36)], [(w * .72, CAP * .62), (w * .72, 0)]], band=(0, CAP))
        out['five'] = G(w, [[(w, T), (L, T), (L, CAP * .56), (Rr, CAP * .56, R * .8), (Rr, B, R * .8), (0, B)]], band=(0, CAP))
        out['six'] = G(w, [[(w, T), (L, T, R * .8), (L, B, R * .8), (Rr, B, R * .8), (Rr, CAP * .56, R * .8), (L, CAP * .56)]], band=(0, CAP))
        out['seven'] = G(w, [[(0, T), (Rr, T, R * .3), (w * .3, -40)]], band=(0, CAP))
        out['eight'] = G(w, [ring(L + 20, M, Rr - 20, T, R * .7), ring(L, B, Rr, M, R * .8)])
        out['nine'] = G(w, [[(0, B), (Rr, B, R * .8), (Rr, T, R * .8), (L, T, R * .8), (L, CAP * .44, R * .8), (Rr, CAP * .44)]], band=(0, CAP))
        return out

    def symbols():
        out = {}
        d = s * 1.15  # dot size

        def dot(x, y):
            return [(x, y), (x + d, y), (x + d, y + d), (x, y + d)]
        out['space'] = G(260)
        out['period'] = G(d, fills=[dot(0, 0)])
        out['comma'] = G(d, fills=[[(0, 0), (d, 0), (d, d), (d * .3, -d * .9), (0, -d * .9)]], band=(-200, 200))
        out['colon'] = G(d, fills=[dot(0, 0), dot(0, XH - d)])
        out['semicolon'] = G(d, fills=[[(0, 0), (d, 0), (d, d), (d * .3, -d * .9), (0, -d * .9)], dot(0, XH - d)], band=(-200, ASC))
        out['exclam'] = G(d, [[(d / 2, CAP), (d / 2, d * 1.9)]], fills=[dot(0, 0)], band=(0, CAP))
        w = 500
        out['question'] = G(w, [[(h, CAP * .72), (h, CAP - h, 120), (w - h, CAP - h, 120), (w - h, CAP * .52, 110), (w / 2, CAP * .52, 60), (w / 2, d * 1.9)]],
                            fills=[[(w / 2 - d / 2, 0), (w / 2 + d / 2, 0), (w / 2 + d / 2, d), (w / 2 - d / 2, d)]], band=(0, CAP))
        out['quotesingle'] = G(s, [[(h, CAP), (h, CAP * .7)]], band=(0, CAP))
        out['quotedbl'] = G(s * 2.6, [[(h, CAP), (h, CAP * .7)], [(s * 2.6 - h, CAP), (s * 2.6 - h, CAP * .7)]], band=(0, CAP))
        tick = [[(0, CAP * .66), (d, CAP * .66), (d, CAP), (0, CAP)]]
        out['quoteright'] = G(d, fills=[[(0, CAP - d), (d, CAP - d), (d, CAP), (0, CAP)], [(d * .45, CAP - d), (d, CAP - d), (d * .3, CAP - d * 1.9), (0, CAP - d * 1.9)]], band=(0, CAP))
        out['quoteleft'] = G(d, fills=[[(0, CAP - d * 1.9), (d, CAP - d * 1.9), (d, CAP - d * .9), (0, CAP - d * .9)], [(d * .7, CAP - d * .9), (d, CAP), (0, CAP), (0, CAP - d * .9)]], band=(0, CAP))
        out['hyphen'] = G(320, [[(0, CAP * .43), (320, CAP * .43)]])
        out['endash'] = G(520, [[(0, CAP * .43), (520, CAP * .43)]])
        out['emdash'] = G(900, [[(0, CAP * .43), (900, CAP * .43)]])
        out['minus'] = G(540, [[(30, CAP * .47), (510, CAP * .47)]])
        out['underscore'] = G(540, [[(0, -100), (540, -100)]])
        out['plus'] = G(540, [[(30, CAP * .47), (510, CAP * .47)], [(270, CAP * .47 - 240), (270, CAP * .47 + 240)]])
        out['equal'] = G(540, [[(30, CAP * .34), (510, CAP * .34)], [(30, CAP * .6), (510, CAP * .6)]])
        out['multiply'] = G(500, [[(60, CAP * .2), (440, CAP * .74)], [(60, CAP * .74), (440, CAP * .2)]])
        out['less'] = G(500, [[(470, CAP * .8), (40, CAP * .47), (470, CAP * .14)]])
        out['greater'] = G(500, [[(30, CAP * .8), (460, CAP * .47), (30, CAP * .14)]])
        out['slash'] = G(420, [[(0, -60), (420, CAP + 60)]], band=(-60, CAP + 30))
        out['backslash'] = G(420, [[(0, CAP + 60), (420, -60)]], band=(-60, CAP + 30))
        out['bar'] = G(s, [[(h, -160), (h, ASC + 40)]])
        out['parenleft'] = G(290, [[(290, ASC + 20), (h, ASC + 20 - h, 140), (h, DSC + h, 140), (290, DSC + h)]], band=(DSC, ASC + 20 + h))
        out['parenright'] = G(290, [[(0, ASC + 20 - h), (290 - h, ASC + 20 - h, 140), (290 - h, DSC + h, 140), (0, DSC + h)]], band=(DSC, ASC + 20 + h))
        out['bracketleft'] = G(270, [[(270, ASC + 20 - h), (h, ASC + 20 - h), (h, DSC + h), (270, DSC + h)]])
        out['bracketright'] = G(270, [[(0, ASC + 20 - h), (270 - h, ASC + 20 - h), (270 - h, DSC + h), (0, DSC + h)]])
        out['braceleft'] = G(330, [[(330, ASC + 20 - h), (170, ASC + 20 - h, 70), (170, CAP * .47), (0, CAP * .47), (170, CAP * .47), (170, DSC + h, 70), (330, DSC + h)]])
        out['braceright'] = G(330, [[(0, ASC + 20 - h), (160, ASC + 20 - h, 70), (160, CAP * .47), (330, CAP * .47), (160, CAP * .47), (160, DSC + h, 70), (0, DSC + h)]])
        w = 620
        out['numbersign'] = G(w, [[(w * .32, -10), (w * .42, CAP + 10)], [(w * .62, -10), (w * .72, CAP + 10)], [(0, CAP * .3), (w, CAP * .3)], [(0, CAP * .64), (w, CAP * .64)]], band=(0, CAP))
        out['dollar'] = G(560, [[(560, CAP - h - 40), (h, CAP - h - 40, 120), (h, CAP / 2, 120), (560 - h, CAP / 2, 120), (560 - h, h + 40, 120), (0, h + 40)],
                                [(280, -90), (280, CAP + 90)]], band=(-90, CAP + 90))
        out['percent'] = G(720, [ring(h, CAP * .6, 250, CAP - h, 70), ring(470, h, 720 - h, CAP * .4, 70), [(100, -20), (620, CAP + 20)]], band=(0, CAP))
        out['asciicircum'] = G(480, [[(30, CAP * .5), (240, CAP), (450, CAP * .5)]], band=(0, CAP))
        out['asterisk'] = G(460, [[(230, CAP * .46), (230, CAP)], [(30, CAP * .86), (430, CAP * .6)], [(30, CAP * .6), (430, CAP * .86)]], band=(0, CAP + 10))
        out['ampersand'] = G(640, [ring(80, CAP * .55, 420, CAP - h, 90), [(80 + 20, CAP * .55), (h, CAP * .45, 110), (h, h, 110), (520, h, 110), (520, CAP * .48)], [(150, CAP * .55), (660, -40)]], band=(0, CAP))
        out['at'] = G(780, [[(560, h), (h, h, 180), (h, CAP - h, 180), (780 - h, CAP - h, 180), (780 - h, CAP * .2, 80), (560, CAP * .2)],
                             ring(260, CAP * .2, 560, CAP * .62, 80)], band=(-10, CAP))
        out['asciitilde'] = G(520, [[(20, CAP * .4), (150, CAP * .56, 60), (370, CAP * .38, 60), (500, CAP * .54)]])
        out['grave'] = G(260, [[(0, CAP + 40), (260, CAP * .78)]], band=(CAP * .7, CAP))
        out['ellipsis'] = G(d * 3 + 120, fills=[dot(0, 0), dot(d + 60, 0), dot(2 * d + 120, 0)])
        out['periodcentered'] = G(d, fills=[dot(0, CAP * .42)])
        out['bullet'] = G(d * 1.8, fills=[[(0, CAP * .3), (d * 1.8, CAP * .3), (d * 1.8, CAP * .3 + d * 1.8), (0, CAP * .3 + d * 1.8)]])
        out['degree'] = G(300, [ring(h, CAP * .62, 300 - h, CAP - h, 60)])
        out['ordmasculine'] = G(300, [ring(h, CAP * .55, 300 - h, CAP - h, 60), [(0, CAP * .42), (300, CAP * .42)]])
        out['copyright'] = G(800, [ring(h, h, 800 - h, CAP - h, 200), [(560, CAP * .62), (270, CAP * .62, 60), (270, CAP * .38, 60), (560, CAP * .38)]])
        a = CAP * .47
        out['arrowright'] = G(760, [[(20, a), (720, a)], [(470, a + 230), (720, a), (470, a - 230)]])
        out['arrowleft'] = G(760, [[(40, a), (740, a)], [(290, a + 230), (40, a), (290, a - 230)]])
        out['arrowup'] = G(560, [[(280, -20), (280, CAP + 40)], [(40, CAP - 210), (280, CAP + 40 - h), (520, CAP - 210)]], band=(-20, CAP + 40))
        out['arrowdown'] = G(560, [[(280, CAP + 20), (280, -40)], [(40, 210), (280, h - 40), (520, 210)]], band=(-40, CAP + 20))
        out['triagrt'] = G(600, fills=[[(40, 0), (600, CAP * .47), (40, CAP * .94)]])
        out['check'] = G(640, [[(20, CAP * .45), (230, CAP * .1), (640, CAP * .9)]], band=(0, CAP))
        out['cross'] = G(560, [[(30, 60), (530, CAP - 60)], [(30, CAP - 60), (530, 60)]])
        st = 330
        out['star4'] = G(660, fills=[[(st, CAP + 20), (st + 70, CAP * .47 + 70), (660, CAP * .47), (st + 70, CAP * .47 - 70), (st, -20), (st - 70, CAP * .47 - 70), (0, CAP * .47), (st - 70, CAP * .47 + 70)]])
        return out

    g.update(caps())
    g.update(lower())
    g.update(figures())
    g.update(symbols())
    return g


CMAP = {**{c: c for c in 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'},
        '0': 'zero', '1': 'one', '2': 'two', '3': 'three', '4': 'four', '5': 'five', '6': 'six', '7': 'seven', '8': 'eight', '9': 'nine',
        ' ': 'space', ' ': 'space', '.': 'period', ',': 'comma', ':': 'colon', ';': 'semicolon', '!': 'exclam', '?': 'question',
        "'": 'quotesingle', '"': 'quotedbl', '’': 'quoteright', '‘': 'quoteleft', '“': 'quoteleft2', '”': 'quoteright2',
        '-': 'hyphen', '‐': 'hyphen', '–': 'endash', '—': 'emdash', '−': 'minus', '_': 'underscore', '+': 'plus', '=': 'equal',
        '×': 'multiply', '<': 'less', '>': 'greater', '/': 'slash', '\\': 'backslash', '|': 'bar', '(': 'parenleft', ')': 'parenright',
        '[': 'bracketleft', ']': 'bracketright', '{': 'braceleft', '}': 'braceright', '#': 'numbersign', '$': 'dollar', '%': 'percent',
        '^': 'asciicircum', '*': 'asterisk', '&': 'ampersand', '@': 'at', '~': 'asciitilde', '`': 'grave', '…': 'ellipsis',
        '·': 'periodcentered', '•': 'bullet', '°': 'degree', 'º': 'ordmasculine', '©': 'copyright',
        '→': 'arrowright', '←': 'arrowleft', '↑': 'arrowup', '↓': 'arrowdown', '▶': 'triagrt',
        '✓': 'check', '✕': 'cross', '✦': 'star4'}
