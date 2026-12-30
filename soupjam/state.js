/* SoupJam project model.

   Everything that makes the song lives in one plain object, and the only way to
   change it is applyOp(). Ops arrive from other people's browsers, so applyOp is
   also the validator: it clamps every number, checks every key against a
   whitelist and refuses anything it does not understand. A peer can send us
   garbage; the worst it can do is be ignored.

   Every op is idempotent ("set this to that", "delete this"), which is what lets
   the room converge: each browser applies its own edit at once, then applies the
   host's ordered echo of every edit — its own included — so the last write the
   host saw wins everywhere. */

export const STEPS_PER_BAR = 16;
export const MAX_BARS = 8;
export const MAX_STEPS = STEPS_PER_BAR * MAX_BARS;
export const MAX_TRACKS = 12;
export const MAX_NOTES = 1024;
export const ROWS = { drum: 8, synth: 24, sampler: 24, plugin: 24, midi: 24 };
export const DRUM_NAMES = ['KICK', 'SNARE', 'CLAP', 'CL HAT', 'OP HAT', 'TOM', 'RIM', 'COWBELL'];
export const TRACK_TYPES = ['drum', 'synth', 'sampler', 'plugin', 'midi'];
export const MAX_FX = 2;            // VST3 effects on one track
export const MAX_PARAMS = 64;       // parameters of one plug-in that the room can see and turn
export const COLORS = ['#8A5CF6', '#2EC4B6', '#E84393', '#7EE8DD', '#F2C230', '#F28C28', '#5C8DFF', '#86DB5A'];

/* Parameter specs: [key, label, min, max, default, step] or [key, label, [choices], default]. */
export const SPECS = {
    mix: [
        ['vol', 'Vol', 0, 1, 0.8], ['pan', 'Pan', -1, 1, 0],
        ['delay', 'Delay', 0, 1, 0], ['verb', 'Verb', 0, 1, 0.12],
    ],
    drum: [
        ['tune', 'Tune', -12, 12, 0, 1], ['decay', 'Decay', 0.2, 2, 1],
        ['tone', 'Tone', 0, 1, 0.85], ['drive', 'Drive', 0, 1, 0],
    ],
    // Every drum has a small channel of its own: tr.<id>.row.<0..7>.<key>. 80 is as loud as it comes.
    row: [
        ['vol', 'Vol', 0, 1, 0.8], ['pan', 'Pan', -1, 1, 0],
        ['hi', 'High', -12, 12, 0, 1], ['mid', 'Mid', -12, 12, 0, 1], ['lo', 'Low', -12, 12, 0, 1],
    ],
    synth: [
        ['wave', 'Wave', ['saw', 'square', 'triangle', 'sine'], 'saw'],
        ['octave', 'Octave', 1, 6, 2, 1], ['detune', 'Detune', 0, 50, 8, 1],
        ['cutoff', 'Cutoff', 0, 1, 0.42], ['reso', 'Reso', 0, 1, 0.35], ['env', 'Env', 0, 1, 0.5],
        ['attack', 'Attack', 0.001, 1.5, 0.004], ['decay', 'Decay', 0.02, 2, 0.25],
        ['sustain', 'Sustain', 0, 1, 0.4], ['release', 'Release', 0.02, 3, 0.18],
    ],
    sampler: [
        ['root', 'Pitch', -24, 24, 0, 1], ['start', 'Start', 0, 0.95, 0],
        ['attack', 'Attack', 0.001, 1, 0.002], ['release', 'Release', 0.01, 3, 0.15],
        ['oneshot', 'Mode', ['gate', 'one-shot'], 'one-shot'],
        ['chop', 'Chop', ['off', '4', '8', '16'], 'off'],   // rows play slices instead of pitches
    ],
    // A VST3 instrument. The plug-in's own knobs live in pl.params; these are ours.
    plugin: [
        ['octave', 'Octave', 0, 7, 3, 1],
        ['tune', 'Tune', ['432', 'as is'], '432'],
    ],
    // A synth or drum machine on somebody's desk. Which one is that person's own setting
    // (midi.js); what the room hears is its sound, recorded into the track's loop.
    midi: [
        ['octave', 'Octave', 0, 7, 3, 1],
        ['grid', 'Rows', ['notes', 'tracks'], 'notes'],     // tracks: rows 1 to 8 are the device's tracks 1 to 8
    ],
    master: [
        ['vol', 'Master', 0, 1, 0.8], ['filter', 'DJ filter', 0, 1, 0.5],
        ['delayTime', 'Delay', ['1/8', '3/16', '1/4', '3/8'], '3/16'],
        ['delayFb', 'Feedback', 0, 0.9, 0.35], ['verbSize', 'Room', 0, 1, 0.5],
    ],
};

const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

function specFor(group, key) {
    const list = SPECS[group];
    return list ? list.find(s => s[0] === key) : undefined;
}

function sanitizeValue(spec, v) {
    if (Array.isArray(spec[2])) return spec[2].includes(v) ? v : undefined;
    if (typeof v !== 'number' || !Number.isFinite(v)) return undefined;
    let x = clamp(v, spec[2], spec[3]);
    if (spec[5] === 1) x = Math.round(x);
    return x;
}

function defaults(group) {
    const o = {};
    for (const s of SPECS[group]) o[s[0]] = Array.isArray(s[2]) ? s[3] : s[4];
    return o;
}

export function cleanText(s, max) {
    if (typeof s !== 'string') return '';
    // Strip control characters; the UI only ever renders this via textContent anyway.
    // Marks that turn text around or take no room would let one name pass for another.
    return s.replace(/[\u0000-\u001f\u007f-\u009f\u200b\u200e\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g, '').trim().slice(0, max);
}

export function newId() {
    const a = new Uint32Array(2);
    crypto.getRandomValues(a);
    return 't' + a[0].toString(36) + a[1].toString(36).slice(0, 3);
}

const newRows = () => Array.from({ length: ROWS.drum }, () => ({ ...defaults('row'), mute: false }));

export function makeTrack(type, name, id, colorIndex) {
    return {
        ...(type === 'drum' ? { rows: newRows() } : {}),
        id: id || newId(),
        type,
        name: name || type.toUpperCase(),
        color: COLORS[(colorIndex || 0) % COLORS.length],
        mute: false,
        solo: false,
        mix: defaults('mix'),
        p: defaults(type),
        notes: {},          // "row:step" -> { l: length in steps, v: velocity 0.1..1 }
        sample: null,       // { sid, name } for sampler tracks
        pl: null,           // plugin tracks: the VST3 instrument (see cleanPlug)
        fx: [],             // any track: up to MAX_FX VST3 effects, in order
        lock: null,         // { id, name } of the one room member who may change this track
        by: '',             // who renders this track's plug-ins (a room member's id)
        loop: null,         // { sid, bpm, bars, swing } — the rendered audio, when plug-ins are on
    };
}

/** A starter song so a new jam makes sound the moment someone presses play. */
export function newProject() {
    const p = {
        v: 1, bpm: 122, swing: 0, bars: 2,
        master: defaults('master'),
        tracks: {}, order: [],
    };
    const drums = makeTrack('drum', 'Drums', 'tdrums', 0);
    const put = (t, row, steps, vel = 0.8) => { for (const s of steps) t.notes[row + ':' + s] = { l: 1, v: vel }; };
    put(drums, 0, [0, 8, 16, 24], 1);
    put(drums, 0, [14, 30], 0.6);
    put(drums, 2, [4, 12, 20, 28]);
    put(drums, 3, [2, 6, 10, 14, 18, 22, 26, 30], 0.55);
    put(drums, 4, [7, 23], 0.6);
    const bass = makeTrack('synth', 'Bass', 'tbass', 1);
    bass.p.octave = 1;
    bass.p.cutoff = 0.36;
    bass.p.reso = 0.55;
    const line = [[0, 0, 2], [3, 0, 1], [6, 12, 1], [8, 0, 2], [11, 10, 1], [14, 7, 2], [16, 0, 2], [19, 3, 1], [22, 12, 1], [24, 5, 2], [27, 7, 1], [30, 10, 2]];
    for (const [step, row, len] of line) bass.notes[row + ':' + step] = { l: len, v: 0.8 };
    const keys = makeTrack('synth', 'Keys', 'tkeys', 2);
    keys.p.wave = 'triangle';
    keys.p.octave = 3;
    keys.p.attack = 0.02;
    keys.p.release = 0.6;
    keys.p.sustain = 0.6;
    keys.p.cutoff = 0.6;
    keys.mix.vol = 0.55;
    keys.mix.delay = 0.35;
    keys.mix.verb = 0.3;
    for (const [step, rows] of [[0, [12, 15, 19]], [16, [10, 14, 17]]]) for (const r of rows) keys.notes[r + ':' + step] = { l: 6, v: 0.6 };
    for (const t of [drums, bass, keys]) { p.tracks[t.id] = t; p.order.push(t.id); }
    return p;
}

/** Validates a whole project received from a peer (welcome / migration). Returns a clean copy or null. */
export function sanitizeProject(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const p = { v: 1, bpm: 120, swing: 0, bars: 2, master: defaults('master'), tracks: {}, order: [] };
    applyOp(p, { t: 'set', path: 'bpm', v: raw.bpm });
    applyOp(p, { t: 'set', path: 'swing', v: raw.swing });
    applyOp(p, { t: 'set', path: 'bars', v: raw.bars });
    if (raw.master && typeof raw.master === 'object') {
        for (const k of Object.keys(raw.master)) applyOp(p, { t: 'set', path: 'master.' + k, v: raw.master[k] });
    }
    const order = Array.isArray(raw.order) ? raw.order : [];
    for (const id of order.slice(0, MAX_TRACKS)) {
        const t = raw.tracks && raw.tracks[id];
        if (t) applyOp(p, { t: 'add', track: t });
    }
    return p;
}

/**
 * A plug-in as the room sees it: which one, and the parameters anyone may turn.
 * { id, name, vendor, fmt, params: [{ i, n, lo, hi, d, st }], pv: { [i]: value } }
 * The id is the helper's own, which for VST3 is the plug-in's class id, so the
 * same plug-in has the same id on every computer.
 */
export function cleanPlug(raw) {
    if (!raw || typeof raw !== 'object') return null;
    if (typeof raw.id !== 'string' || !/^[A-Za-z0-9:._-]{1,200}$/.test(raw.id)) return null;
    const out = {
        id: raw.id, name: cleanText(raw.name, 40) || 'Plug-in', vendor: cleanText(raw.vendor, 40),
        fmt: raw.fmt === 'clap' ? 'clap' : 'vst3', params: [], pv: {},
    };
    const seen = new Set();
    for (const q of Array.isArray(raw.params) ? raw.params : []) {
        if (out.params.length >= MAX_PARAMS) break;
        if (!q || !Number.isInteger(q.i) || q.i < 0 || q.i > 0xffffffff || seen.has(q.i)) continue;
        const lo = Number(q.lo), hi = Number(q.hi), d = Number(q.d);
        if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi <= lo) continue;
        seen.add(q.i);
        out.params.push({ i: q.i, n: cleanText(q.n, 32) || 'Param', lo, hi, d: Number.isFinite(d) ? clamp(d, lo, hi) : lo, st: q.st === true });
    }
    const pv = raw.pv && typeof raw.pv === 'object' ? raw.pv : {};
    for (const q of out.params) {
        const v = Number(pv[q.i]);
        if (Number.isFinite(v)) out.pv[q.i] = clamp(q.st ? Math.round(v) : v, q.lo, q.hi);
    }
    return out;
}

function cleanLoop(raw) {
    if (!raw || typeof raw !== 'object' || typeof raw.sid !== 'string' || !/^s[a-z0-9]{1,20}$/.test(raw.sid)) return null;
    const bpm = Number(raw.bpm), bars = Number(raw.bars), swing = Number(raw.swing);
    if (!(bpm >= 50 && bpm <= 200) || !(bars >= 1 && bars <= MAX_BARS) || !(swing >= 0 && swing <= 0.6)) return null;
    return { sid: raw.sid, bpm, bars: Math.round(bars), swing };
}

const cleanBy = v => (typeof v === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(v) ? v : '');

function cleanLock(raw) {
    const id = raw && typeof raw === 'object' ? cleanBy(raw.id) : '';
    return id ? { id, name: cleanText(raw.name, 20) || 'Guest' } : null;
}

const ID_RE = /^t[a-z0-9]{1,16}$/;
const trackOf = path => (typeof path === 'string' && path.startsWith('tr.') ? path.split('.')[1] : undefined);
const TRACK_OPS = ['note', 'clear', 'del', 'plug', 'pv', 'sample', 'loop', 'by'];

/** The track that this op would change although somebody else locked it, or null. */
export function lockedFor(p, op, who) {
    if (!op || typeof op !== 'object') return null;
    const id = op.t === 'set' ? trackOf(op.path) : TRACK_OPS.includes(op.t) ? op.id : null;
    const t = typeof id === 'string' && Object.hasOwn(p.tracks, id) ? p.tracks[id] : null;
    if (!t || !t.lock || t.lock.id === who) return null;
    if (op.t === 'loop' && t.by === who) return null;     // the owner's change, rendered on this computer
    return t;
}

function sanitizeTrack(t) {
    if (!t || typeof t !== 'object' || !TRACK_TYPES.includes(t.type)) return null;
    if (typeof t.id !== 'string' || !ID_RE.test(t.id)) return null;
    const out = makeTrack(t.type, cleanText(t.name, 20) || t.type.toUpperCase(), t.id, 0);
    if (typeof t.color === 'string' && COLORS.includes(t.color)) out.color = t.color;
    out.mute = t.mute === true;
    out.solo = t.solo === true;
    for (const g of ['mix', 'p']) {
        const group = g === 'mix' ? 'mix' : t.type;
        const src = t[g] && typeof t[g] === 'object' ? t[g] : {};
        for (const s of SPECS[group]) {
            const v = sanitizeValue(s, src[s[0]]);
            if (v !== undefined) out[g][s[0]] = v;
        }
    }
    if (t.notes && typeof t.notes === 'object') {
        let n = 0;
        for (const k of Object.keys(t.notes)) {
            if (n >= MAX_NOTES) break;
            const v = sanitizeNote(t.type, k, t.notes[k]);
            if (v) { out.notes[k] = v; n++; }
        }
    }
    if (t.type === 'sampler' && t.sample && typeof t.sample.sid === 'string' && /^s[a-z0-9]{1,20}$/.test(t.sample.sid)) {
        out.sample = { sid: t.sample.sid, name: cleanText(t.sample.name, 24) || 'SAMPLE' };
    }
    if (out.rows) out.rows.forEach((r, i) => {
        const src = Array.isArray(t.rows) && t.rows[i];
        if (!src || typeof src !== 'object') return;        // a song from before drums had channels
        for (const s of SPECS.row) { const v = sanitizeValue(s, src[s[0]]); if (v !== undefined) r[s[0]] = v; }
        r.mute = src.mute === true;
    });
    if (t.type === 'plugin') out.pl = cleanPlug(t.pl);
    out.fx = (Array.isArray(t.fx) ? t.fx : []).slice(0, MAX_FX).map(cleanPlug).filter(Boolean);
    out.by = cleanBy(t.by);
    out.lock = cleanLock(t.lock);
    out.loop = cleanLoop(t.loop);
    return out;
}

function sanitizeNote(type, key, v) {
    if (typeof key !== 'string' || !/^\d{1,2}:\d{1,3}$/.test(key)) return null;
    const [r, s] = key.split(':').map(Number);
    if (r >= ROWS[type] || s >= MAX_STEPS) return null;
    if (!v || typeof v !== 'object') return null;
    const l = Number.isFinite(v.l) ? clamp(Math.round(v.l), 1, 64) : 1;
    const vel = Number.isFinite(v.v) ? clamp(v.v, 0.1, 1) : 0.8;
    return { l: type === 'drum' ? 1 : l, v: vel };
}

/**
 * Applies one op in place. Returns the sanitized op if anything was valid (so the
 * host can rebroadcast exactly what it applied), or null if the op was refused.
 */
export function applyOp(p, op) {
    if (!op || typeof op !== 'object') return null;
    // A track is only ever looked up by an id we could have made. '__proto__' or
    // 'constructor' would find something in p.tracks that is no track at all.
    const id = op.t === 'set' ? trackOf(op.path) : op.id;
    if (id !== undefined && !ID_RE.test(id)) return null;
    switch (op.t) {
        case 'set': {
            if (typeof op.path !== 'string') return null;
            const parts = op.path.split('.');
            if (parts.length === 1) {
                const k = parts[0];
                if (k === 'bpm') {
                    if (!Number.isFinite(op.v)) return null;
                    p.bpm = clamp(Math.round(op.v), 50, 200);
                    return { t: 'set', path: 'bpm', v: p.bpm };
                }
                if (k === 'swing') {
                    if (!Number.isFinite(op.v)) return null;
                    p.swing = clamp(op.v, 0, 0.6);
                    return { t: 'set', path: 'swing', v: p.swing };
                }
                if (k === 'bars') {
                    if (!Number.isFinite(op.v)) return null;
                    p.bars = clamp(Math.round(op.v), 1, MAX_BARS);
                    return { t: 'set', path: 'bars', v: p.bars };
                }
                return null;
            }
            if (parts[0] === 'master' && parts.length === 2) {
                const s = specFor('master', parts[1]);
                const v = s && sanitizeValue(s, op.v);
                if (v === undefined) return null;
                p.master[parts[1]] = v;
                return { t: 'set', path: op.path, v };
            }
            if (parts[0] === 'tr' && parts.length >= 3) {
                const t = p.tracks[parts[1]];
                if (!t) return null;
                if (parts.length === 3) {
                    if (parts[2] === 'name') {
                        const v = cleanText(op.v, 20);
                        if (!v) return null;
                        t.name = v;
                        return { t: 'set', path: op.path, v };
                    }
                    if (parts[2] === 'mute' || parts[2] === 'solo') {
                        t[parts[2]] = op.v === true;
                        return { t: 'set', path: op.path, v: t[parts[2]] };
                    }
                    if (parts[2] === 'color') {
                        if (!COLORS.includes(op.v)) return null;
                        t.color = op.v;
                        return { t: 'set', path: op.path, v: op.v };
                    }
                    return null;
                }
                if (parts.length === 5 && parts[2] === 'row' && t.rows && /^[0-7]$/.test(parts[3])) {
                    const s = specFor('row', parts[4]), v = parts[4] === 'mute' ? op.v === true : s && sanitizeValue(s, op.v);
                    if (v === undefined) return null;
                    t.rows[parts[3]][parts[4]] = v;
                    return { t: 'set', path: op.path, v };
                }
                if (parts.length === 4 && (parts[2] === 'mix' || parts[2] === 'p')) {
                    const s = specFor(parts[2] === 'mix' ? 'mix' : t.type, parts[3]);
                    const v = s && sanitizeValue(s, op.v);
                    if (v === undefined) return null;
                    t[parts[2]][parts[3]] = v;
                    return { t: 'set', path: op.path, v };
                }
            }
            return null;
        }
        case 'note': {
            const t = p.tracks[op.id];
            if (!t) return null;
            if (op.v === null) {
                if (typeof op.k !== 'string' || !Object.hasOwn(t.notes, op.k)) return { t: 'note', id: op.id, k: String(op.k).slice(0, 8), v: null };
                delete t.notes[op.k];
                return { t: 'note', id: op.id, k: op.k, v: null };
            }
            const v = sanitizeNote(t.type, op.k, op.v);
            if (!v) return null;
            if (!(op.k in t.notes) && Object.keys(t.notes).length >= MAX_NOTES) return null;
            t.notes[op.k] = v;
            return { t: 'note', id: op.id, k: op.k, v };
        }
        case 'clear': {
            const t = p.tracks[op.id];
            if (!t) return null;
            t.notes = {};
            return { t: 'clear', id: op.id };
        }
        case 'add': {
            const t = sanitizeTrack(op.track);
            if (!t) return null;
            if (p.tracks[t.id]) return { t: 'add', track: p.tracks[t.id] };  // idempotent
            if (p.order.length >= MAX_TRACKS) return null;
            p.tracks[t.id] = t;
            p.order.push(t.id);
            return { t: 'add', track: t };
        }
        case 'track': {
            // From the host only: this is how the track really is.
            const t = sanitizeTrack(op.track);
            if (!t) return null;
            if (!p.tracks[t.id]) p.order.splice(Number.isInteger(op.at) ? clamp(op.at, 0, p.order.length) : p.order.length, 0, t.id);
            p.tracks[t.id] = t;
            return { t: 'track', track: t };
        }
        case 'lock': {
            const t = p.tracks[op.id];
            if (!t) return null;
            t.lock = cleanLock(op.lock);
            return { t: 'lock', id: op.id, lock: t.lock };
        }
        case 'del': {
            if (!p.tracks[op.id]) return { t: 'del', id: String(op.id).slice(0, 20) };
            delete p.tracks[op.id];
            p.order = p.order.filter(x => x !== op.id);
            return { t: 'del', id: op.id };
        }
        case 'move': {
            const i = p.order.indexOf(op.id);
            if (i < 0 || !Number.isFinite(op.to)) return null;
            const to = clamp(Math.round(op.to), 0, p.order.length - 1);
            p.order.splice(i, 1);
            p.order.splice(to, 0, op.id);
            return { t: 'move', id: op.id, to };
        }
        case 'plug': {
            // Sets or clears a plug-in slot: 'inst' (plugin tracks) or an effect index.
            const t = p.tracks[op.id];
            if (!t || t.type === 'midi') return null;       // its sound is not made here
            const by = cleanBy(op.by);
            if (op.slot === 'inst') {
                if (t.type !== 'plugin') return null;
                t.pl = op.pl === null ? null : cleanPlug(op.pl);
                if (op.pl !== null && !t.pl) return null;
            } else if (Number.isInteger(op.slot) && op.slot >= 0 && op.slot <= MAX_FX) {
                if (op.pl === null) {
                    if (op.slot >= t.fx.length) return null;
                    t.fx.splice(op.slot, 1);
                } else {
                    const pl = cleanPlug(op.pl);
                    if (!pl || op.slot > t.fx.length || (op.slot === t.fx.length && t.fx.length >= MAX_FX)) return null;
                    t.fx[op.slot] = pl;
                }
            } else return null;
            if (by) t.by = by;
            t.loop = null;          // the old render no longer matches
            return { t: 'plug', id: op.id, slot: op.slot, pl: op.slot === 'inst' ? t.pl : (op.pl === null ? null : t.fx[op.slot]), by: t.by };
        }
        case 'pv': {
            const t = p.tracks[op.id];
            if (!t) return null;
            const pl = op.slot === 'inst' ? t.pl : (Number.isInteger(op.slot) ? t.fx[op.slot] : null);
            if (!pl) return null;
            const q = pl.params.find(x => x.i === op.k);
            if (!q || !Number.isFinite(op.v)) return null;
            pl.pv[q.i] = clamp(q.st ? Math.round(op.v) : op.v, q.lo, q.hi);
            return { t: 'pv', id: op.id, slot: op.slot, k: q.i, v: pl.pv[q.i] };
        }
        case 'loop': {
            const t = p.tracks[op.id];
            if (!t) return null;
            if (op.loop === null) { t.loop = null; return { t: 'loop', id: op.id, loop: null }; }
            const l = cleanLoop(op.loop);
            if (!l) return null;
            t.loop = l;
            return { t: 'loop', id: op.id, loop: l };
        }
        case 'by': {
            const t = p.tracks[op.id];
            const by = cleanBy(op.by);
            if (!t || !by) return null;
            t.by = by;
            return { t: 'by', id: op.id, by };
        }
        case 'sample': {
            const t = p.tracks[op.id];
            if (!t || t.type !== 'sampler') return null;
            if (typeof op.sid !== 'string' || !/^s[a-z0-9]{1,20}$/.test(op.sid)) return null;
            t.sample = { sid: op.sid, name: cleanText(op.name, 24) || 'SAMPLE' };
            return { t: 'sample', id: op.id, sid: op.sid, name: t.sample.name };
        }
        default:
            return null;
    }
}

/** Index of the given step within the loop. */
export function loopSteps(p) { return p.bars * STEPS_PER_BAR; }
