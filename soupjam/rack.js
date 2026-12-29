/* SoupJam, the MIDI matrix as a modular rack: every device, track and the clock is a module with
   an IN and an OUT jack, and a connection is a soupy cable. It is only a view: midi.js knows what
   can be connected (link), does it (connect), and says when something went through (lit).
   Drag from jack to jack; or tap one jack and then the other, which is also how keys do it. */

const VIEW = 'soupjam.matrix.view';
const GOO = ['#E84393', '#8A5CF6', '#2EC4B6', '#F2C230', '#4AA8FF', '#7EE86B', '#FF8A4C', '#C77DFF'];
const hash = s => { let h = 7; for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h; };
const isFar = k => /^(in|out)@/.test(k);

/** The two halves of one device, also where Windows numbers them: MIDIIN2 (X) and MIDIOUT2 (X). */
export const boxName = name => name.replace(/^MIDI(?:IN|OUT)(\d+) \((.*)\)$/, '$2 $1');

/** 'in:X' and 'out:X' are two jacks of one box; tracks and the clock have one name for both. */
export function moduleOf(k) {
    const m = /^(?:in|out)(@[^:]+)?:(.*)$/s.exec(k);
    return m ? 'dev' + (m[1] || '') + ':' + boxName(m[2]) : k;
}

/** The middle line of a cable that hangs from a to b, as points. t in seconds; still: no wobble. */
export function hang(a, b, seed, t, still, pulse = 0) {
    const n = 18, dx = b.x - a.x, far = Math.hypot(dx, b.y - a.y), sag = 26 + Math.min(120, far * 0.28), out = [];
    for (let i = 0; i <= n; i++) {
        const u = i / n, free = Math.sin(Math.PI * u);        // the ends sit still in their jacks
        const w = still ? 0 : free * (3 + pulse * 5);
        out.push({
            x: a.x + dx * u + w * Math.sin(u * 9 + t * 1.7 + seed),
            y: a.y + (b.y - a.y) * u + sag * 4 * u * (1 - u) + w * Math.sin(u * 13 - t * 2.3 + seed * 2),
        });
    }
    return out;
}

/** How far a point is from such a line. */
export function away(p, line) {
    let best = Infinity;
    for (let i = 1; i < line.length; i++) {
        const a = line[i - 1], b = line[i], dx = b.x - a.x, dy = b.y - a.y, l = dx * dx + dy * dy || 1;
        const u = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l));
        best = Math.min(best, Math.hypot(p.x - a.x - u * dx, p.y - a.y - u * dy));
    }
    return best;
}

export function bindRack(midi, h) {
    const $ = id => document.getElementById(id), box = $('rack'), mods = $('rack-mods'), canvas = $('rack-cables'), bar = $('rack-bar');
    const make = (tag, text, cls) => { const e = document.createElement(tag); if (text) e.textContent = text; if (cls) e.className = cls; return e; };
    const calm = matchMedia('(prefers-reduced-motion: reduce)');
    bar.dataset.sig = '?';
    let sig = '', shape = '', cables = [], jacks = new Map(), at = new Map(), names = new Map(), colors = new Map();
    let held = null, drag = null, frame = 0, size = '', drawn = 0;
    const me = { on: true, update, cables: () => cables };
    try { me.on = localStorage.getItem(VIEW) !== 'grid'; } catch (e) { /* no storage: cables */ }

    const view = on => {
        me.on = on;
        try { localStorage.setItem(VIEW, on ? 'rack' : 'grid'); } catch (e) { /* only for now */ }
        looks();
        h.changed();
    };
    const looks = () => {
        $('view-rack').setAttribute('aria-pressed', String(me.on));
        $('view-grid').setAttribute('aria-pressed', String(!me.on));
        $('rack-wrap').hidden = !me.on;
        $('matrix-wrap').hidden = me.on;
        bar.hidden = !me.on;
        if (!me.on) { hold(null); cancelAnimationFrame(frame); frame = 0; }
    };
    $('view-rack').addEventListener('click', () => view(true));
    $('view-grid').addEventListener('click', () => view(false));

    // A jack is '<' + where a cable ends, or '>' + where one starts.
    const key = (dir, end) => (dir === 'out' ? '>' : '<') + end;
    const pair = (a, b) => (a.dir === b.dir ? null : a.dir === 'out' ? [a.end, b.end] : [b.end, a.end]);
    const fits = (a, b) => { const p = pair(a, b); return !!p && !!midi.link(p[0], p[1]); };
    const label = (from, to) => names.get(from) + ' → ' + names.get(to);

    function update(p, rows, cols, cells) {
        const next = JSON.stringify([rows, cols, cells]);
        if (!frame) frame = requestAnimationFrame(draw);
        if (next === sig) return;
        sig = next;
        const list = new Map();
        const add = ([end, name, color], dir) => {
            const id = moduleOf(end);
            let m = list.get(id);
            if (!m) {
                const far = isFar(end), who = far ? name.split(' · ')[0] : '';
                m = { id, name: end === 'clock' ? 'Clock' : far ? boxName(end.slice(end.indexOf(':') + 1)) : boxName(name), sub: end === 'clock' ? 'SoupJam' : end.startsWith('tr:') ? 'Track' : far ? who : 'Device',
                    color: end === 'clock' ? '#F2C230' : color || GOO[hash(boxName(name)) % GOO.length], kind: end === 'clock' ? 'clock' : end.startsWith('tr:') ? 'track' : far ? 'far' : 'dev' };
                list.set(id, m);
            }
            m[dir] = end;
            names.set(end, far(end, m));
            colors.set(end, m.color);
        };
        const far = (end, m) => (m.kind === 'far' ? m.sub + ' · ' + m.name : m.kind === 'clock' ? 'SoupJam clock' : m.name);
        names = new Map(); colors = new Map();
        for (const r of rows) add(r, 'out');
        for (const c of cols) add(c, 'in');
        cables = [];
        rows.forEach(([from], i) => cols.forEach(([to], j) => { const l = cells[i][j]; if (l && l.on) cables.push({ from, to, l, key: from + '>' + to, seed: hash(from + to) % 63 / 10 }); }));
        const order = { clock: 0, dev: 1, track: 2, far: 3 }, all = [...list.values()].sort((a, b) => order[a.kind] - order[b.kind]);
        const now = JSON.stringify(all);
        if (now !== shape) { shape = now; build(all); }
        for (const [k, b] of jacks) {
            const mine = cables.filter(c => key('out', c.from) === k || key('in', c.to) === k), dir = b.dataset.dir;
            b.classList.toggle('live', mine.length > 0);
            const others = mine.map(c => names.get(dir === 'out' ? c.to : c.from));
            b.setAttribute('aria-label', names.get(b.dataset.end) + (dir === 'out' ? ' out' : ' in') + (others.length ? ', cabled ' + (dir === 'out' ? 'to ' : 'from ') + others.join(', ') : ', no cable'));
        }
        if (held && !jacks.has(key(held.dir, held.end))) held = null;
        hold(held);
        drawn = 0;
    }

    function build(all) {
        const focus = document.activeElement && document.activeElement.dataset.jack;
        mods.textContent = '';
        jacks = new Map();
        for (const m of all) {
            const e = make('section', '', 'mod m-' + m.kind), row = make('div', '', 'jacks');
            e.style.setProperty('--mc', m.color);
            e.append(make('small', m.sub), make('h3', m.name), row);
            e.title = m.name;
            for (const dir of ['in', 'out']) {
                if (!m[dir]) { row.append(make('span', '', 'nojack')); continue; }
                const b = make('button', '', 'jack');
                b.type = 'button'; b.dataset.dir = dir; b.dataset.end = m[dir]; b.dataset.jack = key(dir, m[dir]);
                b.append(make('i'), make('span', dir === 'in' ? 'IN' : 'OUT'));
                jacks.set(b.dataset.jack, b);
                row.append(b);
            }
            mods.append(e);
        }
        if (focus && jacks.has(focus)) jacks.get(focus).focus();
        size = '';
    }

    // ---- patching ----
    function hold(j) {
        held = j;
        for (const [k, b] of jacks) {
            b.classList.toggle('held', !!j && key(j.dir, j.end) === k);
            b.classList.toggle('fits', !!j && fits(j, b.dataset));
            b.classList.toggle('no', !!j && key(j.dir, j.end) !== k && !fits(j, b.dataset));
        }
        const mine = !j ? [] : cables.filter(c => (j.dir === 'out' ? c.from : c.to) === j.end && (!j.only || j.only === c.key));
        const now = !j ? String(cables.length > 0) : JSON.stringify([j, mine.map(c => [c.key, c.l])]);
        if (bar.dataset.sig === now) return;
        const focus = bar.contains(document.activeElement) && document.activeElement.dataset.for;
        bar.dataset.sig = now;
        bar.textContent = '';
        if (!j) { bar.append(make('span', cables.length ? 'Tap a cable or a jack to unplug it or change its channel.' : 'No cables yet.', 'hint')); return; }
        bar.append(make('b', j.only ? 'This cable:' : names.get(j.end) + (j.dir === 'out' ? ' OUT' : ' IN') + (mine.length ? '' : ': now tap a jack that glows.')));
        for (const c of mine) {
            const chip = make('span', label(c.from, c.to) + ' ', 'chip'), o = h.channels(c.from, c.to, c.l), x = make('button', 'Unplug', 'small');
            chip.style.setProperty('--mc', colors.get(c.from));
            if (o) {
                const s = make('select');
                for (const [v, t] of o) s.append(new Option(t, v));
                s.value = c.l.ch; s.dataset.for = 'ch ' + c.key;
                s.setAttribute('aria-label', 'Channel of ' + label(c.from, c.to));
                s.addEventListener('change', () => midi.connect(c.from, c.to, true, c.from.startsWith('tr:') ? s.value : +s.value));
                chip.append(s, ' ');
            }
            x.type = 'button'; x.dataset.for = c.key;
            x.setAttribute('aria-label', 'Unplug ' + label(c.from, c.to));
            x.addEventListener('click', () => { if (held && held.only) hold(null); midi.connect(c.from, c.to, false); });
            chip.append(x);
            bar.append(chip);
        }
        if (focus) for (const e of bar.querySelectorAll('[data-for]')) if (e.dataset.for === focus) e.focus();
    }
    const plug = (a, b) => { const p = pair(a, b), l = p && midi.link(p[0], p[1]); if (l && !l.on) midi.connect(p[0], p[1], true); };
    const jackAt = e => { const x = document.elementFromPoint(e.clientX, e.clientY), b = x && x.closest('.jack'); return b && box.contains(b) ? b : null; };
    const spot = e => { const r = box.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };

    box.addEventListener('pointerdown', e => {
        const b = e.target.closest('.jack');
        if (!b || e.button) return;
        const { dir, end } = b.dataset;
        drag = { id: e.pointerId, from: { dir, end }, x: e.clientX, y: e.clientY, p: spot(e), moved: false };
        b.setPointerCapture(e.pointerId);
    });
    box.addEventListener('pointermove', e => {
        if (!drag || e.pointerId !== drag.id) return;
        drag.p = spot(e);
        if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > 8) { drag.moved = true; hold(drag.from); }
        // Near an edge the rack moves along, so that far jacks can be reached.
        if (drag.moved) { const w = $('rack-wrap'), r = w.getBoundingClientRect(); w.scrollTop += e.clientY > r.bottom - 30 ? 14 : e.clientY < r.top + 30 ? -14 : 0; }
    });
    const drop = (e, done) => {
        if (!drag || e.pointerId !== drag.id) return;
        const d = drag;
        drag = null;
        if (!d.moved) return;                              // a tap: the click below has it
        const b = done && jackAt(e);
        d.at = performance.now();
        dropped = d.at;
        hold(null);
        if (b) plug(d.from, b.dataset);
    };
    let dropped = -1e9;
    box.addEventListener('pointerup', e => drop(e, true));
    box.addEventListener('pointercancel', e => drop(e, false));
    box.addEventListener('click', e => {
        if (performance.now() - dropped < 80) return;      // the click that ends a drag
        const b = e.target.closest('.jack');
        if (b) {
            const j = { dir: b.dataset.dir, end: b.dataset.end };
            if (held && !held.only && fits(held, j)) { const a = held; hold(null); plug(a, j); } else hold(held && key(held.dir, held.end) === b.dataset.jack ? null : j);
            return;
        }
        const p = spot(e), t = performance.now() / 1000;
        let best = null, far = 14;
        for (const c of cables) { const a = at.get('>' + c.from), z = at.get('<' + c.to), d = a && z ? away(p, hang(a, z, c.seed, t, calm.matches)) : 99; if (d < far) { far = d; best = c; } }
        hold(best ? { dir: 'out', end: best.from, only: best.key } : null);
    });
    $('matrix-dlg').addEventListener('keydown', e => { if (e.key === 'Escape' && held) { e.stopImmediatePropagation(); hold(null); } }, true);

    // ---- the picture ----
    function measure() {
        const r = box.getBoundingClientRect(), dpr = Math.min(2, devicePixelRatio || 1), now = [r.width, r.height, dpr, jacks.size].map(Math.round).join();
        if (now === size) return dpr;
        size = now;
        canvas.width = Math.round(r.width * dpr); canvas.height = Math.round(r.height * dpr);
        at = new Map([...jacks].map(([k, b]) => { const q = b.firstChild.getBoundingClientRect(); return [k, { x: q.left - r.left + q.width / 2, y: q.top - r.top + q.height / 2 }]; }));
        return dpr;
    }
    const trace = (g, line, dy = 0) => {
        g.beginPath(); g.moveTo(line[0].x, line[0].y + dy);
        for (let i = 1; i < line.length - 1; i++) g.quadraticCurveTo(line[i].x, line[i].y + dy, (line[i].x + line[i + 1].x) / 2, (line[i].y + line[i + 1].y) / 2 + dy);
        const z = line[line.length - 1]; g.lineTo(z.x, z.y + dy);
    };
    function cable(g, a, b, c1, c2, seed, t, still, pulse, dim) {
        const line = hang(a, b, seed, t, still, pulse), paint = g.createLinearGradient(a.x, a.y, b.x + 0.01, b.y);
        paint.addColorStop(0, c1); paint.addColorStop(1, c2);
        const stroke = (w, alpha, style, l = line, dy = 0) => { g.lineWidth = w; g.globalAlpha = alpha * dim; g.strokeStyle = style; trace(g, l, dy); g.stroke(); };
        // Echoes of where it just was, then the glow, the goo, and the shine on top.
        if (!still) { stroke(7, 0.16, c2, hang(a, b, seed, t - 0.45, false, pulse), 5); stroke(5, 0.1, c1, hang(a, b, seed, t - 0.9, false, pulse), 10); }
        g.globalCompositeOperation = 'lighter';
        stroke(26, 0.1 + pulse * 0.22, paint); stroke(15, 0.2 + pulse * 0.35, paint);
        g.globalCompositeOperation = 'source-over';
        stroke(9 + pulse * 2, 0.95, paint);
        stroke(2.2, 0.45 + pulse * 0.5, '#FFFFFF', line, -2);
        // It melts: a drop grows under the lowest point, and lets go.
        const low = line.reduce((m, p) => (p.y > m.y ? p : m)), u = still ? 0.3 : (t * 0.35 + seed) % 1, fall = Math.max(0, u - 0.55) / 0.45;
        g.globalAlpha = (1 - fall) * 0.95 * dim; g.fillStyle = seed > 3 ? c1 : c2;
        g.beginPath(); g.ellipse(low.x, low.y + 4 + Math.min(u, 0.55) * 10 + fall * fall * 46, 3.4 - fall * 1.4, 4 + Math.min(u, 0.55) * 6 - fall * 4, 0, 0, 7); g.fill();
        // What goes through shows as a bubble that travels.
        if (pulse > 0) { const p = line[Math.min(line.length - 1, Math.round((1 - pulse) * (line.length - 1)))]; g.globalAlpha = pulse; g.fillStyle = '#FFFFFF'; g.beginPath(); g.arc(p.x, p.y, 5 + pulse * 3, 0, 7); g.fill(); }
        for (const [p, c] of [[a, c1], [b, c2]]) { g.globalAlpha = dim; g.fillStyle = c; g.beginPath(); g.arc(p.x, p.y, 9, 0, 7); g.fill(); g.fillStyle = '#160F1D'; g.beginPath(); g.arc(p.x, p.y, 3.5, 0, 7); g.fill(); }
    }
    function draw(ms) {
        if ($('matrix-dlg').hidden || !me.on) { frame = 0; hold(null); drag = null; return; }
        frame = requestAnimationFrame(draw);
        if (ms - drawn < (calm.matches ? 120 : 32)) return;
        drawn = ms;
        const dpr = measure(), g = canvas.getContext('2d'), now = performance.now(), still = calm.matches, t = now / 1000;
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        g.clearRect(0, 0, canvas.width, canvas.height);
        g.lineCap = g.lineJoin = 'round';
        for (const c of cables) {
            const a = at.get('>' + c.from), b = at.get('<' + c.to), w = now - (midi.lit.get(c.key) ?? -1e9);
            if (!a || !b) continue;
            const mine = !held || (held.only ? held.only === c.key : (held.dir === 'out' ? c.from : c.to) === held.end);
            cable(g, a, b, colors.get(c.from), colors.get(c.to), c.seed, t, still, w >= 0 && w < 350 ? 1 - w / 350 : 0, mine ? 1 : 0.3);
        }
        if (drag && drag.moved) { const a = at.get(key(drag.from.dir, drag.from.end)); if (a) cable(g, a, drag.p, colors.get(drag.from.end), '#FFFFFF', 1, t, still, 0.3, 0.9); }
        g.globalAlpha = 1;
    }
    looks();
    return me;
}
