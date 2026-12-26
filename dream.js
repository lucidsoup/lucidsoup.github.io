/* ===========================================================================
   dream.js — the welcome question: "Are you dreaming?"

   The front page asks one question before it shows the bowl.

     Yes  -> the bowl fills with the things you look at: the visuals reel,
             the shaders, the playground, the gallery and the watchlist.
     No   -> the bowl fills with the things you play and use: SynthSoup,
             DrumSeek, the SP-404 converter, the plugin host, BlackboxFX and
             the Soup Pantry.
     Not sure -> the whole bowl, as before.

   The answer is kept in sessionStorage ('lucid.dream') for this tab only, so
   the way back from a page lands in the same bowl. Nothing is sent anywhere
   and nothing outlives the tab.

   The lettering ("Lucid Reverie") is drawn here as stroke paths, not set in a
   font file: each letter is one or two hand-placed centre lines, inked with a
   moving gradient and pushed about by an animated turbulence filter. When
   Michael's own drawn letters arrive, they replace the paths in REVERIE and
   nothing else has to change.

   This file loads in <head> without defer, so that the page knows the answer
   (or that it still has to ask) before the first paint. That stops the bowl
   flashing up and then vanishing behind the question.
   =========================================================================== */
(function () {
    'use strict';

    var KEY = 'lucid.dream';
    var root = document.documentElement;
    var WAYS = { dream: 1, wake: 1, all: 1 };

    var saved = null;
    try { saved = sessionStorage.getItem(KEY); } catch (e) {}
    if (!WAYS[saved]) saved = null;

    // A link to a section (#portfolio, #synthsoup ...) goes straight there:
    // asking a question in front of a page someone was sent to is in the way.
    var deep = /^#[a-z]/i.test(location.hash || '');
    if (saved) root.setAttribute('data-dream', saved);
    else if (!deep) root.classList.add('dream-ask');

    var still = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    try {
        var st = localStorage.getItem('lucid.stir');   // the spoon under the bowl
        if (st === '1') still = false; else if (st === '0') still = true;
    } catch (e) {}

    /* ---------------- Lucid Reverie ----------------
       Coordinates: baseline at y=100, x-height y=55, capitals y=20,
       descenders to y=140. `w` is the advance. `d` is one path of centre
       lines; `dots` are filled round dots (the i and the question mark). */
    var REVERIE = {
        'A': { w: 78, d: 'M6 100C16 78 26 42 40 20C50 44 60 76 72 100M20 70C34 62 50 64 64 72' },
        'D': { w: 76, d: 'M14 24C12 52 12 78 14 100M4 28C30 14 66 22 70 56C74 90 42 106 6 98' },
        'N': { w: 68, d: 'M8 100C10 72 10 46 10 22C26 50 42 76 58 100C60 72 60 46 60 22' },
        'Y': { w: 66, d: 'M6 22C10 46 24 58 33 58C42 58 54 46 60 22M33 58C33 74 31 88 33 100' },
        'a': { w: 52, d: 'M38 62C30 53 10 54 8 74C6 94 30 96 38 74M38 56C38 76 38 92 48 100' },
        'e': { w: 48, d: 'M8 80C24 82 40 76 40 64C40 53 24 52 14 62C4 74 10 98 26 100C34 101 40 96 44 92' },
        'g': { w: 50, d: 'M36 62C30 53 10 54 8 72C6 90 28 94 38 74M38 56C38 90 40 118 28 132C18 142 4 132 10 120C16 110 30 104 44 100' },
        'i': { w: 24, d: 'M11 58C11 74 9 90 18 100', dots: [[12, 40, 4.6]] },
        'k': { w: 46, d: 'M8 18C8 50 8 76 8 100M36 56C26 66 18 72 9 78C20 82 30 92 42 100' },
        'm': { w: 64, d: 'M6 100C8 84 8 68 8 56C12 62 16 55 24 55C32 55 32 70 32 100C32 70 36 55 46 55C56 55 56 72 58 100' },
        'n': { w: 44, d: 'M6 100C8 84 8 68 8 56C12 62 18 55 26 55C36 55 36 72 38 100' },
        'o': { w: 54, d: 'M26 55C10 55 4 80 10 92C16 104 36 102 40 86C44 70 38 54 26 55C32 55 38 57 46 56' },
        'r': { w: 42, d: 'M6 100C8 85 8 70 10 56C14 64 18 58 26 55C32 54 36 58 38 62' },
        's': { w: 44, d: 'M38 60C32 52 12 52 12 64C12 76 38 76 38 88C38 102 14 104 6 94' },
        'u': { w: 52, d: 'M6 56C4 76 8 98 20 98C32 98 38 80 40 56C38 74 38 92 48 100' },
        'w': { w: 62, d: 'M4 56C6 80 12 98 18 98C24 98 28 72 30 64C32 72 36 98 42 98C48 98 54 80 58 56' },
        'y': { w: 50, d: 'M6 56C6 76 12 90 22 90C32 90 38 76 40 56C40 90 40 120 30 132C20 142 8 130 14 118C20 108 34 102 46 100' },
        '?': { w: 56, d: 'M10 36C12 18 44 14 46 34C48 52 26 54 26 76', dots: [[26, 96, 5]] },
        ' ': { w: 26 }
    };

    var uid = 0;
    /* Draw `text` as an inline SVG string. Each letter is its own group, so
       CSS can make the letters drift one by one. */
    function letter(text, cls) {
        var k = 'rv' + (++uid);
        var x = 0, glyphs = '', grads = '', n = 0;
        for (var i = 0; i < text.length; i++) {
            var g = REVERIE[text[i]] || REVERIE[text[i].toLowerCase()] || REVERIE[' '];
            if (g.d || g.dots) {
                var body = '';
                if (g.d) {
                    body += '<path class="rv-glow" d="' + g.d + '"/>' +
                            '<path class="rv-ink" d="' + g.d + '" pathLength="1"/>' +
                            '<path class="rv-shine" d="' + g.d + '"/>';
                }
                (g.dots || []).forEach(function (p) {
                    body += '<circle class="rv-dot" cx="' + p[0] + '" cy="' + p[1] + '" r="' + p[2] + '"/>';
                });
                // The gradient runs across the whole word. A glyph's paint is
                // read in the glyph's own (moved) space, so each glyph gets a
                // copy of the gradient moved back by the same amount.
                grads += '<linearGradient id="' + k + 'g' + n + '" href="#' + k + 'g"' +
                    ' gradientTransform="translate(' + (-x) + ' 0)"/>';
                glyphs += '<g class="rv-g" style="--i:' + n + ';--rv-ink:url(#' + k + 'g' + n + ')"' +
                    ' transform="translate(' + x + ' 0)">' +
                    '<g class="rv-bob">' + body + '</g></g>';
                n++;
            }
            x += g.w;
        }
        var anim = still ? '' :
            '<animate attributeName="baseFrequency" dur="17s" repeatCount="indefinite"' +
            ' values="0.011 0.019;0.016 0.012;0.009 0.022;0.011 0.019"/>';
        return '<svg class="reverie' + (cls ? ' ' + cls : '') + '" viewBox="-6 6 ' + (x + 12) + ' 144"' +
            ' aria-hidden="true" focusable="false" style="--rv-w:' + (x + 12) + '">' +
            '<defs>' +
                '<linearGradient id="' + k + 'g" gradientUnits="userSpaceOnUse" x1="0" y1="20" x2="' + x + '" y2="120">' +
                    '<stop offset="0" stop-color="#7EE8DD"/>' +
                    '<stop offset=".35" stop-color="#9A72FF"/>' +
                    '<stop offset=".7" stop-color="#E84393"/>' +
                    '<stop offset="1" stop-color="#FFD978"/>' +
                '</linearGradient>' + grads +
                '<filter id="' + k + 'w" x="-10%" y="-20%" width="120%" height="140%">' +
                    '<feTurbulence type="fractalNoise" baseFrequency="0.011 0.019" numOctaves="2" seed="7">' + anim + '</feTurbulence>' +
                    '<feDisplacementMap in="SourceGraphic" scale="7" xChannelSelector="R" yChannelSelector="G"/>' +
                '</filter>' +
                '<filter id="' + k + 'b" x="-20%" y="-30%" width="140%" height="160%"><feGaussianBlur stdDeviation="5"/></filter>' +
            '</defs>' +
            '<g filter="url(#' + k + 'w)" style="--rv-ink:url(#' + k + 'g);--rv-blur:url(#' + k + 'b)">' + glyphs + '</g>' +
            '</svg>';
    }

    /* ---------------- the question ---------------- */
    var gate = null;

    function el(tag, cls, html) {
        var e = document.createElement(tag);
        if (cls) e.className = cls;
        if (html != null) e.innerHTML = html;
        return e;
    }

    /* Each answer is a ladle-drop of soup: a blob of broth with drips that
       stretch and let go of drops, a swirl and a few floating bits on its
       surface, and a curl of steam over it. The blob and its drips share a
       "gooey" filter (a blur, then a hard alpha edge), so a drop pulls away
       from a drip the way thick liquid does instead of as a separate dot.
       Yes is violet-magenta broth (the dream); No is teal-gold (daylight). */
    var BROTH = {
        dream: ['#E9D9FF', '#9A72FF', '#E84393', '#3a1d6e'],
        wake:  ['#E6FFF8', '#2EC4B6', '#FFD978', '#0f4a46']
    };
    function soup(way) {
        var k = 'sp' + (++uid), c = BROTH[way] || BROTH.dream;
        var drips = [[58, 118, 18, 58, 3.4], [93, 128, 24, 78, 4.6], [131, 116, 16, 48, 3.9]];
        var body = '<ellipse class="soup-body" cx="100" cy="92" rx="76" ry="66"/>';
        drips.forEach(function (d, i) {
            body += '<rect class="soup-drip" x="' + d[0] + '" y="' + d[1] + '" width="' + d[2] + '" height="' + d[3] +
                '" rx="' + (d[2] / 2) + '" style="--d:' + d[4] + 's;--o:' + (-i * 1.3) + 's"/>' +
                '<circle class="soup-fall" cx="' + (d[0] + d[2] / 2) + '" cy="' + (d[1] + d[3] - d[2] / 2) +
                '" r="' + (d[2] * 0.48) + '" style="--d:' + d[4] + 's;--o:' + (-i * 1.3) + 's"/>';
        });
        return '<svg class="soup-drop" viewBox="0 -34 200 300" aria-hidden="true" focusable="false">' +
            '<defs>' +
                '<radialGradient id="' + k + 'b" gradientUnits="userSpaceOnUse" cx="80" cy="56" r="170">' +
                    '<stop offset="0" stop-color="' + c[0] + '"/><stop offset=".32" stop-color="' + c[1] + '"/>' +
                    '<stop offset=".72" stop-color="' + c[2] + '"/><stop offset="1" stop-color="' + c[3] + '"/>' +
                '</radialGradient>' +
                '<radialGradient id="' + k + 'p"><stop offset="0" stop-color="#160F1D" stop-opacity=".62"/>' +
                    '<stop offset=".7" stop-color="#160F1D" stop-opacity=".3"/><stop offset="1" stop-color="#160F1D" stop-opacity="0"/></radialGradient>' +
                '<filter id="' + k + 'g" x="-20%" y="-20%" width="140%" height="150%">' +
                    '<feGaussianBlur in="SourceGraphic" stdDeviation="7" result="b"/>' +
                    '<feColorMatrix in="b" type="matrix" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 24 -11" result="g"/>' +
                    '<feComposite in="SourceGraphic" in2="g" operator="atop"/>' +
                '</filter>' +
            '</defs>' +
            '<g class="soup-steam" fill="none" stroke="' + c[0] + '" stroke-width="3" stroke-linecap="round" opacity=".7">' +
                '<path d="M78 18C66 4 90 -8 78 -26"/><path d="M104 14C116 0 94 -12 108 -30"/><path d="M128 20C120 8 138 -2 130 -18"/>' +
            '</g>' +
            '<g class="soup-goo" filter="url(#' + k + 'g)" fill="url(#' + k + 'b)">' + body + '</g>' +
            '<g class="soup-top">' +
                '<ellipse cx="100" cy="88" rx="66" ry="44" fill="url(#' + k + 'p)"/>' +
                '<ellipse cx="100" cy="66" rx="54" ry="16" fill="' + c[0] + '" opacity=".14"/>' +
                '<path class="soup-swirl" d="M62 74C70 56 118 52 132 66C142 78 118 90 100 82C86 76 94 64 106 68" fill="none" stroke="' + c[0] + '" stroke-width="2.6" stroke-linecap="round" opacity=".55"/>' +
                '<g class="soup-bits">' +
                    '<circle cx="66" cy="96" r="5.5" fill="none" stroke="#B8F2A8" stroke-width="2.4"/>' +
                    '<circle cx="138" cy="102" r="4.5" fill="none" stroke="#B8F2A8" stroke-width="2.2"/>' +
                    '<circle cx="120" cy="120" r="3" fill="' + c[0] + '"/>' +
                    '<circle cx="80" cy="122" r="2.4" fill="' + c[0] + '"/>' +
                '</g>' +
                '<ellipse cx="66" cy="50" rx="15" ry="8" fill="#fff" opacity=".42" transform="rotate(-26 66 50)"/>' +
            '</g>' +
            '</svg>';
    }

    function orb(way, word, hint) {
        var b = el('button', 'dream-orb dream-orb--' + way);
        b.type = 'button';
        b.setAttribute('data-way', way);
        b.setAttribute('aria-label', word + ' \u2014 ' + hint);
        b.innerHTML =
            soup(way) +
            '<span class="dream-orb-word">' + letter(word) + '</span>' +
            '<span class="dream-orb-hint" aria-hidden="true">' + hint + '</span>';
        return b;
    }

    function buildGate() {
        gate = el('div');
        gate.id = 'dream-gate';
        gate.setAttribute('role', 'dialog');
        gate.setAttribute('aria-modal', 'true');
        gate.setAttribute('aria-labelledby', 'dream-q');

        gate.appendChild(el('div', 'dream-haze', '<i></i><i></i><i></i><i></i>'));
        gate.appendChild(el('div', 'dream-motes', new Array(19).join('<i></i>')));
        // Two lids: "No" wakes you, and waking is the eyes opening.
        gate.appendChild(el('div', 'dream-lid dream-lid--top'));
        gate.appendChild(el('div', 'dream-lid dream-lid--bottom'));

        var inner = el('div', 'dream-inner');
        // Whose site this is, said once, quietly, over the question, so a
        // visitor knows from the first screen that this is a work showcase.
        inner.appendChild(el('p', 'dream-who', 'LucidSoup<i> \u00b7 </i><span>the work showcase of Michael</span>'));
        var h = el('h2', 'dream-q', letter('Are you Dreaming?', 'reverie--q'));
        h.id = 'dream-q';
        h.setAttribute('aria-label', 'Are you dreaming?');
        inner.appendChild(h);

        var row = el('div', 'dream-answers');
        row.appendChild(orb('dream', 'Yes', 'visuals'));
        row.appendChild(orb('wake', 'No', 'music \u00b7 tools'));
        inner.appendChild(row);

        var unsure = el('button', 'dream-unsure', 'not sure \u2014 show me the whole soup');
        unsure.type = 'button';
        unsure.setAttribute('data-way', 'all');
        inner.appendChild(unsure);
        gate.appendChild(inner);

        gate.addEventListener('click', function (e) {
            var t = e.target.closest && e.target.closest('[data-way]');
            if (t && gate.contains(t)) answer(t.getAttribute('data-way'), t);
        });
        gate.addEventListener('keydown', function (e) {
            if (e.key === 'Tab') {                       // keep focus in the question
                var f = gate.querySelectorAll('button');
                var first = f[0], last = f[f.length - 1];
                if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
                else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
            }
        });
        document.addEventListener('keydown', onKey);

        // The orbs lean towards the pointer, and the haze turns to the colour
        // of the answer you are nearest. A soft pull, not a chase.
        gate.addEventListener('pointermove', function (e) {
            if (still) return;
            var w = window.innerWidth, hh = window.innerHeight;
            gate.style.setProperty('--px', ((e.clientX / w) - 0.5).toFixed(3));
            gate.style.setProperty('--py', ((e.clientY / hh) - 0.5).toFixed(3));
        });
        row.querySelectorAll('.dream-orb').forEach(function (o) {
            o.addEventListener('pointerenter', function () { gate.setAttribute('data-lean', o.getAttribute('data-way')); });
            o.addEventListener('focus', function () { gate.setAttribute('data-lean', o.getAttribute('data-way')); });
            o.addEventListener('pointerleave', function () { gate.removeAttribute('data-lean'); });
            o.addEventListener('blur', function () { gate.removeAttribute('data-lean'); });
        });

        document.body.appendChild(gate);
        // The page under the question is not reachable until it is answered.
        var wrap = document.getElementById('content-wrapper');
        if (wrap) wrap.setAttribute('inert', '');
        requestAnimationFrame(function () {
            gate.classList.add('open');
            var y = gate.querySelector('.dream-orb--dream');
            if (y) y.focus({ preventScroll: true });
        });
    }

    function onKey(e) {
        if (!gate || e.metaKey || e.ctrlKey || e.altKey) return;
        var k = (e.key || '').toLowerCase();
        if (k === 'y') answer('dream', gate.querySelector('.dream-orb--dream'));
        else if (k === 'n') answer('wake', gate.querySelector('.dream-orb--wake'));
    }

    var leaving = false;
    function answer(way, from) {
        if (!WAYS[way] || leaving) return;
        leaving = true;
        try { sessionStorage.setItem(KEY, way); } catch (e) {}
        setWay(way);
        if (from) from.classList.add('popped');
        gate.classList.add('leave', 'leave--' + way);
        root.classList.remove('dream-ask');
        var wrap = document.getElementById('content-wrapper');
        if (wrap) wrap.removeAttribute('inert');
        document.removeEventListener('keydown', onKey);
        setTimeout(function () {
            if (gate) gate.remove();
            gate = null; leaving = false;
            var h = document.querySelector('.dream-path-title');
            if (h) { h.setAttribute('tabindex', '-1'); h.focus({ preventScroll: true }); }
        }, still ? 0 : 1100);
    }

    /* ---------------- the bowl's heading ----------------
       Over the bowl: which way you came in, in the same lettering, one line on
       what is in this bowl, and two quiet ways to change your mind. */
    var COPY = {
        dream: { title: 'Dreaming', sub: 'visuals \u00b7 shaders \u00b7 playground \u00b7 gallery', flip: 'wake up', to: 'wake' },
        wake:  { title: 'Awake',    sub: 'synths \u00b7 drums \u00b7 converters \u00b7 plugins \u00b7 pantry', flip: 'fall asleep', to: 'dream' },
        all:   { title: '',         sub: 'everything in the soup', flip: '', to: '' }
    };

    function setWay(way) {
        root.setAttribute('data-dream', way);
        paintPath(way);
        window.dispatchEvent(new CustomEvent('lucid:path', { detail: { path: way } }));
    }

    function paintPath(way) {
        var slot = document.getElementById('dream-path');
        if (!slot) return;
        var c = COPY[way] || COPY.all;
        slot.innerHTML =
            (c.title ? '<h2 class="dream-path-title" aria-label="' + c.title + '">' + letter(c.title, 'reverie--path') + '</h2>' : '') +
            '<p class="dream-path-sub">' + c.sub + '</p>';
        var tools = document.getElementById('dream-switch');
        if (!tools) return;
        tools.innerHTML = '';
        if (c.to) {
            var f = el('button', 'dream-flip', c.flip);
            f.type = 'button';
            f.addEventListener('click', function () {
                try { sessionStorage.setItem(KEY, c.to); } catch (e) {}
                setWay(c.to);
            });
            tools.appendChild(f);
        }
        var again = el('button', 'dream-again', 'ask me again');
        again.type = 'button';
        again.addEventListener('click', function () {
            try { sessionStorage.removeItem(KEY); } catch (e) {}
            root.removeAttribute('data-dream');
            root.classList.add('dream-ask');
            if (!gate) buildGate();
        });
        tools.appendChild(again);
    }

    function ready() {
        if (saved) paintPath(saved);
        else if (!deep) buildGate();
        // Coming back to the bowl from a section with no answer yet (a deep
        // link, then "back to the soup"): ask then.
        window.addEventListener('lucid:route', function (e) {
            if (!(e.detail && e.detail.section) && !root.getAttribute('data-dream') && !gate) {
                root.classList.add('dream-ask');
                buildGate();
            }
        });
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ready);
    else ready();

    window.lucidDream = {
        way: function () { return root.getAttribute('data-dream'); },
        answer: function (w) { if (gate) answer(w); else setWay(w); },
        letter: letter
    };
})();
