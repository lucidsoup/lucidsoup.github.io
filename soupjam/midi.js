/* MIDI devices: keyboards in, synths and drum machines out, and clock both ways.

   ClockIn turns another machine's clock (24 ticks a beat) into a tempo and a song
   position. Midi does the rest: it plays keys on the selected track, sends tracks to
   devices, sends our clock, and lets another machine lead. All of it is set per
   computer; the room only sees the resulting notes, tempo and play/stop.

   Times are performance.now() milliseconds, which is also what Web MIDI uses. The
   APC40 is not ours: apc.js has it. Nothing here touches the page except bindPanel(). */

import { ROWS, loopSteps } from './state.js?v=5';

const KEY = 'soupjam.midi.v1';
const TICKS = 6;                    // clock ticks in one step (24 a beat, 4 steps a beat)
const AHEAD = 100;                  // ms of clock and notes handed to the device early
const isApc = name => /apc\s*40/i.test(name || '');
export const isDigitakt = name => /digitakt/i.test(name || '');

// ---- notes <-> rows ---------------------------------------------------------------------

const DRUM_OUT = [36, 38, 39, 42, 46, 45, 37, 56];                 // General MIDI, in row order
const DRUM_IN = { 35: 0, 36: 0, 37: 6, 38: 1, 39: 2, 40: 1, 41: 5, 42: 3, 43: 5, 44: 3, 45: 5, 46: 4, 47: 5, 56: 7 };

/** The row a key plays: C3 (48) is the bottom of the grid; drums follow General MIDI. */
export function rowFor(track, note) {
    if (track.type === 'drum') return DRUM_IN[note] ?? DRUM_IN[36 + note % 12];
    const cuts = track.type === 'sampler' ? +track.p.chop || 0 : 0;
    if (cuts) return (((note - 36) % cuts) + cuts) % cuts;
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
 *      tempo(bpm), toast(text), changed() }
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
        this.pedal = new Set();
        this.record = false;
        this.run = null;                // our clock while the song plays: the next tick to send
        this.free = 0;                  // our clock while it does not: when the next tick is due
        this.outStep = null;
        this.out = null;                // names the clock went to last
        let s = {};
        try { s = JSON.parse(store.getItem(KEY)) || {}; } catch (e) { /* nothing saved */ }
        const str = (v, d) => (typeof v === 'string' ? v : d);
        this.set = {
            keys: str(s.keys, '*'), from: str(s.from, ''), to: str(s.to, ''),    // a port's name, '*' for all, '' for none
            shift: Number.isFinite(s.shift) ? Math.min(100, Math.max(-60, s.shift)) : 0,
            routes: s.routes && typeof s.routes === 'object' ? s.routes : {},       // track id -> { port, ch }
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
        clearTimeout(this.timer);
        this.access.onstatechange = null;
        const ports = [...this.access.inputs.values(), ...this.access.outputs.values()].filter(p => !isApc(p.name));
        for (const p of ports) if ('onmidimessage' in p) p.onmidimessage = null;
        setTimeout(() => { if (!this.on) for (const p of ports) { const c = p.close(); if (c && c.catch) c.catch(() => {}); } }, 250);   // after the last messages
        this._state('off');
    }

    /** Silence and Stop, now: also when the page closes. */
    quiet() {
        this._halt();
        for (const k of [...this.held.keys()]) this._release(k);
        this.pedal.clear();
        this.pending.length = 0;
        this.clock.reset();
    }

    _state(s) { this.state = s; this.h.changed(); }
    _ports(kind) { return this.access ? [...this.access[kind].values()].filter(p => p.state === 'connected' && !isApc(p.name)) : []; }
    names(kind) { return [...new Set(this._ports(kind).map(p => p.name))]; }

    async scan() {
        if (!this.on) return;
        const s = this.set, busy = new Set();
        const used = new Set(Object.values(s.routes).map(r => r && r.port));
        await Promise.all([
            ...this._ports('inputs').map(async p => {
                if (![s.keys, s.from].some(w => w === '*' || w === p.name)) { p.onmidimessage = null; return; }
                try { await p.open(); p.onmidimessage = e => this.recv(p.name, e.data, e.timeStamp || performance.now()); } catch (e) { busy.add(p.name); }
            }),
            ...this._ports('outputs').map(async p => {
                if (s.to !== '*' && s.to !== p.name && !used.has(p.name)) return;
                try { await p.open(); } catch (e) { busy.add(p.name); }
            }),
        ]);
        const ins = new Set(this.names('inputs'));
        for (const [k, v] of [...this.held]) if (!ins.has(v.port)) this._release(k);   // unplugged with a key down
        this.busy = busy;
        this.h.changed();
    }

    choose(key, v) {
        this.set[key] = v;
        if (key === 'from') this.clock.reset();
        this.save();
        return this.scan();
    }

    route(id, port, ch) {
        if (port) this.set.routes[id] = { port, ch };
        else delete this.set.routes[id];
        this.save();
        return this.scan();
    }

    /** One press for a Digitakt: who gives the tempo and presses play. */
    digitakt(leads) {
        const port = this.names(leads ? 'inputs' : 'outputs').find(isDigitakt);
        if (!port) return;
        this.clock.reset();
        this.set.from = leads ? port : '';
        this.set.to = leads ? (isDigitakt(this.set.to) ? '' : this.set.to) : port;
        this.save();
        return this.scan();
    }

    // ---- in ------------------------------------------------------------------------------

    recv(port, d, t) {
        const s = this.set;
        if (d[0] >= 0xF0) {
            if ((s.from === '*' || s.from === port) && [0xF2, 0xF8, 0xFA, 0xFB, 0xFC].includes(d[0])) this._clock(port, d, t);
            return;
        }
        if (s.keys !== '*' && s.keys !== port) return;
        const kind = d[0] & 0xF0, src = port + '|' + (d[0] & 15), k = src + '|' + d[1];
        if (kind === 0x90 && d[2] > 0) this._press(port, k, d[1], d[2] / 127, t);
        else if (kind === 0x80 || kind === 0x90) { const v = this.held.get(k); if (v && this.pedal.has(src)) v.up = src; else this._release(k, t); }
        else if (kind === 0xB0 && d[1] === 64) {
            if (d[2] >= 64) this.pedal.add(src);
            else { this.pedal.delete(src); for (const [q, v] of [...this.held]) if (v.up === src) this._release(q, t); }
        } else if (kind === 0xB0 && (d[1] === 120 || d[1] === 123)) for (const q of [...this.held.keys()]) if (q.startsWith(src + '|')) this._release(q, t);
    }

    /** The song position at local time t, in steps since the song started. */
    _pos(t) { const r = this.h.transport(); return r.step + (this.h.toHost(t) - r.anchor) * r.bpm / 15000; }
    /** When a step is heard here, as local time. */
    _at(step) { const r = this.h.transport(); return r.anchor + (step - r.step) * 15000 / r.bpm - this.h.toHost(0); }

    _press(port, k, note, vel, t) {
        this._release(k, t);
        const track = this.h.selected();
        if (!track) return;
        const row = rowFor(track, note), v = { port, id: track.id, row, vel, voice: this.h.play(track, row, vel), step: null };
        const r = this.set.routes[track.id];
        if (r && r.port !== port) { v.out = this._target(track, row, r); this._send(r.port, [0x90 | v.out.ch, v.out.note, Math.max(1, Math.round(vel * 127))]); }
        if (this.record && this.h.transport().playing && this.h.canEdit(track.id)) {
            const pos = this._pos(t), sw = this.h.project.swing, base = Math.floor(pos);
            // The step whose sound was nearest; with swing the odd ones come late.
            let best = null, far = 9;
            for (const s of [base - 1, base, base + 1]) { const d = Math.abs(s + (s % 2 ? sw : 0) - pos); if (s >= 0 && d < far) { far = d; best = s; } }
            v.step = best;
            v.pos = pos;
        }
        this.held.set(k, v);
    }

    _release(k, t = performance.now()) {
        const v = this.held.get(k);
        if (!v) return;
        this.held.delete(k);
        if (v.voice) v.voice.off();
        if (v.out) this._send(v.out.port, [0x80 | v.out.ch, v.out.note, 0]);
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
        return { port: r.port, ch: Math.min(15, Math.max(0, (+r.ch || 1) - 1)), note: noteFor(track, row) };
    }

    _send(name, bytes, t) {
        if (!this.access) return;
        const now = performance.now();
        for (const p of this._ports('outputs')) if (p.name === name && !this.busy.has(name)) try { p.send(bytes, t > now ? t : undefined); } catch (e) { /* unplugged */ }
    }

    _clockTo() {
        const s = this.set;
        if (!s.to) return [];
        // Never back to the machine we follow.
        return (s.to === '*' ? this.names('outputs') : [s.to]).filter(n => !s.from || n !== (s.from === '*' ? this.leader : s.from));
    }

    /** The song jumped or stopped: what was playing on the devices ends. */
    moved() { this._halt(); if (!this.h.transport().playing) this._write(true); }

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
            for (let t = at(this.run); t <= until; t = at(this.run)) { all([0xF8], t); this.run++; this.free = t + beat; }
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
                    if (tr.mute || (solo && !tr.solo)) continue;
                    for (const k in tr.notes) {
                        const [row, step] = k.split(':').map(Number);
                        if (step !== s || (tr.rows && tr.rows[row].mute)) continue;
                        const o = this._target(tr, row, this.set.routes[id]), on = Math.max(now, t);
                        // The same note is still down: it ends just before it starts again.
                        this.offs = this.offs.filter(q => { if (q.port !== o.port || q.ch !== o.ch || q.note !== o.note) return true; this._send(q.port, [0x80 | q.ch, q.note, 0], Math.max(q.on + 1, Math.min(q.at, on - 1))); return false; });
                        this._send(o.port, [0x90 | o.ch, o.note, Math.max(1, Math.round(tr.notes[k].v * 127))], on);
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
        if (this.out && this.out.length) return this.begin ? 'The clock starts when the loop comes round.' : 'Sending the clock to ' + this.out.join(', ') + '.';
        return 'Connected.';
    }
}

// ---- the box on the page ------------------------------------------------------------------------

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
        const s = midi.set, tr = h.selected(), r = tr && s.routes[tr.id];
        $('midi-btn').textContent = midi.on ? 'Disconnect MIDI' : 'Connect MIDI';
        $('midi-btn').setAttribute('aria-pressed', String(midi.on));
        const note = midi.say();
        if ($('midi-note').textContent !== note) $('midi-note').textContent = note;
        $('midi-set').hidden = !midi.on;
        if (!midi.on) return;
        fill($('midi-keys'), list('inputs', s.keys, [['*', 'All devices'], ['', 'Off']]), s.keys);
        fill($('midi-from'), list('inputs', s.from, [['', 'Off'], ['*', 'Any device']]), s.from);
        fill($('midi-to'), list('outputs', s.to, [['', 'Off'], ['*', 'All devices']]), s.to);
        const digi = [...midi.names('inputs'), ...midi.names('outputs')].find(isDigitakt);
        $('midi-digi').hidden = !digi;
        if (digi) {
            $('digi-we').setAttribute('aria-pressed', String(isDigitakt(s.to) && !isDigitakt(s.from)));
            $('digi-it').setAttribute('aria-pressed', String(isDigitakt(s.from)));
        }
        $('midi-track').hidden = !tr;
        if (tr) {
            $('midi-track-name').textContent = tr.name + ' also plays on';
            fill($('midi-port'), list('outputs', r ? r.port : '', [['', 'Nothing']]), r ? r.port : '');
            const chs = Array.from({ length: 16 }, (_, i) => [String(i + 1), 'Ch ' + (i + 1)]);
            if (r && tr.type === 'drum' && isDigitakt(r.port)) chs.unshift(['tracks', 'Tracks 1–8']);
            $('midi-ch').hidden = !r;
            if (r) fill($('midi-ch'), chs, chs.some(c => c[0] === String(r.ch)) ? String(r.ch) : '1');
        }
        $('midi-rec').checked = midi.record;
        if (document.activeElement !== $('midi-shift')) $('midi-shift').value = s.shift;
    };
    $('midi-btn').addEventListener('click', async () => {
        if (midi.on) return midi.stop();
        $('midi-btn').disabled = true;
        await midi.start();
        $('midi-btn').disabled = false;
    });
    for (const [id, key] of [['midi-keys', 'keys'], ['midi-from', 'from'], ['midi-to', 'to']]) $(id).addEventListener('change', e => midi.choose(key, e.target.value));
    $('digi-we').addEventListener('click', () => midi.digitakt(false));
    $('digi-it').addEventListener('click', () => midi.digitakt(true));
    const route = () => {
        const tr = h.selected(), port = $('midi-port').value, old = tr && midi.set.routes[tr.id];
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
