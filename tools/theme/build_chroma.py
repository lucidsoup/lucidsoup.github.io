"""Build chroma.css: the biomechanical psychedelic layer of the Chroma Vein theme."""
import sys
from urllib.parse import quote

def uri(svg):
    svg = ' '.join(svg.split())
    return 'url("data:image/svg+xml,' + quote(svg, safe=" =:/'-.,();") + '")'

# A vertebral column: one segment per tile, repeat-y.
SPINE = """<svg xmlns='http://www.w3.org/2000/svg' width='120' height='66' viewBox='0 0 120 66'>
<defs>
<linearGradient id='c' x1='0' x2='1'><stop offset='0' stop-color='#160f1d'/><stop offset='.28' stop-color='#8a5cf6'/><stop offset='.46' stop-color='#f6f1fa'/><stop offset='.54' stop-color='#3a2c48'/><stop offset='.8' stop-color='#2ec4b6'/><stop offset='1' stop-color='#160f1d'/></linearGradient>
<linearGradient id='r' x1='0' x2='0' y1='0' y2='1'><stop offset='0' stop-color='#e84393'/><stop offset='1' stop-color='#8a5cf6' stop-opacity='0'/></linearGradient>
</defs>
<path d='M44 18 C 26 18, 12 28, 4 50' fill='none' stroke='url(#r)' stroke-width='3.2' stroke-linecap='round'/>
<path d='M76 18 C 94 18, 108 28, 116 50' fill='none' stroke='url(#r)' stroke-width='3.2' stroke-linecap='round'/>
<path d='M44 18 C 27 19, 14 28, 6 48' fill='none' stroke='#f6f1fa' stroke-opacity='.35' stroke-width='.8'/>
<path d='M76 18 C 93 19, 106 28, 114 48' fill='none' stroke='#f6f1fa' stroke-opacity='.35' stroke-width='.8'/>
<rect x='42' y='6' width='36' height='42' rx='12' fill='url(#c)' stroke='#8a5cf6' stroke-width='1.2'/>
<path d='M50 14 h20 M48 27 h24 M50 40 h20' stroke='#160f1d' stroke-opacity='.55' stroke-width='1.4'/>
<circle cx='60' cy='27' r='4.5' fill='#23192d' stroke='#2ec4b6' stroke-width='1.2'/>
<ellipse cx='60' cy='57' rx='13' ry='4.5' fill='#2ec4b6' fill-opacity='.55' stroke='#7ee8dd' stroke-width='.8'/>
</svg>"""

# Ribbed cables: a dark tube, a coloured core, ring ribs (dashes) and a specular line.
def cable(d, core, rib):
    return (f"<path d='{d}' fill='none' stroke='#160f1d' stroke-width='22' stroke-linecap='round'/>"
            f"<path d='{d}' fill='none' stroke='{core}' stroke-width='14' stroke-linecap='round'/>"
            f"<path d='{d}' fill='none' stroke='{rib}' stroke-width='18' stroke-dasharray='2.5 16'/>"
            f"<path d='{d}' fill='none' stroke='#f6f1fa' stroke-opacity='.45' stroke-width='2' transform='translate(-3 -4)'/>")

CABLES = ("<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1200 900' preserveAspectRatio='xMidYMid slice'>"
          + cable('M-40 140 C 220 60, 360 320, 620 240 S 980 40, 1240 180', '#8a5cf6', '#2a1f36')
          + cable('M-40 700 C 180 820, 420 560, 640 660 S 1020 860, 1240 640', '#e84393', '#2a1f36')
          + cable('M300 -40 C 260 220, 520 380, 420 560 S 360 820, 520 940', '#2ec4b6', '#1d1526')
          + "<g fill='#23192d' stroke='#7ee8dd' stroke-width='2'><circle cx='620' cy='240' r='16'/><circle cx='640' cy='660' r='16'/><circle cx='420' cy='560' r='14'/></g>"
          + "<g fill='#2ec4b6'><circle cx='620' cy='240' r='5'/><circle cx='640' cy='660' r='5'/><circle cx='420' cy='560' r='4'/></g>"
          + "</svg>")

# Organic veins with a displacement filter (from the uploaded theme).
VEINS = """<svg viewBox='0 0 400 400' xmlns='http://www.w3.org/2000/svg'><filter id='v'><feTurbulence type='fractalNoise' baseFrequency='0.011 0.024' numOctaves='4' seed='19' result='t'/><feDisplacementMap in='SourceGraphic' in2='t' scale='26' xChannelSelector='R' yChannelSelector='G'/></filter>
<path d='M-20 70 Q 95 25, 190 115 T 420 95' fill='none' stroke='#8A5CF6' stroke-width='2.2' filter='url(#v)'/>
<path d='M30 350 Q 140 220, 245 270 T 410 180' fill='none' stroke='#2EC4B6' stroke-width='1.8' filter='url(#v)'/>
<path d='M120 -10 Q 175 140, 110 250 T 210 420' fill='none' stroke='#E84393' stroke-width='1.6' filter='url(#v)'/>
<circle cx='215' cy='165' r='68' fill='none' stroke='#8A5CF6' stroke-width='1.2' stroke-dasharray='8 6' filter='url(#v)'/>
<circle cx='215' cy='165' r='42' fill='none' stroke='#2EC4B6' stroke-width='1' filter='url(#v)'/></svg>"""

# A short ribbed strip for the inner edge of a pane.
RIBS = """<svg xmlns='http://www.w3.org/2000/svg' width='8' height='9' viewBox='0 0 8 9'>
<defs><linearGradient id='g' x1='0' x2='1'><stop offset='0' stop-color='#3a2c48'/><stop offset='.45' stop-color='#c4a8ff'/><stop offset='1' stop-color='#3a2c48'/></linearGradient></defs>
<rect x='1' y='1' width='6' height='6' rx='2.4' fill='url(#g)'/></svg>"""


# Pane frame for border-image: 96x96, slice 30. Chamfered corners with a rivet,
# a chrome rail inside the edge, and three vertebrae per 36px edge tile, so a
# 'round' repeat makes each edge a chain of bones.
def bones_h(y):
    return ''.join(f"<rect x='{c-4}' y='{y-2.5}' width='8' height='5' rx='2.2' fill='url(#b)'/>" for c in (36, 48, 60))
def bones_v(x):
    return ''.join(f"<rect x='{x-2.5}' y='{c-4}' width='5' height='8' rx='2.2' fill='url(#bv)'/>" for c in (36, 48, 60))
FRAME = ("<svg xmlns='http://www.w3.org/2000/svg' width='96' height='96' viewBox='0 0 96 96'>"
         "<defs>"
         "<linearGradient id='i' x1='0' y1='0' x2='1' y2='1'><stop offset='0' stop-color='#8a5cf6'/><stop offset='.5' stop-color='#2ec4b6'/><stop offset='1' stop-color='#e84393'/></linearGradient>"
         "<linearGradient id='b' x1='0' y1='0' x2='0' y2='1'><stop offset='0' stop-color='#f6f1fa'/><stop offset='.5' stop-color='#9a72ff'/><stop offset='1' stop-color='#3a2c48'/></linearGradient>"
         "<linearGradient id='bv' x1='0' y1='0' x2='1' y2='0'><stop offset='0' stop-color='#f6f1fa'/><stop offset='.5' stop-color='#9a72ff'/><stop offset='1' stop-color='#3a2c48'/></linearGradient>"
         "</defs>"
         "<path d='M12 0H84L96 12V84L84 96H12L0 84V12Z' fill='#1f1628' fill-opacity='.9'/>"
         "<path d='M12.6 .75H83.4L95.25 12.6V83.4L83.4 95.25H12.6L.75 83.4V12.6Z' fill='none' stroke='url(#i)' stroke-width='1.5'/>"
         "<path d='M15 7H81L89 15V81L81 89H15L7 81V15Z' fill='none' stroke='#c4a8ff' stroke-opacity='.28' stroke-width='.8'/>"
         + bones_h(7) + bones_h(89) + bones_v(7) + bones_v(89) +
         "<g fill='#23192d' stroke='#2ec4b6' stroke-width='1.2'><circle cx='15' cy='15' r='3.6'/><circle cx='81' cy='15' r='3.6'/><circle cx='15' cy='81' r='3.6'/><circle cx='81' cy='81' r='3.6'/></g>"
         "<g fill='#e84393'><circle cx='15' cy='15' r='1.3'/><circle cx='81' cy='15' r='1.3'/><circle cx='15' cy='81' r='1.3'/><circle cx='81' cy='81' r='1.3'/></g>"
         "</svg>")

def button(fill_a, fill_b, fill_op, stroke):
    return ("<svg xmlns='http://www.w3.org/2000/svg' width='60' height='40' viewBox='0 0 60 40'>"
            "<defs><linearGradient id='f' x1='0' x2='1'><stop offset='0' stop-color='" + fill_a + "'/><stop offset='1' stop-color='" + fill_b + "'/></linearGradient>"
            "<linearGradient id='s' x1='0' y1='0' x2='1' y2='1'><stop offset='0' stop-color='#8a5cf6'/><stop offset='.5' stop-color='" + stroke + "'/><stop offset='1' stop-color='#e84393'/></linearGradient></defs>"
            "<path d='M10 0H50L60 10V30L50 40H10L0 30V10Z' fill='url(#f)' fill-opacity='" + fill_op + "'/>"
            "<path d='M10.4 .75H49.6L59.25 10.4V29.6L49.6 39.25H10.4L.75 29.6V10.4Z' fill='none' stroke='url(#s)' stroke-width='1.5'/>"
            "<path d='M4 14V26M56 14V26' stroke='#f6f1fa' stroke-opacity='.55' stroke-width='1.6' stroke-linecap='round'/>"
            "</svg>")
BTN = button('#2a1f36', '#23192d', '.85', '#2ec4b6')
BTN_HOT = button('#8a5cf6', '#e84393', '.62', '#7ee8dd')

def cursor(body, edge):
    return ("<svg xmlns='http://www.w3.org/2000/svg' width='24' height='24' viewBox='0 0 24 24'>"
            "<path d='M2 2V19.5L6.6 15.2L10.2 22.6L13.6 21L10 13.8H16.6Z' fill='" + body + "' stroke='" + edge + "' stroke-width='1.4' stroke-linejoin='round'/>"
            "<g fill='" + edge + "'><circle cx='4.2' cy='7' r='.9'/><circle cx='4.2' cy='10.5' r='.9'/><circle cx='4.2' cy='14' r='.9'/></g>"
            "</svg>")
CURSOR = cursor('#23192d', '#7ee8dd')
CURSOR_HOT = cursor('#e84393', '#f6f1fa')

css = open(sys.argv[1]).read()
css = (css.replace('@@SPINE@@', uri(SPINE)).replace('@@CABLES@@', uri(CABLES))
          .replace('@@VEINS@@', uri(VEINS)).replace('@@RIBS@@', uri(RIBS))
          .replace('@@FRAME@@', uri(FRAME)).replace('@@BTN_HOT@@', uri(BTN_HOT)).replace('@@BTN@@', uri(BTN))
          .replace('@@CURSOR_HOT@@', uri(CURSOR_HOT)).replace('@@CURSOR@@', uri(CURSOR)))
open(sys.argv[2], 'w').write(css)
print(len(css), 'bytes')
