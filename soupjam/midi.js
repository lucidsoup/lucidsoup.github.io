/* MIDI devices: keyboards in, synths and drum machines out, and clock both ways.

   ClockIn turns another machine's clock (24 ticks a beat) into a tempo and a song
   position. Midi does the rest: it plays keys on the selected track, sends tracks to
   devices, sends our clock, and lets another machine lead. All of it is set per
   computer; the room only sees the resulting notes, tempo and play/stop.

   Times are performance.now() milliseconds, which is also what Web MIDI uses. The
   APC40 is not ours: apc.js has it. Nothing here touches the page except bindPanel(). */

import { bindRack, boxName } from './rack.js?v=1';
import { ROWS, SPECS, DRUM_NAMES, loopSteps } from './state.js?v=6';

const KEY = 'soupjam.midi.v1';
const TICKS = 6;                    // clock ticks in one step (24 a beat, 4 steps a beat)
const BEAT = 4 * TICKS;
const AHEAD = 100;                  // ms of clock and notes handed to the device early
const isApc = name => /apc\s*40/i.test(name || '');
// Not somebody's instrument: a wire inside the computer, or the second port a DAW uses.
const isWire = name => /loopmidi|virtual|through|\biac\b|rtpmidi|^microsoft|^MIDI(IN|OUT)\d/i.test(name);
export const isDigitakt = name => /digitakt/i.test(name || '');

// ---- notes <-> rows ---------------------------------------------------------------------

const DRUM_OUT = [36, 38, 39, 42, 46, 45, 37, 56];                 // General MIDI, in row order
const DRUM_IN = { 35: 0, 36: 0, 37: 6, 38: 1, 39: 2, 40: 1, 41: 5, 42: 3, 43: 5, 44: 3, 45: 5, 46: 4, 47: 5, 56: 7 };

/** The row a key plays: C3 (48) is the bottom of the grid; drums follow General MIDI. */
export function rowFor(track, note) {
    if (track.type === 'drum') return DRUM_IN[note] ?? DRUM_IN[36 + note % 12];
    const cuts = track.type === 'sampler' ? +track.p.chop || 0 : 0;
    if (cuts) return (((note - 36) % cuts) + cuts) % cuts;
    if (track.type === 'midi' && track.p.grid === 'tracks') return note % 8;
    let row = note - 48;
    while (row < 0) row += 12;
    while (row >= ROWS[track.type]) row -= 12;
    return row;
}

/** The MIDI note a row sends. */
export function noteFor(track, row) {
    if (track.type === 'drum') return DRUM_OUT[row];
    if (track.type === 'sampler') return (+track.p.chop ? 36 : 48) + row;
    return Math.min(127, 12 * ((track.p.octave ?? 3) + 1) + row);
}

// ---- controls -> settings -----------------------------------------------------------------

// What the usual controller numbers do on a track's own channel (the first one the track has).
const CC = { 7: ['mix.vol'], 10: ['mix.pan'], 91: ['mix.verb'], 93: ['mix.delay'], 71: ['p.reso'], 72: ['p.release'], 73: ['p.attack'], 74: ['p.cutoff', 'p.tone'], 75: ['p.decay'], 94: ['mute'], 95: ['mix.vol'] };

/** Finds a setting by its path: { spec, value, name, op(v) }, or null when it is not there (any more). */
export function settingAt(p, path) {
    const a = String(path).split('.'), set = v => ({ t: 'set', path, v });
    if (a[0] === 'master') { const spec = SPECS.master.find(s => s[0] === a[1]); return spec ? { spec, value: p.master[a[1]], name: spec[1], op: set } : null; }
    const t = a[0] === 'tr' || a[0] === 'pv' ? p.tracks[a[1]] : null;
    if (!t) return null;
    if (a[0] === 'pv') {
        const pl = a[2] === 'inst' ? t.pl : t.fx[a[2]], q = pl && pl.params.find(x => String(x.i) === a[3]);
        return q ? { spec: [a[3], q.n, q.lo, q.hi, q.d, q.st ? 1 : undefined], value: pl.pv[q.i] ?? q.d, name: t.name + ' ' + q.n, op: v => ({ t: 'pv', id: t.id, slot: a[2] === 'inst' ? 'inst' : +a[2], k: q.i, v }) } : null;
    }
    if (a.length === 3 && (a[2] === 'mute' || a[2] === 'solo')) return { spec: null, value: t[a[2]], name: t.name + ' ' + a[2], op: set };
    if (a[2] === 'row' && t.rows && t.rows[a[3]]) {
        const spec = SPECS.row.find(s => s[0] === a[4]), name = t.name + ' ' + DRUM_NAMES[a[3]] + ' ';
        return a[4] === 'mute' ? { spec: null, value: t.rows[a[3]].mute, name: name + 'mute', op: set } : spec ? { spec, value: t.rows[a[3]][a[4]], name: name + spec[1], op: set } : null;
    }
    const spec = a.length === 4 && (a[2] === 'mix' ? SPECS.mix : a[2] === 'p' ? SPECS[t.type] : []).find(s => s[0] === a[3]);
    return spec ? { spec, value: t[a[2]][a[3]], name: t.name + ' ' + spec[1], op: set } : null;
}

/** A controller's 0..127 on that setting's own range; 64 is the exact middle. */
export function scaled(spec, v) {
    if (Array.isArray(spec[2])) return spec[2][Math.min(spec[2].length - 1, Math.floor(v / 128 * spec[2].length))];
    const f = v <= 64 ? v / 128 : 0.5 + (v - 64) / 126, x = spec[2] + (spec[3] - spec[2]) * f;
    return spec[5] === 1 ? Math.round(x) : x;
}

// ---- another machine's clock ---------------------------------------------------------------

export class ClockIn {
    constructor() { this.reset(); }
    reset() { this.times = []; this.n = 0; this.running = false; this.armed = false; this.pos = 0; this.last = -1e9; }

    /** One tick at time t. Returns true when it is the first tick after Start or Continue. */
    tick(t) {
        const T = this.times;
        if (t - this.last > 500 || t < this.last) T.length = 0;
        this.last = t;
        T.push(t);
        if (T.length > 48) T.shift();
        if (T.length > 13) {
            // The tempo was turned: the older ticks no longer say anything about it.
            const now = (t - T[T.length - 7]) / 6, before = (T[T.length - 7] - T[0]) / (T.length - 7);
            if (Math.abs(now / before - 1) > 0.04) T.splice(0, T.length - 7);
        }
        if (this.armed) { this.armed = false; this.running = true; this.n = this.pos; return true; }
        if (this.running) this.n++;
        return false;
    }

    /** A straight line through the recent ticks: { bpm, at } with `at` the smoothed time of the last one. */
    fit() {
        const T = this.times, m = T.length;
        if (m < 7) return null;
        const mx = (m - 1) / 2, my = T.reduce((s, x) => s + (x - T[0]), 0) / m;
        let a = 0, b = 0;
        for (let i = 0; i < m; i++) { a += (i - mx) * (T[i] - T[0] - my); b += (i - mx) ** 2; }
        const period = a / b;
        return { bpm: 2500 / period, at: T[0] + my + mx * period };
    }

    start() { this.pos = 0; this.armed = true; this.running = false; }
    /** Goes on from where Stop came, or from where the device pointed to since. */
    cont() { this.armed = true; this.running = false; }
    stop() { if (this.running) this.pos = this.n + 1; this.running = this.armed = false; }
    point(step) { this.pos = step * TICKS; }
}

// ---- the devices ----------------------------------------------------------------------------

/**
 * h: { project, transport(), toHost(ms), selected(), canLead(), canEdit(id), addNote(id, k, v),
 *      play(track, row, vel) -> { off() } | null, start(step, ms, bpm), stop(), sync(step, ms, bpm),
 *      tempo(bpm), op(op), toast(text), changed(),
 *      room(): { me, host, users: [{ id, name }], send(to, data) }, or null when alone,
 *      recorded(id): this track's sound plays from the loop, so its device rests }
 */
export class Midi {
    constructor(h, store = globalThis.localStorage) {
        this.h = h;
        this.store = store;
        this.access = null;
        this.on = false;
        this.state = 'off';             // off | on | nomidi | blocked
        this.busy = new Set();          // names of ports another program holds
        this.clock = new ClockIn();
        this.held = new Map();          // keys that are down
        this.pending = [];              // recorded notes, waiting until their step has passed
        this.offs = [];                 // note-offs still to send
        this.heard = { port: '', t: -1e9 };   // who sent a clock last, also when nobody follows it
        this.passed = new Map();        // notes held from device to device: key -> { from, to, ch, note }
        this.share = false;             // the others may see, connect and play this computer's devices
        this.lit = new Map();           // 'from>to' -> when something last went (or will go) through it
        this.beats = new Map();         // device -> when its clock was last heard
        this.jam = new Map();           // 'from>to' -> what went through lately, to notice a circle
        this.peers = new Map();         // who shares theirs: id -> what cleanPeer() returns
        this.cross = [];                // [{ from, user, to }]: from a device here straight to somebody else's
        this.pedal = new Set();
        this.record = false;
        this.learn = null;              // while learning: { path } of the knob that waits for a control
        this.moves = new Map();         // path -> the newest value from a control, sent in tick()
        this.last = new Map();          // where each control that works a button was
        this.run = null;                // our clock while the song plays: the next tick to send
        this.free = 0;                  // our clock while it does not: when the next tick is due
        this.outStep = null;
        this.out = null;                // names the clock went to last
        let s = {};
        try { s = JSON.parse(store.getItem(KEY)) || {}; } catch (e) { /* nothing saved */ }
        const str = (v, d) => (typeof v === 'string' ? v : d);
        // Track id -> [{ port, ch }]. Before the matrix there was one for each track.
        const lists = o => Object.fromEntries(Object.entries(o && typeof o === 'object' ? o : {}).map(([id, r]) => [id, (Array.isArray(r) ? r : [r]).filter(x => x && typeof x.port === 'string')]).filter(([, r]) => r.length));
        this.set = {
            keys: str(s.keys, '*'), from: str(s.from, ''),      // a port's name, '*' for all, '' for none
            to: (Array.isArray(s.to) ? s.to : [s.to]).filter(n => n && typeof n === 'string'),     // our clock goes to these
            thru: (Array.isArray(s.thru) ? s.thru : []).filter(x => x && typeof x.from === 'string' && typeof x.to === 'string' && x.from !== x.to),   // from one device straight to another
            shift: Number.isFinite(s.shift) ? Math.min(100, Math.max(-60, s.shift)) : 0,
            routes: lists(s.routes),                                               // where a track plays
            latch: s.latch === true,                                               // notes go on after the key is up
            strips: s.strips === true,                                             // channel 1 is track 1, and so on
            ins: lists(s.ins),                                                     // what it is played from
            map: (Array.isArray(s.map) ? s.map : []).filter(m => m && typeof m.port === 'string' && typeof m.path === 'string' && (m.kind === 'c' || m.kind === 'n') && Number.isInteger(m.ch) && Number.isInteger(m.d)),
            auto: s.auto === true,
        };
    }

    save() { try { this.store.setItem(KEY, JSON.stringify(this.set)); } catch (e) { /* storage full */ } }

    async start() {
        if (!navigator.requestMIDIAccess) { this._state('nomidi'); return false; }
        try { this.access = this.access || await navigator.requestMIDIAccess(); } catch (e) { this._state('blocked'); return false; }
        this.on = true;
        this.set.auto = true;
        this.save();
        this.access.onstatechange = () => { clearTimeout(this.timer); this.timer = setTimeout(() => this.scan(), 200); };
        this._state('on');
        await this.scan();
        return true;
    }

    /** Lets every device go, so other programs can have them. */
    stop() {
        if (!this.on) return;
        this.on = false;
        this.set.auto = false;
        this.save();
        this.quiet();
        this.learn = null;
        clearTimeout(this.timer);
        this.access.onstatechange = null;
        const ports = [...this.access.inputs.values(), ...[...this.access.outputs.values()].filter(p => !isApc(p.name))];
        for (const p of ports) if ('onmidimessage' in p) p.onmidimessage = null;
        setTimeout(() => { if (!this.on) for (const p of ports) { const c = p.close(); if (c && c.catch) c.catch(() => {}); } }, 250);   // after the last messages
        this._state('off');
    }

    /** Silence and Stop, now: also when the page closes. */
    quiet() {
        this._halt();
        this._endThru(() => true);
        for (const k of [...this.held.keys()]) this._release(k);
        this.pedal.clear();
        this.pending.length = 0;
        this.moves.clear();
        this.clock.reset();
    }

    _state(s) { this.state = s; this.h.changed(); }
    _ports(kind) { return this.access ? [...this.access[kind].values()].filter(p => p.state === 'connected' && !isApc(p.name)) : []; }
    names(kind) { return [...new Set(this._ports(kind).map(p => p.name))]; }
    /** What can have a cable in the matrix: the inputs, and the APC40, but that only straight to devices. */
    sources() { return this.access ? [...new Set([...this.access.inputs.values()].filter(p => p.state === 'connected').map(p => p.name))] : []; }

    /** Something goes from here to there at time t: its cable lights up. */
    flash(from, to, t) {
        const k = from + '>' + to, now = performance.now(), was = this.lit.get(k);
        if (!(was > now)) this.lit.set(k, Math.max(now, t || 0));
    }

    async scan() {
        if (!this.on) return;
        const s = this.set, busy = new Set();
        const used = new Set([...Object.values(s.routes).flat().map(r => r.port), ...s.thru.map(x => x.to)]);
        const wants = [s.keys, s.from, s.strips ? '*' : '', this.learn ? '*' : '', ...Object.values(s.ins).flat().map(r => r.port), ...s.thru.map(x => x.from), ...this.cross.map(x => x.from), ...s.map.map(m => m.port)];
        await Promise.all([
            ...[...this.access.inputs.values()].filter(p => p.state === 'connected' && isApc(p.name)).map(async p => {
                if (![...s.thru, ...this.cross].some(x => x.from === p.name)) { p.onmidimessage = null; return; }
                try { await p.open(); p.onmidimessage = e => { if (e.data[0] < 0xF0) this._thru(p.name, e.data, e.timeStamp || performance.now()); }; } catch (e) { busy.add(p.name); }
            }),
            ...this._ports('inputs').map(async p => {
                if (!wants.some(w => w === '*' || w === p.name)) { p.onmidimessage = null; return; }
                try { await p.open(); p.onmidimessage = e => this.recv(p.name, e.data, e.timeStamp || performance.now()); } catch (e) { busy.add(p.name); }
            }),
            ...this._ports('outputs').map(async p => {
                if (!s.to.includes('*') && !s.to.includes(p.name) && !used.has(p.name)) return;
                try { await p.open(); } catch (e) { busy.add(p.name); }
            }),
        ]);
        const ins = new Set(this.sources());
        this.fed = null;
        for (const [k, v] of [...this.held]) if (!ins.has(v.port)) this._release(k);   // unplugged with a key down
        this._endThru(v => !v.net && !ins.has(v.from));
        this.busy = busy;
        this._tell();
        this.h.changed();
    }

    choose(key, v) {
        this.set[key] = key === 'to' ? (v ? [v] : []) : v;
        if (key === 'from') this.clock.reset();
        this.save();
        return this.scan();
    }

    route(id, port, ch) {
        this._first(this.set.routes, id, port, ch);
        this.save();
        return this.scan();
    }

    /** The menus show a track's first connection and change that one; the matrix has them all. */
    _first(all, id, port, ch) {
        const rest = (all[id] || []).slice(1).filter(r => r.port !== port), list = port ? [{ port, ch }, ...rest] : rest;
        if (list.length) all[id] = list; else delete all[id];
    }

    // ---- the matrix: from 'in:<name>', 'tr:<id>' or 'clock', to 'tr:<id>', 'out:<name>' or 'clock' ----
    // Somebody else's device is 'in@<user>:<name>' or 'out@<user>:<name>'. A connection is kept
    // by the computer it starts from, or the one with the device: that one also plays it.

    /** null: these two cannot be connected. Else { on, ch } (ch only where there is one). */
    link(from, to) {
        const who = this._keeper(from, to);
        if (who === null) return null;
        if (who) { const p = this.peers.get(who); return p ? this._link(this._seen(from, who), this._seen(to, who), p, p.cross) : null; }
        return this._link(from, to, this.set, this.cross);
    }

    /** Whose computer keeps this connection: '' for this one, an id, or null when it cannot be. */
    _keeper(from, to) {
        const f = this._user(from), t = this._user(to), kind = from.split(/[@:]/)[0];
        if (kind === 'in') { const r = f && to === 'clock' && this.h.room && this.h.room(); return f && to === 'clock' && (!r || r.host !== f) ? null : f; }
        return t;
    }
    _user(s) { const m = /^(?:in|out)@([^:]+):/.exec(s); return m ? m[1] : ''; }
    /** The same end, as the computer of `who` calls it. */
    _seen(s, who) {
        const u = this._user(s), i = s.indexOf(':'), kind = s.split(/[@:]/)[0];
        if (kind !== 'in' && kind !== 'out') return s;
        if (u === who) return kind + s.slice(i);
        return u ? s : kind + '@' + this.h.room().me + s.slice(i);
    }

    _link(from, to, s, cross) {
        const [a, x] = this._end(from), [b, y] = this._end(to);
        if (a === 'in' && isApc(x) && !b.startsWith('out')) return null;       // on the tracks it does its own work
        const find = list => (list || []).find(r => r.port === (a === 'in' ? x : y)) || (a === 'in' && (list || []).find(r => r.port === '*'));
        if (a === 'in' && b === 'tr') { const r = find(s.ins[y]); return { on: !!r, ch: r ? String(+r.ch || 0) : '0' }; }
        if (a === 'tr' && b === 'out') { const r = find(s.routes[x]); return { on: !!r, ch: r ? String(r.ch) : '1' }; }
        if (a === 'in' && b.startsWith('out@')) return { on: cross.some(c => c.from === x && c.user === b.slice(4) && c.to === y) };
        if (a === 'in' && b === 'out') return boxName(x) === boxName(y) ? null : { on: s.thru.some(t => t.from === x && t.to === y) };
        if (a === 'in' && b === 'clock') return { on: s.from === '*' || s.from === x };
        if (a === 'clock' && b === 'out') return { on: s.to.includes('*') || s.to.includes(y) };
        return null;
    }
    _end(s) { const i = s.indexOf(':'); return i < 0 ? [s, ''] : [s.slice(0, i), s.slice(i + 1)]; }

    /** Connects two ends, takes them apart, or changes the channel between them. */
    connect(from, to, on, ch) {
        const s = this.set, [a, x] = this._end(from), [b, y] = this._end(to), was = this.link(from, to), who = was && this._keeper(from, to);
        if (!was) return;
        if (who) { this.h.room().send(who, { c: [this._seen(from, who), this._seen(to, who), on, ch ?? null] }); return; }
        if (b.startsWith('out@')) {
            const user = b.slice(4);
            this.cross = this.cross.filter(c => c.from !== x || c.user !== user || c.to !== y);
            if (on) this.cross.push({ from: x, user, to: y }); else this._endThru(v => v.from === x && v.user === user && v.to === y);
            return this.scan();
        }
        // "All devices" becomes the devices there are, so that one can go.
        const names = kind => this.names(kind);
        const change = (all, id, port, kind) => {
            const list = (all[id] || []).flatMap(r => (r.port === '*' ? names(kind).map(n => ({ port: n, ch: r.ch })) : [r]));
            const at = list.findIndex(r => r.port === port);
            if (!on) { if (at >= 0) list.splice(at, 1); } else if (at >= 0) list[at].ch = ch ?? list[at].ch;
            else list.push({ port, ch: ch ?? (kind === 'inputs' ? 0 : this._channelFor(id, port)) });
            if (list.length) all[id] = list; else delete all[id];
        };
        if (a === 'in' && b === 'tr') { change(s.ins, y, x, 'inputs'); for (const k of [...this.held.keys()]) this._release(k); }
        else if (a === 'tr') change(s.routes, x, y, 'outputs');
        else if (b === 'clock') { this.clock.reset(); s.from = on ? x : ''; }
        else if (a === 'clock') { const l = s.to.includes('*') ? names('outputs') : s.to; s.to = on ? [...new Set([...l, y])] : l.filter(n => n !== y); }
        else {
            s.thru = s.thru.filter(t => t.from !== x || t.to !== y);
            if (on) s.thru.push({ from: x, to: y });
            else { this._endThru(v => v.from === x && v.to === y); if (this._feeds().get(boxName(y)) === boxName(x)) this._send(y, [0xFC]); }
        }
        this.save();
        return this.scan();
    }
    _channelFor(id, port) { const t = this.h.project.tracks[id]; return t && t.type === 'drum' && isDigitakt(port) ? 'tracks' : this.freeChannel(port); }

    /** Every instrument here plays every other one and the selected track, all on SoupJam's clock. */
    async connectAll() {
        const s = this.set, real = kind => this.names(kind).filter(n => !isWire(n));
        for (const from of real('inputs')) for (const to of real('outputs')) if (boxName(from) !== boxName(to) && !s.thru.some(t => t.from === from && t.to === to)) s.thru.push({ from, to });
        s.keys = '*';
        if (!s.from && !s.to.length) s.to = real('outputs');
        this.save();
        await this.scan();
    }

    /** Takes everything apart. Keyboards go back to playing the selected track. */
    async disconnectAll() {
        for (const [to] of this._feeds()) for (const n of this.names('outputs')) if (boxName(n) === to && !(this.out || []).includes(n)) this._send(n, [0xFC]);
        this._endThru(() => true);
        for (const k of [...this.held.keys()]) this._release(k);
        Object.assign(this.set, { routes: {}, ins: {}, thru: [], from: '', to: [] });
        this.cross = [];
        this.clock.reset();
        this.save();
        await this.scan();
    }

    // ---- the others' devices ----

    /** Lets the room use this computer's devices, or stops that. */
    async sharing(on) {
        this.share = on;
        this.told = '';
        if (on) { if (!this.on) await this.start(); this._tell(); }
        else { const r = this.h.room && this.h.room(); if (r) r.send('', { off: 1 }); this._endThru(v => v.net); }
        this.h.changed();
    }

    /** Tells the room what is here and how it is connected, when that changed. */
    _tell(again) {
        const r = this.share && this.h.room && this.h.room(), s = this.set;
        if (!r) return;
        const mine = { inputs: this.on ? this.sources() : [], outputs: this.on ? this.names('outputs') : [], routes: s.routes, ins: s.ins, thru: s.thru, cross: this.cross, from: s.from, to: s.to };
        const now = JSON.stringify(mine);
        if (now === this.told && !again) return;
        this.told = now;
        r.send('', { s: mine });
    }

    /** Someone came or went, or this browser entered or left a room. */
    usersChanged() {
        const r = this.h.room && this.h.room(), here = new Set(r ? r.users.map(u => u.id) : []), key = r ? r.me : '';
        for (const id of [...this.peers.keys()]) if (!here.has(id)) this._gone(id);
        if (key !== this.roomKey) { this.roomKey = key; if (!r) this.share = false; }      // the next room is asked again
        if (this.cross.some(c => !here.has(c.user))) { this._endThru(v => v.user && !here.has(v.user)); this.cross = this.cross.filter(c => here.has(c.user)); }
        this._endThru(v => v.net && !here.has(v.net));
        this._tell(true);
        this.h.changed();
    }
    _gone(id) {
        this.peers.delete(id);
        this._endThru(v => v.user === id);
        this.cross = this.cross.filter(c => c.user !== id);
    }

    /** From somebody in the room: { s } their devices, { off }, { c } connect mine, { m } play mine. */
    fromRoom(id, data) {
        const r = this.h.room && this.h.room(), who = r && r.users.find(u => u.id === id);
        if (!who || id === r.me || !data || typeof data !== 'object') return;
        if (data.off) { this._gone(id); this.h.changed(); return; }
        if (data.s) {
            const p = cleanPeer(data.s);
            this.peers.set(id, p);
            const lost = c => c.user === id && !p.outputs.includes(c.to);
            if (this.cross.some(lost)) { this._endThru(v => v.user === id && !p.outputs.includes(v.to)); this.cross = this.cross.filter(c => !lost(c)); }
            this.h.changed();
            return;
        }
        if (!this.share || !this.on) return;
        if (Array.isArray(data.c)) {
            const [from, to, on, ch] = data.c;
            if (typeof from !== 'string' || typeof to !== 'string' || typeof on !== 'boolean' || this._keeperOdd(from, to)) return;
            const [a, x] = this._end(from), [b, y] = this._end(to), id2 = a === 'tr' ? x : b === 'tr' ? y : '';
            if ((a === 'tr' || b === 'tr') && !Object.hasOwn(this.h.project.tracks, id2)) return;
            if ((a === 'in' && !this.sources().includes(x)) || (b === 'out' && !this.names('outputs').includes(y))) return;
            const num = ch === null || ch === undefined ? undefined : a === 'in' ? (Number.isInteger(ch) && ch >= 0 && ch <= 16 ? ch : undefined) : ch === 'tracks' || /^([1-9]|1[0-6])$/.test(ch) ? String(ch) : undefined;
            this.connect(from, to, on, num);
            this.h.toast(who.name + (on ? ' connected ' : ' disconnected ') + (b === 'out' ? y : x));
            return;
        }
        if (Array.isArray(data.m)) {
            const [to, ...d] = data.m, now = performance.now();
            if (typeof to !== 'string' || !this.names('outputs').includes(to)) return;
            if (d.length < 2 || d.length > 3 || !d.every((v, i) => Number.isInteger(v) && (i ? v >= 0 && v < 128 : v >= 0x80 && v < 0xF0))) return;
            const off = (d[0] & 0xF0) === 0x80 || ((d[0] & 0xF0) === 0x90 && !d[2]);
            if (now - (this.flood || 0) > 1000) { this.flood = now; this.many = 0; }
            if (++this.many > 800 && !off) return;             // two devices answering each other
            const kind = d[0] & 0xF0, k = 'net|' + id + '|' + to + '|' + (d[0] & 15) + '|' + d[1];
            if (off) this.passed.delete(k); else if (kind === 0x90) this.passed.set(k, { from: '', net: id, to, ch: d[0] & 15, note: d[1] });
            this.flash('@' + id, 'out:' + to);
            this._send(to, d);
        }
    }
    /** An end this computer does not have, or a third person's input. */
    _keeperOdd(from, to) {
        const r = this.h.room(), u = this._user(to), kind = this._end(from)[0];
        if (this._user(from) || !['in', 'tr', 'clock'].includes(kind)) return true;
        if (u) return kind !== 'in' || u === r.me || !this.peers.has(u);
        return false;
    }

    /** A message on its way from one device to another. */
    _thru(port, d, t) {
        for (const x of this.cross) {
            const r = x.from === port && this.h.room && this.h.room();
            if (!r) continue;
            const kind = d[0] & 0xF0, k = port + '|' + x.user + '|' + x.to + '|' + (d[0] & 15) + '|' + d[1];
            if (kind === 0x90 && d[2] > 0) this.passed.set(k, { from: port, user: x.user, to: x.to, ch: d[0] & 15, note: d[1] });
            else if (kind === 0x90 || kind === 0x80) this.passed.delete(k);
            if (this._circle(x, d, t)) continue;
            this.flash('in:' + port, 'out@' + x.user + ':' + x.to);
            r.send(x.user, { m: [x.to, ...d] });
        }
        for (const x of this.set.thru) {
            if (x.from !== port || this._circle(x, d, t)) continue;
            this.flash('in:' + port, 'out:' + x.to);
            const kind = d[0] & 0xF0, k = port + '|' + x.to + '|' + (d[0] & 15) + '|' + d[1];
            if (kind === 0x90 && d[2] > 0) this.passed.set(k, { from: port, to: x.to, ch: d[0] & 15, note: d[1] });
            else if (kind === 0x90 || kind === 0x80) this.passed.delete(k);
            this._send(x.to, [...d], t);
        }
    }
    /** True while a cable rests, because what went in came straight back round, again and again. */
    _circle(x, d, t) {
        const k = x.from + '|' + (x.user || '') + '|' + x.to;
        let c = this.jam.get(k);
        if (!c || t - c.t > 500 || t < c.t) { if (c && c.until > t) return true; this.jam.set(k, c = { t, all: 0, same: new Map(), until: 0 }); }
        if (c.until > t) return true;
        const m = d[0] << 14 | d[1] << 7 | (d[2] || 0), n = (c.same.get(m) || 0) + 1;
        c.same.set(m, n);
        if (++c.all <= 500 && n <= 20) return false;          // no roll and no knob is that quick
        c.until = t + 2000;
        this._endThru(v => v.from === x.from && v.to === x.to && (v.user || '') === (x.user || ''));
        this.h.toast('MIDI went round in circles between ' + x.from + ' and ' + x.to + '. That cable rests for a moment: take one of the two out.');
        return true;
    }

    /** Which device gives which one the clock: Map(to -> from). One each, never in a circle, and SoupJam's own comes first. */
    _feeds() {
        const now = performance.now();
        if (this.fed && now - this.fedAt < 250) return this.fed;
        const src = new Map(), us = '\0', follows = this.set.from === '*' ? this.leader : this.set.from;
        if (follows) src.set(us, boxName(follows));
        for (const n of this._clockTo()) src.set(boxName(n), us);
        const fed = new Map();
        for (const x of this.set.thru) {
            const a = boxName(x.from), b = boxName(x.to);
            if (src.has(b) || now - (this.beats.get(x.from) ?? -1e9) > 1000) continue;
            let up = a;
            while (up !== undefined && up !== b) up = src.get(up);
            if (up === b) continue;
            src.set(b, a);
            fed.set(b, a);
        }
        this.fedAt = now;
        return this.fed = fed;
    }

    /** Clock, Start and Stop on their way from one device to another. */
    _thruClock(port, d, t) {
        if (performance.now() - (this.beats.get(port) ?? -1e9) > 1000) this.fed = null;       // a new one: who feeds whom?
        this.beats.set(port, performance.now());
        if (!this.set.thru.some(x => x.from === port)) return;
        const fed = this._feeds(), a = boxName(port), n = (this.tocks = (this.tocks || 0) + (d[0] === 0xF8));
        for (const x of this.set.thru) if (x.from === port && fed.get(boxName(x.to)) === a) {
            this._send(x.to, [...d], t);
            if (d[0] !== 0xF8 || n % 24 === 0) this.flash('in:' + port, 'out:' + x.to);
        }
    }

    _endThru(which) { for (const [k, v] of [...this.passed]) if (which(v)) {
        this.passed.delete(k);
        const off = [0x80 | v.ch, v.note, 0], r = v.user && this.h.room && this.h.room();
        if (!v.user) this._send(v.to, off); else if (r) r.send(v.user, { m: [v.to, ...off] });
    } }

    /** The keyboard and channel (0: any) that always play this track; no port: only when it is selected. */
    playedFrom(id, port, ch) {
        this._first(this.set.ins, id, port, ch);
        for (const k of [...this.held.keys()]) this._release(k);
        this.save();
        return this.scan();
    }

    latch(on) {
        this.set.latch = on;
        this.save();
        if (!on) this._unlatch();
        this.h.changed();
    }
    _unlatch() { for (const [k, v] of [...this.held]) if (v.latched) this._release(k); }

    strips(on) { this.set.strips = on; this.save(); return this.scan(); }

    /** Learning: pick a knob (path), then move a control. */
    learning(on) { this.learn = on ? { path: null } : null; this.h.changed(); return this.scan(); }
    arm(path) { if (this.learn && settingAt(this.h.project, path)) { this.learn.path = path; this.h.changed(); } }
    forget(i) { this.set.map.splice(i, 1); this.save(); this.h.changed(); }

    /** True when the message belonged to a control and must not play a note. */
    _control(port, kind, ch, d, v) {
        const s = this.set, press = kind === 'c' || v > 0;
        if (this.learn && this.learn.path && press && !(kind === 'c' && d >= 120)) {
            const path = this.learn.path, t = settingAt(this.h.project, path);
            s.map = s.map.filter(m => m.path !== path && !(m.port === port && m.kind === kind && m.ch === ch && m.d === d));
            s.map.push({ port, kind, ch, d, path });
            this.learn.path = null;
            this.last.set(port + kind + ch + '.' + d, v);
            this.save();
            if (t) this.h.toast((kind === 'c' ? 'CC ' : 'Note ') + d + ' now works ' + t.name);
            this.h.changed();
            return true;
        }
        const m = s.map.find(x => x.port === port && x.kind === kind && x.ch === ch && x.d === d);
        if (m) {
            const t = settingAt(this.h.project, m.path);
            if (!t) return kind === 'c';                     // its track is gone: the key may play again
            const k = port + kind + ch + '.' + d, was = this.last.get(k) || 0;
            this.last.set(k, v);
            // A button, on a pad or a knob: each press flips it.
            if (!t.spec) { if (kind === 'n' ? v > 0 : v >= 64 && was < 64) this.h.op(t.op(!t.value)); }
            else if (kind === 'c' || v > 0) this.moves.set(m.path, v);
            return true;
        }
        if (s.strips && kind === 'c' && CC[d]) {
            const id = this.h.project.order[ch];
            for (const x of id ? CC[d] : []) {
                const path = 'tr.' + id + '.' + x, t = settingAt(this.h.project, path);
                if (!t) continue;
                if (t.spec) this.moves.set(path, v);
                else if (t.value !== v > 0) this.h.op(t.op(v > 0));
                break;
            }
            return true;
        }
        return false;
    }

    _moves() {
        for (const [path, v] of this.moves) { const t = settingAt(this.h.project, path); if (t && t.spec) this.h.op(t.op(scaled(t.spec, v))); }
        this.moves.clear();
    }

    /** The tracks a key plays: those with this keyboard as their own, else the selected one. */
    _playedBy(port, ch) {
        const p = this.h.project, s = this.set;
        const own = p.order.filter(id => { return (s.ins[id] || []).some(r => (r.port === '*' || r.port === port) && (!+r.ch || +r.ch === ch + 1)); });
        if (own.length) return own.map(id => p.tracks[id]);
        if (s.strips) return p.order[ch] ? [p.tracks[p.order[ch]]] : [];
        if (s.keys !== '*' && s.keys !== port) return [];
        const t = this.h.selected();
        return t ? [t] : [];
    }

    /** The device whose clock comes in right now, or ''. */
    clockFrom() { return performance.now() - this.heard.t < 1000 ? this.heard.port : ''; }

    /** One press: the clock that comes in sets the tempo, Play and Stop. Again: ours does. */
    follow(on) { return this.choose('from', on ? this.clockFrom() || '*' : ''); }

    /** SoupJam has the clock, and the devices hear it: all of them, unless some were picked. */
    lead() { if (!this.set.to.length) this.set.to = ['*']; return this.choose('from', ''); }

    /** One press for a Digitakt: who gives the tempo and presses play. */
    digitakt(leads) {
        const port = this.names(leads ? 'inputs' : 'outputs').find(isDigitakt);
        if (!port) return;
        this.clock.reset();
        this.set.from = leads ? port : '';
        const to = this.set.to.filter(n => !isDigitakt(n));
        this.set.to = leads || to.includes('*') ? to : [...to, port];
        this.save();
        return this.scan();
    }

    // ---- in ------------------------------------------------------------------------------

    recv(port, d, t) {
        const s = this.set;
        if (d[0] >= 0xF0) {
            if (d[0] === 0xF8) this.heard = { port, t };
            if ([0xF2, 0xF8, 0xFA, 0xFB, 0xFC].includes(d[0])) this._thruClock(port, d, t);
            if ((s.from === '*' || s.from === port) && [0xF2, 0xF8, 0xFA, 0xFB, 0xFC].includes(d[0])) this._clock(port, d, t);
            return;
        }
        this._thru(port, d, t);
        const kind = d[0] & 0xF0, ch = d[0] & 15, src = port + '|' + ch, k = src + '|' + d[1] + '|';
        if (kind === 0xB0 ? this._control(port, 'c', ch, d[1], d[2]) : (kind === 0x90 || kind === 0x80) && this._control(port, 'n', ch, d[1], kind === 0x90 ? d[2] : 0)) return;
        if (kind === 0x90 && d[2] > 0) for (const track of this._playedBy(port, ch)) this._press(port, k + track.id, d[1], d[2] / 127, t, track);
        else if (kind === 0x80 || kind === 0x90) { for (const [q, v] of [...this.held]) if (q.startsWith(k) && !v.latched) { if (this.set.latch && (v.voice || v.outs.length)) v.latched = true; else if (this.pedal.has(src)) v.up = src; else this._release(q, t); } }
        else if (kind === 0xB0 && d[1] === 64) {
            if (d[2] >= 64) this.pedal.add(src);
            else { this.pedal.delete(src); for (const [q, v] of [...this.held]) if (v.up === src) this._release(q, t); }
        } else if (kind === 0xB0 && (d[1] === 120 || d[1] === 123)) for (const q of [...this.held.keys()]) if (q.startsWith(src + '|')) this._release(q, t);
    }

    /** The song position at local time t, in steps since the song started. */
    _pos(t) { const r = this.h.transport(); return r.step + (this.h.toHost(t) - r.anchor) * r.bpm / 15000; }
    /** When a step is heard here, as local time. */
    _at(step) { const r = this.h.transport(); return r.anchor + (step - r.step) * 15000 / r.bpm - this.h.toHost(0); }

    _press(port, k, note, vel, t, track) {
        const again = this.held.get(k);
        this._release(k, t);
        if (again && again.latched) return;             // the same key once more: it stops
        // A new chord takes the place of the one that rings on; keys added while others are down join it.
        const mine = [...this.held].filter(([, v]) => v.id === track.id);
        if (mine.every(([, v]) => v.latched)) for (const [q] of mine) this._release(q, t);
        const row = rowFor(track, note), v = { port, id: track.id, row, vel, voice: this.h.play(track, row, vel), step: null, outs: [] };
        for (const r of this.set.routes[track.id] || []) {
            const o = r.port !== port && this._target(track, row, r);
            if (o) { v.outs.push(o); this._send(o.port, [0x90 | o.ch, o.note, Math.max(1, Math.round(vel * 127))]); }
        }
        if (this.record && this.h.transport().playing && this.h.canEdit(track.id)) {
            const pos = this._pos(t), sw = this.h.project.swing, base = Math.floor(pos);
            // The step whose sound was nearest; with swing the odd ones come late.
            let best = null, far = 9;
            for (const s of [base - 1, base, base + 1]) { const d = Math.abs(s + (s % 2 ? sw : 0) - pos); if (s >= 0 && d < far) { far = d; best = s; } }
            v.step = best;
            v.pos = pos;
        }
        if ((this.set.ins[track.id] || []).some(r => r.port === '*' || r.port === port)) this.flash('in:' + port, 'tr:' + track.id);
        for (const o of v.outs) this.flash('tr:' + track.id, 'out:' + o.port);
        this.held.set(k, v);
    }

    _release(k, t = performance.now()) {
        const v = this.held.get(k);
        if (!v) return;
        this.held.delete(k);
        if (v.voice) v.voice.off();
        for (const o of v.outs) this._send(o.port, [0x80 | o.ch, o.note, 0]);
        if (v.step === null) return;
        const l = Math.max(1, Math.min(64, Math.round(this._pos(t) - v.pos)));
        // Written now, a step that is still ahead would sound a second time at once.
        this.pending.push({ id: v.id, row: v.row, step: v.step, l, v: Math.max(0.1, v.vel), due: this._at(v.step) + 500 });
    }

    _write(all) {
        const now = performance.now(), len = loopSteps(this.h.project);
        this.pending = this.pending.filter(n => {
            if (!all && n.due > now) return true;
            const s = n.step % len;
            this.h.addNote(n.id, n.row + ':' + s, { l: Math.min(n.l, len - s), v: n.v });
            return false;
        });
    }

    _clock(port, d, t) {
        const c = this.clock, h = this.h;
        // With several clocks at once, the first one counts until it falls silent.
        if (this.leader !== port && t - c.last < 1000) return;
        if (this.leader !== port) { this.leader = port; c.reset(); this.lastBpm = 0; }
        if (!h.canLead()) { c.running = c.armed = false; c.last = t; return; }
        switch (d[0]) {
            case 0xF2: c.point(d[1] | d[2] << 7); return;
            case 0xFA: c.start(); return;
            case 0xFB: c.cont(); return;
            case 0xFC: c.stop(); h.stop(); return;
        }
        if (c.n % BEAT === 0) this.flash('in:' + port, 'clock');
        const first = c.tick(t), playing = h.transport().playing;
        if (first) { const f = c.fit(); h.start(c.n / TICKS, t, f ? this._range(f.bpm) : h.project.bpm); return; }
        if (!playing) c.running = false;
        else if (!c.running) { const n = Math.round(this._pos(t) * TICKS); if (n >= 0) { c.n = n; c.running = true; } }   // played from here: lock on
        const f = c.fit();
        if (!f || c.times.length < 12 || ++this.count % 6) return;
        const bpm = this._range(f.bpm), steady = Math.abs(bpm - this.lastBpm) < 0.3;
        this.lastBpm = bpm;
        this.outside = Math.abs(bpm - f.bpm) > 0.5;
        if (steady && c.times.length >= 24 && Math.abs(bpm - h.project.bpm) > 0.6) h.tempo(Math.round(bpm));
        if (c.running && !this.outside) h.sync(c.n / TICKS, f.at, bpm);
    }
    count = 0;
    lastBpm = 0;
    _range(bpm) { return Math.min(200, Math.max(50, bpm)); }

    /** Play was pressed in SoupJam: the clock's own count no longer fits. */
    byHand() { this.clock.running = false; }

    // ---- out ---------------------------------------------------------------------------------

    _target(track, row, r) {
        // A Digitakt plays its tracks 1 to 8 with notes 0 to 7, each on that track's channel.
        if (r.ch === 'tracks' && track.type === 'drum') return { port: r.port, ch: row, note: row };
        if (track.type === 'midi' && track.p.grid === 'tracks') return row < 8 ? { port: r.port, ch: row, note: row } : null;
        return { port: r.port, ch: Math.min(15, Math.max(0, (+r.ch || 1) - 1)), note: noteFor(track, row) };
    }

    _send(name, bytes, t) {
        if (!this.access) return;
        const now = performance.now();
        for (const p of this._ports('outputs')) if (p.name === name && !this.busy.has(name)) try { p.send(bytes, t > now ? t : undefined); } catch (e) { /* unplugged */ }
    }

    _clockTo() {
        const s = this.set;
        if (!s.to.length) return [];
        // Never back to the machine we follow.
        return (s.to.includes('*') ? this.names('outputs') : s.to).filter(n => !s.from || n !== (s.from === '*' ? this.leader : s.from));
    }

    /** One note on the track's own device, to hear what a cell plays. */
    tap(track, row, ms) {
        const now = performance.now();
        for (const r of (this.on && this.set.routes[track.id]) || []) {
            const o = this._target(track, row, r);
            if (!o) continue;
            this._send(o.port, [0x90 | o.ch, o.note, 100]);
            this.offs.push({ ...o, on: now, at: now + ms });
        }
    }

    /** What could be a track: [{ name, plays }]; plays: it makes sound, else it is only a keyboard. */
    devices() {
        const outs = this.names('outputs');
        return [...outs.map(name => ({ name, plays: true })), ...this.names('inputs').filter(n => !outs.includes(n)).map(name => ({ name, plays: false }))];
    }

    /** The first channel of this device that no track of the song uses yet. */
    freeChannel(port) {
        const p = this.h.project, used = new Set(p.order.flatMap(id => this.set.routes[id] || []).filter(r => r.port === port).map(r => +r.ch));
        for (let c = 1; c <= 16; c++) if (!used.has(c)) return String(c);
        return '1';
    }

    /** The song jumped or stopped: what was playing on the devices ends. */
    moved() { this._halt(); if (!this.h.transport().playing) { this._unlatch(); this._write(true); } }

    _halt() {
        const now = performance.now();
        if (this.run !== null) for (const n of this.out || []) this._send(n, [0xFC]);
        this.run = this.begin = null;
        this.outStep = null;
        for (const o of this.offs) this._send(o.port, [0x80 | o.ch, o.note, 0], Math.max(now, o.on + 1));   // some still have their note-on ahead
        this.offs.length = 0;
    }

    /** Called often (every 25 ms): hands the devices what is due soon. */
    tick() {
        if (!this.on) return;
        const now = performance.now(), until = now + AHEAD, r = this.h.transport();
        if (this.moves.size && (this.even = !this.even)) this._moves();
        if (this.pending.length) this._write(false);
        this._sendClock(now, until, r);
        this._sendNotes(now, until, r);
    }

    _sendClock(now, until, r) {
        const to = this._clockTo();
        if (this.out && this.out.join('|') !== to.join('|')) {
            if (this.run !== null) for (const n of this.out) if (!to.includes(n)) this._send(n, [0xFC]);
            this.run = this.begin = null;                 // a new device needs a Start of its own
        }
        this.out = to;
        if (!to.length) return;
        const all = (b, t) => { for (const n of to) this._send(n, b, t); };
        const at = n => this._at(n / TICKS) + this.set.shift;
        const beat = 2500 / (r.playing ? r.bpm : this.h.project.bpm);
        if (r.playing && this.run === null) {
            const loop = loopSteps(this.h.project), pos = this._pos(now);
            // Late in the song: come in when the loop comes round, so both start on the one.
            if (this.begin == null) this.begin = pos < 0.5 ? 0 : Math.ceil(pos / loop) * loop * TICKS;
            const t = at(this.begin);
            if (t <= until) { all([0xFA], Math.max(now, t - 2)); this.run = this.begin; this.begin = null; }
        }
        if (this.run !== null) {
            if (at(this.run) < now - 2000) { all([0xFC]); this.run = null; return; }   // asleep too long to catch up
            for (let t = at(this.run); t <= until; t = at(this.run)) { all([0xF8], t); if (this.run % BEAT === 0) for (const n of to) this.flash('clock', 'out:' + n, t); this.run++; this.free = t + beat; }
            return;
        }
        // Not started: the device still hears the tempo.
        const stop = this.begin == null ? Infinity : at(this.begin) - 5;
        if (this.free < now - 200) this.free = now;
        for (; this.free <= until && this.free < stop; this.free += beat) all([0xF8], this.free);
    }

    _sendNotes(now, until, r) {
        const p = this.h.project, len = loopSteps(p), ms = 15000 / r.bpm, shift = this.set.shift;
        const routed = r.playing ? p.order.filter(id => this.set.routes[id]) : [];
        if (!routed.length) this.outStep = null;
        else {
            const pos = this._pos(now - shift);
            if (this.outStep === null || this.outStep < pos - 4) this.outStep = Math.max(0, r.step, Math.ceil(pos - 0.5));
            const solo = p.order.some(id => p.tracks[id].solo);
            for (;; this.outStep++) {
                const s = this.outStep % len, t = this._at(this.outStep) + shift + (this.outStep % 2 ? p.swing * ms : 0);
                if (t > until) break;
                for (const id of routed) {
                    const tr = p.tracks[id];
                    if (tr.mute || (solo && !tr.solo) || (tr.type === 'midi' && this.h.recorded(id))) continue;
                    for (const to of this.set.routes[id]) for (const k in tr.notes) {
                        const [row, step] = k.split(':').map(Number);
                        if (step !== s || (tr.rows && tr.rows[row].mute)) continue;
                        const o = this._target(tr, row, to), on = Math.max(now, t);
                        if (!o) continue;
                        // The same note is still down: it ends just before it starts again.
                        this.offs = this.offs.filter(q => { if (q.port !== o.port || q.ch !== o.ch || q.note !== o.note) return true; this._send(q.port, [0x80 | q.ch, q.note, 0], Math.max(q.on + 1, Math.min(q.at, on - 1))); return false; });
                        this._send(o.port, [0x90 | o.ch, o.note, Math.max(1, Math.round(tr.notes[k].v * 127))], on);
                        this.flash('tr:' + id, 'out:' + o.port, on);
                        this.offs.push({ ...o, on, at: on + tr.notes[k].l * ms * 0.95 });
                    }
                }
            }
        }
        this.offs = this.offs.filter(o => { if (o.at > until) return true; this._send(o.port, [0x80 | o.ch, o.note, 0], o.at); return false; });
    }

    /** One line about what the clock is doing. */
    say() {
        if (this.state === 'nomidi') return 'This browser cannot use MIDI. Open SoupJam in Chrome, Edge or Firefox, or in the app.';
        if (this.state === 'blocked') return 'The browser did not allow MIDI. Allow MIDI devices for this site, then connect again.';
        if (!this.on) return 'Play from a MIDI keyboard, and run in time with synths and drum machines.';
        if (this.busy.size) return 'Another program is using ' + [...this.busy].join(', ') + '. Close it there, then connect again.';
        if (!this.names('inputs').length && !this.names('outputs').length) return 'No MIDI device found. Plug one in and it shows up by itself.';
        const s = this.set;
        if (s.from) {
            if (!this.h.canLead()) return 'Only the host can follow a clock, because it sets the tempo for everyone.';
            if (performance.now() - this.clock.last > 1000) return 'Waiting for a clock' + (s.from === '*' ? '.' : ' from ' + s.from + '.');
            if (this.outside) return 'That clock is outside 50 to 200 BPM, so SoupJam cannot follow it.';
            const f = this.clock.fit();
            return 'Following ' + this.leader + (f ? ': ' + f.bpm.toFixed(1) + ' BPM.' : '.');
        }
        if (this.clockFrom() && !this._clockTo().includes(this.heard.port)) return this.heard.port + ' is sending a clock. Push “MIDI in controls the clock” to follow it.';
        if (this.out && this.out.length) return this.begin ? 'The clock starts when the loop comes round.' : 'Sending the clock to ' + this.out.join(', ') + '.';
        return this.names('outputs').length ? 'SoupJam has the clock. Pick a device under Send clock to, and it follows.' : 'Connected.';
    }
}

/** What somebody says about their devices, with everything odd left out. */
export function cleanPeer(s) {
    const text = v => typeof v === 'string' && v.length > 0 && v.length <= 100, list = v => (Array.isArray(v) ? v.slice(0, 64) : []);
    const ports = o => Object.fromEntries(Object.entries(o && typeof o === 'object' ? o : {}).slice(0, 64).filter(([id]) => /^t[a-z0-9]{1,16}$/.test(id))
        .map(([id, r]) => [id, list(r).filter(x => x && text(x.port)).map(x => ({ port: x.port, ch: x.ch === 'tracks' ? 'tracks' : Math.min(16, Math.max(0, Math.round(+x.ch) || 0)) }))]));
    return {
        inputs: list(s.inputs).filter(text), outputs: list(s.outputs).filter(text), routes: ports(s.routes), ins: ports(s.ins),
        thru: list(s.thru).filter(x => x && text(x.from) && text(x.to)).map(x => ({ from: x.from, to: x.to })),
        cross: list(s.cross).filter(x => x && text(x.from) && text(x.to) && text(x.user)).map(x => ({ from: x.from, to: x.to, user: x.user })),
        from: text(s.from) ? s.from : '', to: list(s.to).filter(text),
    };
}

// ---- the box on the page ------------------------------------------------------------------------

/** The channels a connection can have, [value, text], or null when it has none. */
function channelsOf(p, from, to, l) {
    const t = p.tracks[(from.startsWith('tr:') ? from : to).slice(3)];
    if (!l || !l.on || l.ch === undefined || !t || (from.startsWith('tr:') && t.type === 'midi' && t.p.grid === 'tracks')) return null;
    const o = Array.from({ length: 16 }, (_, c) => [String(c + 1), 'ch ' + (c + 1)]);
    if (!from.startsWith('tr:')) o.unshift(['0', 'all ch']); else if (t.type === 'drum') o.unshift(['tracks', '1 to 8']);
    return o;
}

/** Draws the MIDI box, and returns a function that brings it up to date (cheap to call often). */
export function bindPanel(midi, h) {
    const $ = id => document.getElementById(id);
    const fill = (sel, options, value) => {
        const sig = JSON.stringify(options);
        if (sel.dataset.sig !== sig) {
            sel.dataset.sig = sig;
            sel.textContent = '';
            for (const [v, text] of options) { const o = document.createElement('option'); o.value = v; o.textContent = text; sel.append(o); }
        }
        if (document.activeElement !== sel || sel.value !== value) sel.value = value;
    };
    const list = (kind, value, first) => {
        const names = midi.names(kind), o = [...first, ...names.map(n => [n, n])];
        if (value && value !== '*' && !names.includes(value)) o.push([value, value + ' (not connected)']);
        return o;
    };
    const show = () => {
        const s = midi.set, tr = h.selected(), r = tr && (s.routes[tr.id] || [])[0], to = s.to.length > 1 ? '+' : s.to[0] || '';
        $('midi-btn').textContent = midi.on ? 'Disconnect MIDI' : 'Connect MIDI';
        $('midi-btn').setAttribute('aria-pressed', String(midi.on));
        const note = midi.say();
        if ($('midi-note').textContent !== note) $('midi-note').textContent = note;
        $('midi-set').hidden = !midi.on;
        if (!midi.on) { document.body.classList.remove('learning'); return; }
        fill($('midi-keys'), list('inputs', s.keys, [['*', 'All devices'], ['', 'Off']]), s.keys);
        fill($('midi-from'), list('inputs', s.from, [['', 'SoupJam'], ['*', 'Any device']]), s.from);
        fill($('midi-to'), list('outputs', to === '+' ? '' : to, [['', 'Off'], ['*', 'All devices'], ...(to === '+' ? [['+', s.to.length + ' devices']] : [])]), to);
        const digi = [...midi.names('inputs'), ...midi.names('outputs')].find(isDigitakt);
        $('midi-digi').hidden = !digi;
        if (digi) {
            $('digi-we').setAttribute('aria-pressed', String(s.to.some(n => n === '*' || isDigitakt(n)) && !isDigitakt(s.from)));
            $('digi-it').setAttribute('aria-pressed', String(isDigitakt(s.from)));
        }
        $('midi-follow').setAttribute('aria-pressed', String(!!s.from));
        $('midi-latch').checked = s.latch;
        $('midi-strips').checked = s.strips;
        $('midi-learn').textContent = midi.learn ? 'Done' : 'Learn a control';
        $('midi-learn').setAttribute('aria-pressed', String(!!midi.learn));
        const want = midi.learn && midi.learn.path && settingAt(h.project(), midi.learn.path);
        const say = !midi.learn ? '' : want ? want.name + ': now move a knob or fader, or hit a pad.' : 'Touch a knob, slider, M or S here on the screen.';
        if ($('midi-learn-say').textContent !== say) $('midi-learn-say').textContent = say;
        document.body.classList.toggle('learning', !!midi.learn);
        const maps = s.map.map((m, i) => ({ i, m, t: settingAt(h.project(), m.path) })), sig = JSON.stringify(maps.map(x => [x.m, x.t && x.t.name]));
        if ($('midi-map').dataset.sig !== sig) {
            $('midi-map').dataset.sig = sig;
            $('midi-map').textContent = '';
            for (const { i, m, t } of maps) {
                const li = document.createElement('li'), b = document.createElement('button');
                li.append((m.kind === 'c' ? 'CC ' : 'Note ') + m.d + ', ch ' + (m.ch + 1) + ' → ' + (t ? t.name : 'a track that is gone') + ' ');
                li.title = m.port;
                b.type = 'button'; b.className = 'small'; b.textContent = '✕';
                b.setAttribute('aria-label', 'Forget ' + li.textContent);
                b.addEventListener('click', () => midi.forget(i));
                li.append(b);
                $('midi-map').append(li);
            }
        }
        $('midi-track').hidden = $('midi-own').hidden = !tr;
        if (tr) {
            const own = (s.ins[tr.id] || [])[0];
            $('midi-own-name').textContent = tr.name + ' is played by';
            fill($('midi-own-port'), list('inputs', own ? own.port : '', [['', s.strips ? 'Its own channel' : 'When selected'], ['*', 'Any device']]), own ? own.port : '');
            $('midi-own-ch').hidden = !own;
            if (own) fill($('midi-own-ch'), [['0', 'All ch'], ...Array.from({ length: 16 }, (_, i) => [String(i + 1), 'Ch ' + (i + 1)])], String(+own.ch || 0));
            $('midi-track-name').textContent = tr.name + (tr.type === 'midi' ? ' plays on' : ' also plays on');
            fill($('midi-port'), list('outputs', r ? r.port : '', [['', 'Nothing']]), r ? r.port : '');
            const chs = Array.from({ length: 16 }, (_, i) => [String(i + 1), 'Ch ' + (i + 1)]);
            if (r && tr.type === 'drum' && isDigitakt(r.port)) chs.unshift(['tracks', 'Tracks 1–8']);
            $('midi-ch').hidden = !r || (tr.type === 'midi' && tr.p.grid === 'tracks');
            if (r) fill($('midi-ch'), chs, chs.some(c => c[0] === String(r.ch)) ? String(r.ch) : '1');
        }
        $('midi-rec').checked = midi.record;
        if (document.activeElement !== $('midi-shift')) $('midi-shift').value = s.shift;
        matrix();
    };

    const rack = bindRack(midi, { channels: (from, to, l) => channelsOf(h.project(), from, to, l), changed: () => matrix() });

    // Rows are where MIDI comes from, columns where it goes. A push connects the two.
    const matrix = () => {
        if ($('matrix-dlg').hidden) return;
        const p = h.project(), ins = midi.sources(), outs = midi.names('outputs'), trs = p.order.map(id => ['tr:' + id, p.tracks[id].name, p.tracks[id].color]);
        const room = h.room(), others = room ? room.users.filter(u => midi.peers.has(u.id)) : [];
        const theirs = (kind, key) => others.flatMap(u => midi.peers.get(u.id)[kind].map(n => [key + '@' + u.id + ':' + n, u.name + ' · ' + n, u.color]));
        const rows = [...ins.map(n => ['in:' + n, n]), ...theirs('inputs', 'in'), ...trs, ['clock', 'SoupJam clock']], cols = [...trs, ...outs.map(n => ['out:' + n, n]), ...theirs('outputs', 'out'), ['clock', 'SoupJam clock']];
        const cells = rows.map(r => cols.map(c => midi.link(r[0], c[0]))), sig = JSON.stringify([rows, cols, cells]);
        $('matrix-say').textContent = midi.on ? (ins.length + outs.length ? (rack.on ? 'Drag a cable from one jack to another, or tap one and then the other. ' : 'Push where a row and a column meet. ') + 'A keyboard without a cable to a track plays the selected track.' : midi.say()) : midi.say();
        $('matrix-share').hidden = !room;
        $('matrix-share-in').checked = midi.share;
        $('matrix-others').textContent = !room ? 'In a jam, the others’ devices can be here too.' : others.length ? 'Also here: the devices of ' + others.map(u => u.name).join(', ') + '.' : room.users.length > 1 ? 'Nobody else shares their devices yet. They tick the same box in their own matrix.' : '';
        $('matrix-all').disabled = !midi.on;
        if (rack.on) return rack.update(p, rows, cols, cells);
        const box = $('matrix');
        if (box.dataset.sig === sig) return;
        box.dataset.sig = sig;
        const focus = document.activeElement && document.activeElement.dataset.cell;
        box.textContent = '';
        const make = (tag, text, cls) => { const e = document.createElement(tag); if (text) e.textContent = text; if (cls) e.className = cls; return e; };
        const top = make('tr'), body = make('tbody'), head = make('thead');
        const group = k => (k === 'clock' ? 'g-clock' : k.startsWith('tr:') ? 'g-track' : k.includes('@') && k.indexOf('@') < k.indexOf(':') ? 'g-far' : 'g-dev');
        const corner = make('td'); corner.append(make('span', 'from ↓  to →', 'hint')); top.append(corner);
        for (const [k, name, color] of cols) { const th = make('th', '', group(k)); th.scope = 'col'; th.append(make('span', name)); th.title = name; if (color) th.style.setProperty('--tc', color); top.append(th); }
        head.append(top);
        rows.forEach(([from, name, color], i) => {
            const tr = make('tr'), th = make('th', name, group(from)); th.title = name;
            th.scope = 'row'; if (color) th.style.setProperty('--tc', color);
            tr.append(th);
            cols.forEach(([to, dest], j) => {
                const td = make('td'), l = cells[i][j];
                if (l) {
                    const b = make('button', l.on ? '●' : '', 'cell');
                    b.type = 'button'; b.dataset.cell = from + '>' + to;
                    b.setAttribute('aria-pressed', String(l.on));
                    b.title = name + ' → ' + dest;
                    b.setAttribute('aria-label', name + ' to ' + dest);
                    // The other computer answers with how it is now: wait for that.
                    b.addEventListener('click', () => { if (midi._keeper(from, to)) { b.classList.add('busy'); setTimeout(() => b.classList.remove('busy'), 3000); } midi.connect(from, to, !l.on); });
                    td.append(b);
                    const o = channelsOf(p, from, to, l);
                    if (o) {
                        const s = make('select');
                        s.setAttribute('aria-label', 'Channel from ' + name + ' to ' + dest);
                        s.dataset.cell = 'ch ' + from + '>' + to;
                        fill(s, o, l.ch);
                        s.addEventListener('change', () => midi.connect(from, to, true, from.startsWith('tr:') ? s.value : +s.value));
                        td.append(s);
                    }
                } else td.className = 'none';
                tr.append(td);
            });
            body.append(tr);
        });
        box.append(head, body);
        if (focus) for (const e of box.querySelectorAll('[data-cell]')) if (e.dataset.cell === focus) e.focus();
    };
    $('midi-matrix').addEventListener('click', async () => {
        $('matrix-dlg').hidden = false;
        $('matrix-close').focus();
        if (!midi.on) await midi.start();
        matrix();
    });
    $('matrix-share-in').addEventListener('change', e => midi.sharing(e.target.checked));
    $('matrix-close').addEventListener('click', () => { $('matrix-dlg').hidden = true; });
    $('matrix-dlg').addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); $('matrix-dlg').hidden = true; } });
    $('matrix-all').addEventListener('click', () => midi.connectAll());
    $('matrix-clear').addEventListener('click', () => { if (confirm('Take every MIDI connection on this computer apart?')) midi.disconnectAll(); });
    $('midi-btn').addEventListener('click', async () => {
        if (midi.on) return midi.stop();
        $('midi-btn').disabled = true;
        await midi.start();
        $('midi-btn').disabled = false;
    });
    for (const [id, key] of [['midi-keys', 'keys'], ['midi-from', 'from'], ['midi-to', 'to']]) $(id).addEventListener('change', e => { if (key === 'from' && !e.target.value) midi.lead(); else if (e.target.value !== '+') midi.choose(key, e.target.value); });
    $('midi-follow').addEventListener('click', () => midi.follow(!midi.set.from));
    $('digi-we').addEventListener('click', () => midi.digitakt(false));
    $('digi-it').addEventListener('click', () => midi.digitakt(true));
    $('midi-latch').addEventListener('change', e => midi.latch(e.target.checked));
    $('midi-strips').addEventListener('change', e => midi.strips(e.target.checked));
    $('midi-learn').addEventListener('click', () => midi.learning(!midi.learn));
    // While learning, a touch picks the knob instead of turning it.
    for (const ev of ['pointerdown', 'click']) document.addEventListener(ev, e => {
        const k = midi.learn && e.target.closest && e.target.closest('[data-path]');
        if (!k) return;
        e.preventDefault();
        e.stopPropagation();
        if (ev === 'pointerdown') midi.arm(k.dataset.path);
    }, true);
    const own = () => { const tr = h.selected(); if (tr) midi.playedFrom(tr.id, $('midi-own-port').value, +$('midi-own-ch').value || 0); };
    $('midi-own-port').addEventListener('change', own);
    $('midi-own-ch').addEventListener('change', own);
    const route = () => {
        const tr = h.selected(), port = $('midi-port').value, old = tr && (midi.set.routes[tr.id] || [])[0];
        if (!tr) return;
        const fresh = !old || old.port !== port;
        midi.route(tr.id, port, fresh ? (isDigitakt(port) && tr.type === 'drum' ? 'tracks' : '1') : $('midi-ch').value);
    };
    $('midi-port').addEventListener('change', route);
    $('midi-ch').addEventListener('change', route);
    $('midi-rec').addEventListener('change', e => { midi.record = e.target.checked; });
    $('midi-shift').addEventListener('change', e => { const v = Math.round(+e.target.value) || 0; midi.set.shift = Math.min(100, Math.max(-60, v)); midi.save(); show(); });
    show();
    return show;
}
