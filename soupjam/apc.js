/* The Akai APC40 (original and mkII) as SoupJam's hands.

   The button map, the light codes and the fader pick-up come from SoupGrid 40,
   which does the same job for Resolume. Surface talks MIDI and knows nothing of
   music; Controller knows SoupJam and nothing of MIDI. Both go through plain
   control names: pad<row>_<col> (row 0 at the top), fader3, tk0 (top knobs),
   dk0 (right knobs), sel5, play and so on.

   Edits go through app.op like a mouse edit does, so the room sees them. */

import { SPECS, ROWS, STEPS_PER_BAR, loopSteps } from './state.js?v=3';

const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

// ---- the control map: name -> [mkII, original] ------------------------------------------

const K = {};
{
    const n = (d, ch = null) => ({ t: 'n', d, ch }), c = (d, ch = null) => ({ t: 'c', d, ch });
    const one = (id, a, b = a) => { K[id] = [a, b]; };
    for (let i = 0; i < 8; i++) {
        for (let r = 0; r < 5; r++) one(`pad${r}_${i}`, n((4 - r) * 8 + i), n(0x35 + r, i));
        for (const [k, d] of [['arm', 0x30], ['solo', 0x31], ['act', 0x32], ['sel', 0x33], ['cstop', 0x34]]) one(k + i, n(d, i));
        one('fader' + i, c(0x07, i));
        one('tk' + i, c(0x30 + i));
        one('dk' + i, c(0x10 + i));
    }
    for (let r = 0; r < 5; r++) one('scene' + r, n(0x52 + r));
    one('stopall', n(0x51));
    one('pan', n(0x57)); one('sends', n(0x58)); one('user', n(0x59));
    one('play', n(0x5B)); one('rec', n(0x5D)); one('stopbtn', null, n(0x5C));
    one('up', n(0x5E)); one('down', n(0x5F)); one('right', n(0x60)); one('left', n(0x61));
    one('shift', n(0x62)); one('bank', n(0x67), n(0x5A)); one('tap', n(0x63));
    one('nudgeL', n(0x64), n(0x65)); one('nudgeR', n(0x65), n(0x64));
    one('metro', n(0x5A), n(0x41));
    one('devL', n(0x3A), n(0x3C)); one('devR', n(0x3B), n(0x3D));
    one('mfader', c(0x0E)); one('xfader', c(0x0F)); one('tempo', c(0x0D), null); one('cue', c(0x2F));
}
const MAPS = [0, 1].map(v => new Map(Object.entries(K).filter(([, k]) => k[v]).map(([id, k]) => [k[v].t + k[v].d + ':' + (k[v].ch ?? '*'), id])));
const RELATIVE = new Set(['tempo', 'cue']);
// Light colours by name: [mkII palette number, original's code (1 green, 3 red, 5 amber)].
const COLOR = { off: [0, 0], green: [21, 1], red: [5, 3], amber: [9, 5] };

/** One APC40 over Web MIDI. h: { status(kind), button(id, down), move(id, 0..1), turn(id, ±n), rest(id, 0..1), closed() } */
export class Surface {
    constructor(h) { this.h = h; this.in = this.out = null; this.model = 1; this.lit = new Map(); this.access = null; }

    async start() {
        if (!navigator.requestMIDIAccess) { this.h.status('nomidi'); return false; }
        if (!this.access) {
            try { this.access = await navigator.requestMIDIAccess({ sysex: true }); } catch (e) { this.h.status('blocked'); return false; }
        }
        this.access.onstatechange = () => { clearTimeout(this.timer); this.timer = setTimeout(() => this.scan(), 200); };
        return this.scan();
    }

    async scan() {
        const pick = ports => [...ports.values()].find(p => p.state === 'connected' && /apc\s*40/i.test(p.name));
        const i = pick(this.access.inputs), o = pick(this.access.outputs);
        if (i && o && i === this.in && o === this.out && i.connection === 'open') return true;
        if (this.in) { this.in.onmidimessage = null; this.h.closed(); }
        this.in = this.out = null;
        if (!i || !o) { this.h.status('none'); return false; }
        try { await i.open(); await o.open(); } catch (e) { this.h.status('busy'); return false; }
        this.in = i; this.out = o;
        this.model = /mk\s*(ii|2)/i.test(i.name) ? 0 : 1;
        i.onmidimessage = e => this.recv(e.data);
        this.tx(0xF0, 0x7E, 0x7F, 0x06, 0x01, 0xF7);   // "who are you?" settles which model it is
        this.hello();
        return !!this.out;
    }

    /** Mode 0x42: the computer owns every light. The original answers with where its faders are. */
    hello() {
        this.tx(0xF0, 0x47, 0x7F, this.model ? 0x73 : 0x29, 0x60, 0x00, 0x04, 0x42, 1, 0, 0, 0xF7);
        this.lit.clear();
        for (let i = 0; i < 8; i++) { this.tx(0xB0, 0x18 + i, 2); this.tx(0xB0, 0x38 + i, 2); }
        if (this.out) this.h.status(this.model ? 'on1' : 'on2');
    }

    stop() {
        clearTimeout(this.timer);
        if (this.access) this.access.onstatechange = null;
        this.dark();
        for (const p of [this.in, this.out]) if (p) { p.onmidimessage = null; p.close(); }   // free for SoupGrid, Resolume, Live
        this.in = this.out = null;
        this.h.closed();
        this.h.status('off');
    }

    recv(d) {
        if (d[0] === 0xF0) {
            if (d[3] === 0x06 && d[4] === 0x02 && d[5] === 0x47) {
                const m = d[6] === 0x73 ? 1 : 0;
                if (m !== this.model) { this.model = m; this.hello(); }
            } else if (d[1] === 0x47 && d[4] === 0x61) {
                for (let i = 0; i < 9; i++) if (d[7 + i] < 128) this.h.rest(i < 8 ? 'fader' + i : 'mfader', d[7 + i] / 127);
            }
            return;
        }
        const s = d[0] & 0xF0, ch = d[0] & 15, t = s === 0xB0 ? 'c' : s === 0x90 || s === 0x80 ? 'n' : '';
        if (!t) return;
        const m = MAPS[this.model], id = m.get(t + d[1] + ':' + ch) || m.get(t + d[1] + ':*');
        if (!id) return;
        if (t === 'n') { const down = s === 0x90 && d[2] > 0; if (!down) this.lit.delete(id); this.h.button(id, down); return; }
        if (RELATIVE.has(id)) { if (d[2]) this.h.turn(id, d[2] < 64 ? d[2] : d[2] - 128); return; }
        if (/^[td]k/.test(id)) this.lit.set(id, d[2]);   // its ring already shows this
        this.h.move(id, d[2] / 127);
    }

    tx(...b) {
        if (!this.out) return;
        try { this.out.send(b); } catch (e) { this.out = null; this.h.status('busy'); }
    }

    /** Sends a light only when it changed: color is a COLOR name, or a truth value for one-colour buttons. */
    light(id, color) {
        const k = K[id] && K[id][this.model];
        if (!k || !this.out) return;
        let v;
        if (/^(pad|scene)/.test(id)) {
            v = COLOR[color || 'off'][this.model];
            if (this.model && id.startsWith('scene')) v = v ? 1 : 0;
        } else v = !color ? 0 : /^cstop/.test(id) ? 1 : 127;
        if (this.lit.get(id) === v) return;
        this.lit.set(id, v);
        this.tx(0x90 | (k.ch ?? 0), k.d, v);
    }

    ring(id, v) {
        const k = K[id] && K[id][this.model], q = v == null ? 0 : Math.round(clamp(v, 0, 1) * 127);
        if (!k || !this.out || this.lit.get(id) === q) return;
        this.lit.set(id, q);
        this.tx(0xB0, k.d, q);
    }

    dark() {
        this.lit.clear();
        for (const id in K) {
            const k = K[id][this.model];
            if (k && k.t === 'n') this.tx(0x90 | (k.ch ?? 0), k.d, 0);
            else if (k && /^[td]k/.test(id)) this.tx(0xB0, k.d, 0);
        }
    }
}

// ---- SoupJam on the APC40 ------------------------------------------------------------------

const TOP = [['pan', 'Pan', -1, 1], ['delay', 'Delay send', 0, 1], ['verb', 'Verb send', 0, 1]];
const COLS = 8, PADS = 5;

export class Controller {
    /** app: { project, op, ui, playing(), step(), togglePlay(), audio(), audition(), toggleRecord(id), recState, toast(), status(kind) } */
    constructor(app) {
        this.app = app;
        this.on = false;
        this.shift = false;
        this.top = 0;               // what the top knobs turn: an index into TOP
        this.first = 0;             // 0 or 8: which tracks the strips show
        this.page = 0;              // which eight of the track's knobs are on the right
        this.step0 = 0;             // the pad window's left edge, in steps
        this.rows = new Map();      // trackId -> the pad window's bottom row
        this.pads = new Map();      // pads held down -> what they started
        this.wait = new Map();      // turned but not yet sent: key -> { op, v }
        this.hw = new Map();        // faders: where each really stands, and whether it has hold of its value
        this.taps = [];
        this.surface = new Surface({
            status: k => { this.on = k.startsWith('on'); this.app.status(k); if (this.on) this.refresh(); },
            button: (id, down) => this.button(id, down),
            move: (id, v) => this.move(id, v),
            turn: (id, n) => this.bpm(n),
            rest: (id, v) => this.hw.set(id, { v, held: false }),
            closed: () => { this.pads.clear(); this.hw.clear(); this.shift = false; this.on = false; this.mark(null); },
        });
    }

    start() { return this.surface.start(); }
    stop() { this.surface.stop(); }

    get p() { return this.app.project; }
    get track() { return this.p.tracks[this.app.ui.sel] || null; }
    strip(i) { return this.p.tracks[this.p.order[this.first + i]] || null; }

    /** The lowest row on the pads for a track: where its lowest notes are, until you move it. */
    row0(t) {
        const max = ROWS[t.type] - PADS;
        if (!this.rows.has(t.id)) {
            const used = Object.keys(t.notes).map(k => parseInt(k, 10));
            this.rows.set(t.id, used.length ? Math.min(...used) : t.type === 'drum' ? 0 : 12);
        }
        return clamp(this.rows.get(t.id), 0, max);
    }

    /** Every knob of a track, in the order the page shows them. */
    knobs(t) {
        const out = [];
        const plug = (slot, pl) => {
            if (!pl) return;
            for (const q of pl.params) {
                out.push({ key: 'pv.' + slot + '.' + q.i, name: q.n, lo: q.lo, hi: q.hi, step: q.st ? 1 : 0,
                    get: () => (Number.isFinite(pl.pv[q.i]) ? pl.pv[q.i] : q.d), op: v => ({ t: 'pv', id: t.id, slot, k: q.i, v }) });
            }
        };
        for (const s of SPECS[t.type]) {
            const op = v => ({ t: 'set', path: 'tr.' + t.id + '.p.' + s[0], v }), key = 'p.' + s[0];
            if (Array.isArray(s[2])) out.push({ key, name: s[1], list: s[2], get: () => t.p[s[0]], op });
            else out.push({ key, name: s[1], lo: s[2], hi: s[3], step: s[5] || 0, get: () => t.p[s[0]], op });
        }
        plug('inst', t.pl);
        t.fx.forEach((f, i) => plug(i, f));
        return out;
    }

    bank(t) {
        const all = this.knobs(t), pages = Math.max(1, Math.ceil(all.length / COLS));
        this.page = clamp(this.page, 0, pages - 1);
        return { pages, now: all.slice(this.page * COLS, (this.page + 1) * COLS) };
    }

    // ---- hands ---------------------------------------------------------------------------

    button(id, down) {
        if (id === 'shift') { this.shift = down; return; }
        const pad = /^pad(\d)_(\d)$/.exec(id);
        if (pad) { this.pad(id, +pad[1], +pad[2], down); this.refresh(); return; }
        if (!down) { this.refresh(); return; }
        const m = /^([a-z]+?)(\d)$/.exec(id), a = this.app, t = this.track;
        if (m) this.stripButton(m[1], +m[2]);
        else if (id === 'play') a.togglePlay();
        else if (id === 'stopbtn' || id === 'stopall') { if (a.playing()) a.togglePlay(); }
        else if (id === 'rec') this.record(t);
        else if (id === 'pan' || id === 'sends' || id === 'user') this.setTop(['pan', 'sends', 'user'].indexOf(id));
        else if (id === 'left' || id === 'right') this.slide((id === 'left' ? -1 : 1) * (this.shift ? STEPS_PER_BAR : COLS));
        else if ((id === 'up' || id === 'down') && t) {
            const by = this.shift ? (t.type === 'drum' ? 3 : 12) : 1;
            this.rows.set(t.id, clamp(this.row0(t) + (id === 'up' ? by : -by), 0, ROWS[t.type] - PADS));
        } else if ((id === 'devL' || id === 'devR') && t) {
            this.page += id === 'devL' ? -1 : 1;
            const b = this.bank(t);
            a.toast('Right knobs ' + (this.page + 1) + '/' + b.pages + ': ' + b.now.map(k => k.name).join(', '));
        } else if (id === 'bank') {
            this.first = this.first || this.p.order.length <= COLS ? 0 : COLS;
            for (const h of this.hw.values()) h.held = false;
            a.toast('Tracks ' + (this.first + 1) + '–' + (this.first + COLS));
        } else if (id === 'tap') this.tap();
        else if (id === 'nudgeL') this.bpm(-1);
        else if (id === 'nudgeR') this.bpm(1);
        this.refresh();
    }

    stripButton(kind, i) {
        const a = this.app;
        if (kind === 'cstop') { if (i < this.p.bars) this.step0 = i * STEPS_PER_BAR; return; }
        if (kind === 'scene') {
            const t = this.track;
            if (t) { a.audio(); a.audition(t, this.row0(t) + PADS - 1 - i, 2); }
            return;
        }
        const t = this.strip(i);
        if (!t) return;
        if (kind === 'sel') this.select(t.id);
        else if (kind === 'act') a.op({ t: 'set', path: 'tr.' + t.id + '.mute', v: !t.mute });
        else if (kind === 'solo') a.op({ t: 'set', path: 'tr.' + t.id + '.solo', v: !t.solo });
        else if (kind === 'arm') this.record(t);
    }

    select(id) {
        if (this.app.ui.sel === id) return;
        this.page = 0;
        this.pads.clear();
        this.app.ui.select(id);
    }

    record(t) {
        const s = t && t.type === 'sampler' ? t : null;
        if (this.app.recState === 'idle' && !s) { this.app.toast('Pick a Sampler track to record on'); return; }
        if (s) this.select(s.id);
        this.app.toggleRecord(s ? s.id : this.app.ui.sel);
    }

    setTop(n) {
        this.top = n;
        // The original can draw pan from the middle; the others fill from the left.
        for (let i = 0; i < COLS; i++) this.surface.tx(0xB0, 0x38 + i, n === 0 ? 3 : 2);
        this.app.toast('Top knobs: ' + TOP[n][1]);
    }

    slide(by) { this.step0 = clamp(this.step0 + by, 0, loopSteps(this.p) - COLS); }

    /** Tap: a note on or off. Hold one and press another to its right: one long note. Shift: accent. */
    pad(id, r, c, down) {
        const t = this.track;
        if (!down) {
            const h = this.pads.get(id);
            this.pads.delete(id);
            // An old note goes when you let go, so that you can hold it to stretch it.
            if (h && h.old && !h.used && this.p.tracks[h.track]) this.app.op({ t: 'note', id: h.track, k: h.k, v: null });
            return;
        }
        if (!t) return;
        const row = this.row0(t) + PADS - 1 - r, step = this.step0 + c;
        if (step >= loopSteps(this.p)) return;
        this.app.audio();
        if (t.type !== 'drum') {
            for (const h of this.pads.values()) {
                if (h.track !== t.id || h.row !== row || h.step >= step) continue;
                const n = t.notes[h.k];
                if (!n) continue;
                h.used = true;
                this.app.op({ t: 'note', id: t.id, k: h.k, v: { l: step - h.step + 1, v: n.v } });
                return;
            }
        }
        const hit = this.app.ui._noteAt(t, row, step);
        const h = { track: t.id, row, step: hit ? hit.s : step, k: hit ? hit.k : row + ':' + step, old: !!hit, used: false };
        this.pads.set(id, h);
        if (hit && this.shift) { h.used = true; this.app.op({ t: 'note', id: t.id, k: h.k, v: { l: hit.n.l, v: hit.n.v >= 0.99 ? 0.8 : 1 } }); return; }
        if (hit) return;
        this.app.op({ t: 'note', id: t.id, k: h.k, v: { l: 1, v: this.shift ? 1 : 0.8 } });
        this.app.audition(t, row, 1);
    }

    move(id, v) {
        const i = +id.slice(-1);
        if (id === 'mfader') return this.fade(id, v, 'master.vol', this.p.master.vol);
        if (id === 'xfader') return this.fade(id, v, 'master.filter', this.p.master.filter);
        if (id.startsWith('fader')) {
            const t = this.strip(i);
            return t ? this.fade(id, v, 'tr.' + t.id + '.mix.vol', t.mix.vol) : undefined;
        }
        if (id.startsWith('tk')) {
            const t = this.strip(i), [key, , lo, hi] = TOP[this.top];
            // A 7-bit knob has no exact middle: let the centre positions be the centre.
            const x = lo < 0 && Math.abs(v - 0.5) < 0.006 ? 0 : lo + v * (hi - lo);
            if (t) this.later('tr.' + t.id + '.mix.' + key, x);
            return undefined;
        }
        const t = this.track, k = t && this.bank(t).now[i];
        if (!k) return undefined;
        let x;
        if (k.list) x = k.list[Math.min(k.list.length - 1, Math.floor(v * k.list.length))];
        else {
            x = k.lo + v * (k.hi - k.lo);
            if (k.lo < 0 && k.hi === -k.lo && Math.abs(v - 0.5) < 0.006) x = 0;
            if (k.step) x = Math.round(x / k.step) * k.step;
        }
        this.wait.set(t.id + k.key, { op: k.op(x), v: x });
        return undefined;
    }

    /** Faders have no motors: one takes hold only once it meets the value it is about to change. */
    fade(id, v, path, now) {
        const w = this.wait.get(path), cur = w ? w.v : now, h = this.hw.get(id);
        const holds = h && h.held && Math.abs(cur - h.v) < 0.02;
        const meets = Math.abs(v - cur) < 0.03 || (h && (h.v - cur) * (v - cur) <= 0);
        this.hw.set(id, { v, held: !!(holds || meets) });
        if (holds || meets) this.later(path, v);
    }

    later(path, v) { this.wait.set(path, { op: { t: 'set', path, v }, v }); }

    bpm(by) {
        const w = this.wait.get('bpm');
        this.later('bpm', clamp((w ? w.v : this.p.bpm) + by, 50, 200));
    }

    tap() {
        const now = performance.now();
        if (this.taps.length && now - this.taps[this.taps.length - 1] > 2000) this.taps = [];
        this.taps.push(now);
        if (this.taps.length > 5) this.taps.shift();
        const n = this.taps.length;
        if (n >= 3) this.later('bpm', clamp(Math.round(60000 * (n - 1) / (now - this.taps[0])), 50, 200));
    }

    // ---- lights --------------------------------------------------------------------------

    /** Every 50 ms: send what was turned, then bring the lights in line with the song. */
    tick() {
        if (!this.on) return;
        for (const w of this.wait.values()) this.app.op(w.op);
        this.wait.clear();
        this.refresh();
    }

    refresh() {
        if (!this.on) return;
        const S = this.surface, a = this.app, p = this.p, t = this.track, now = a.step(), rec = a.recState;
        const blink = Math.floor(performance.now() / 250) % 2 === 0;
        this.first = p.order.length > COLS ? this.first : 0;
        this.slide(0);
        for (const id of this.rows.keys()) if (!p.tracks[id]) this.rows.delete(id);
        const low = t ? this.row0(t) : 0, cells = new Map();
        if (t) {
            for (const k in t.notes) {
                const i = k.indexOf(':'), r = +k.slice(0, i) - low, s = +k.slice(i + 1) - this.step0, n = t.notes[k];
                if (r < 0 || r >= PADS) continue;
                for (let c = Math.max(0, s); c < Math.min(COLS, s + n.l); c++) cells.set(r * COLS + c, n.v >= 0.99 ? 'red' : 'green');
            }
        }
        for (let r = 0; r < PADS; r++) {
            for (let c = 0; c < COLS; c++) {
                const note = cells.get((PADS - 1 - r) * COLS + c), here = now >= 0 && now === this.step0 + c;
                S.light(`pad${r}_${c}`, here ? (note ? 'off' : 'amber') : note);
            }
            S.light('scene' + r, now >= this.step0 && now < this.step0 + COLS && cells.has((PADS - 1 - r) * COLS + now - this.step0) ? 'green' : 'off');
        }
        for (let i = 0; i < COLS; i++) {
            const x = this.strip(i), recording = x && t && x.id === t.id && rec !== 'idle';
            S.light('sel' + i, !!x && !!t && x.id === t.id);
            S.light('act' + i, !!x && !x.mute);
            S.light('solo' + i, !!x && x.solo);
            S.light('arm' + i, !!x && x.type === 'sampler' && (recording ? rec === 'rec' || blink : false));
            S.light('cstop' + i, i < p.bars && i === Math.floor(this.step0 / STEPS_PER_BAR));
            const [key, , lo, hi] = TOP[this.top];
            const w = x && this.wait.get('tr.' + x.id + '.mix.' + key);
            S.ring('tk' + i, x ? ((w ? w.v : x.mix[key]) - lo) / (hi - lo) : null);
        }
        const b = t ? this.bank(t) : { pages: 1, now: [] };
        for (let i = 0; i < COLS; i++) {
            const k = b.now[i], w = k && this.wait.get(t.id + k.key), v = k && (w ? w.v : k.get());
            S.ring('dk' + i, !k ? null : k.list ? k.list.indexOf(v) / Math.max(1, k.list.length - 1) : (v - k.lo) / (k.hi - k.lo));
        }
        S.light('pan', this.top === 0); S.light('sends', this.top === 1); S.light('user', this.top === 2);
        S.light('bank', this.first > 0);
        S.light('play', a.playing()); S.light('rec', rec === 'rec' || (rec === 'armed' && blink));
        S.light('metro', now >= 0 && now % 4 === 0);
        S.light('devL', this.page > 0); S.light('devR', this.page < b.pages - 1);
        this.mark(t && { row: low, step: this.step0, rows: PADS, cols: COLS, keys: b.now.map(k => k.key) });
    }

    /** Shows on the page what the hands are on: the pads' window, and the eight right-hand knobs. */
    mark(view) {
        const ui = this.app.ui, rows = ui.inspectorRows;
        const sig = view ? [ui.sel, view.row, view.step, ...view.keys].join() : '';
        if (sig === this.sig && rows === this.marked) return;
        this.sig = sig;
        this.marked = rows;
        ui.padView = view;
        for (const [key, r] of Object.entries(rows || {})) r.classList.toggle('in-hand', !!view && view.keys.includes(key));
        ui.draw();
    }
}

export { K };
