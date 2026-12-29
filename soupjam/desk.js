/* SoupJam's mixer, laid out the way Voicemeeter is: strips on the left, outputs on
   the right, and on every strip buttons that say where it goes.

     A1   what you hear: your speakers or headphones
     A2   a second output of this computer (a recorder, a stream, other headphones)
     B    what the room gets from you, live

   A strip is: mono · gate and comp · EQ · pan · fader · A1 A2 B. Nothing here is
   shared: it is this person's own mix. The tracks in the panel are the exception;
   they are the song's, and belong to everybody.

   One rule matters more than the rest: bringing a program in through a virtual
   cable must not take its sound away from the person who plays it. So a cable is
   heard on A1 from the start, and when the computer's own output is that very
   cable, A1 moves to a real speaker. */

const KEY = 'soupjam.desk.v1';
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const LIMITS = { vol: [-60, 12], pan: [-1, 1], lo: [-12, 12], mid: [-12, 12], hi: [-12, 12], gate: [0, 10], comp: [0, 10] };
const START = { vol: 0, pan: 0, lo: 0, mid: 0, hi: 0, gate: 0, comp: 0, mono: false, mute: false, solo: false, a1: true, a2: false, b: false };
/** Where each kind of strip can go. */
const ROUTES = { in: ['a1', 'a2', 'b'], mic: ['a1', 'a2', 'b'], share: ['b'], jam: ['a1', 'a2'], friend: ['a1', 'a2'] };

export const gainOf = db => (db <= -60 ? 0 : 10 ** (db / 20));
/** The 0..1 sliders elsewhere on the page are squared, so they are 40 dB per tenfold. */
export const sliderToDb = v => (v <= 0.0316 ? -60 : 40 * Math.log10(v));
export const dbToSlider = db => (db <= -60 ? 0 : Math.min(1, 10 ** (db / 40)));

// ---- which devices are cables --------------------------------------------------------------

const bare = l => String(l || '').replace(/^(default|communications)( -)? /i, '');
/** A cable from one program to another. Voicemeeter is none: it already plays what it gets. */
export const isCable = l => /\bcable\b|blackhole|soundflower|virtual audio/i.test(l || '') && !/voicemeeter/i.test(l);
/** An input that hears the computer's own output: playing it back would howl. */
export const isMirror = l => /stereo ?mi[xs]|what u hear|wave out|loopback/i.test(l || '');
const family = l => bare(l).replace(/\b(in|out)(put)?\b/gi, '').replace(/[^a-z0-9]+/gi, '').toLowerCase();
export const sameCable = (input, output) => isCable(input) && family(input) === family(output);

/** The best real speaker among [{ deviceId, label }], or null. */
export function realOutput(outs) {
    const can = outs.filter(o => !['default', 'communications', ''].includes(o.deviceId) && !isCable(o.label) && !/voicemeeter/i.test(o.label));
    // Someone who made a cable the default usually left the calls on their real speakers.
    const calls = outs.find(o => o.deviceId === 'communications');
    const same = calls && can.find(o => o.label === bare(calls.label));
    const rank = o => (/head(phone|set)|ear|speaker|realtek|scarlett|focusrite|interface|usb/i.test(o.label) ? 2 : 0) - (/hdmi|displayport|nvidia|high definition audio|display audio/i.test(o.label) && !/realtek/i.test(o.label) ? 1 : 0);
    return same || can.sort((a, b) => rank(b) - rank(a))[0] || null;
}

// ---- the mixer -----------------------------------------------------------------------------

function clean(raw, base = START) {
    const s = { ...base };
    if (raw && typeof raw === 'object') {
        for (const k of Object.keys(s)) {
            if (LIMITS[k]) { if (Number.isFinite(raw[k])) s[k] = clamp(raw[k], ...LIMITS[k]); } else if (typeof raw[k] === 'boolean') s[k] = raw[k];
        }
    }
    return s;
}

export class Desk {
    /** h: toast(text), changed(key) */
    constructor(h) {
        this.h = h;
        this.ctx = null;
        this.strips = new Map();
        const was = (() => { try { return JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) { return null; } })() || {};
        const obj = x => (x && typeof x === 'object' && !Array.isArray(x) ? x : {});
        this.saved = obj(was.strips);
        this.hear = obj(was.hear);              // input name -> did this person want to hear it
        const out = (k, dev) => { const o = obj(obj(was.outs)[k]); return { ...clean(o), dev: typeof o.dev === 'string' ? o.dev : dev, label: typeof o.label === 'string' ? o.label : '' }; };
        this.outs = { a1: out('a1', ''), a2: out('a2', 'off'), b: out('b', '') };
        for (const o of Object.values(this.outs)) o.mute = false;          // never start silent
        this.nodes = {};
        this.dynamics = null;                   // the promise of the worklet
    }

    save() {
        clearTimeout(this._later);
        this._later = setTimeout(() => {
            const names = Object.keys(this.saved);
            for (const k of names.slice(0, Math.max(0, names.length - 60))) delete this.saved[k];
            try { localStorage.setItem(KEY, JSON.stringify({ strips: this.saved, hear: this.hear, outs: this.outs })); } catch (e) { /* storage full */ }
        }, 300);
    }

    // ---- sound

    start(ctx) {
        this.ctx = ctx;
        for (const k of ['a1', 'a2', 'b']) {
            const n = this.nodes[k] = { in: ctx.createGain(), ...this._eq(), vol: ctx.createGain(), meter: this._meter() };
            n.in.connect(n.lo).connect(n.mid).connect(n.hi).connect(n.vol).connect(n.meter);
            if (k === 'a1') n.vol.connect(ctx.destination);
            else { n.dest = ctx.createMediaStreamDestination(); n.vol.connect(n.dest); }
            this._applyOut(k);
        }
        for (const k of ['a1', 'a2']) if (this.outs[k].dev !== (k === 'a1' ? '' : 'off')) this.setDevice(k, this.outs[k].dev, true);
    }

    /** What the room gets from B, as a stream. */
    get stream() { return this.nodes.b.dest.stream; }

    _eq() {
        const f = (type, hz) => { const x = this.ctx.createBiquadFilter(); x.type = type; x.frequency.value = hz; x.gain.value = 0; return x; };
        const mid = f('peaking', 1000);
        mid.Q.value = 0.7;
        return { lo: f('lowshelf', 200), mid, hi: f('highshelf', 5000) };
    }

    _meter() { const m = this.ctx.createAnalyser(); m.fftSize = 1024; return m; }

    /**
     * The strip `key`, made when it is new. opts: name, kind, save (what its settings
     * are remembered by), to (where B goes, when not to the room's live sound).
     */
    strip(key, opts) {
        const old = this.strips.get(key);
        if (old) return old;
        const { name, kind, save = key, to } = opts, ctx = this.ctx;
        const s = { key, name, kind, save, label: '', live: true, set: clean(this.saved[save], { ...START, a1: kind === 'jam' || kind === 'friend', b: kind === 'mic' || kind === 'share' }), sends: {}, dyn: null };
        s.set.mute = s.set.solo = false;
        if (kind === 'in') s.set.a1 = s.set.b = false;                 // set when an input opens; never live by itself
        if (kind === 'mic' || kind === 'share') s.set.b = true;         // those have a switch of their own
        Object.assign(s, { in: ctx.createGain(), ...this._eq(), pan: ctx.createStereoPanner(), fader: ctx.createGain(), meter: this._meter() });
        s.in.channelCountMode = 'explicit';
        s.in.connect(s.lo).connect(s.mid).connect(s.hi).connect(s.pan).connect(s.fader).connect(s.meter);
        for (const r of ROUTES[kind]) {
            const g = s.sends[r] = ctx.createGain();
            g.gain.value = 0;
            s.fader.connect(g).connect(r === 'b' && to ? to : this.nodes[r].in);
        }
        this.strips.set(key, s);
        this._apply(s);
        this._balance();
        this.h.changed(key);
        return s;
    }

    drop(key) {
        const s = this.strips.get(key);
        if (!s) return;
        this.strips.delete(key);
        for (const n of [s.in, s.lo, s.mid, s.hi, s.pan, s.fader, ...Object.values(s.sends)]) n.disconnect();
        if (s.dyn) { s.dyn.port.postMessage('end'); s.dyn.disconnect(); }
        this._balance();
        this.h.changed(key);
    }

    can(s, route) { return ROUTES[s.kind].includes(route); }

    set(key, k, v) {
        const s = this.strips.get(key);
        if (!s || !(k in START) || (/^(a1|a2|b)$/.test(k) && !this.can(s, k))) return;
        s.set[k] = LIMITS[k] ? clamp(+v || 0, ...LIMITS[k]) : !!v;
        if (s.kind === 'in' && k === 'a1' && s.label) {
            delete this.hear[s.label];                                  // the newest goes last
            this.hear[s.label] = s.set.a1;
            const names = Object.keys(this.hear);
            if (names.length > 20) delete this.hear[names[0]];
            if (s.set.a1 && isMirror(s.label)) this.h.toast('Careful: this input hears your speakers. Turn A1 off if it starts to howl.');
        }
        const { mute, solo, b, ...keep } = s.set;                       // these three start fresh every time
        this.saved[s.save] = keep;
        this._apply(s);
        if (k === 'solo' || k === 'a1' || k === 'a2' || k === 'b') this._balance();
        this.save();
        this.h.changed(key, k);
    }

    setOut(k, key, v) {
        const o = this.outs[k];
        o[key] = LIMITS[key] ? clamp(+v || 0, ...LIMITS[key]) : !!v;
        this._applyOut(k);
        this.save();
        this.h.changed(k, key);
    }

    _ease(param, v) { param.setTargetAtTime(v, this.ctx.currentTime, 0.02); }

    _apply(s) {
        const v = s.set;
        for (const k of ['lo', 'mid', 'hi']) this._ease(s[k].gain, v[k]);
        this._ease(s.pan.pan, v.pan);
        this._ease(s.fader.gain, v.mute ? 0 : gainOf(v.vol));
        if (s.in.channelCount !== (v.mono ? 1 : 2)) s.in.channelCount = v.mono ? 1 : 2;
        this._dyn(s);
    }

    /** Gate and comp cost something, so they are only in the path of a strip that uses them. */
    async _dyn(s) {
        const want = s.set.gate > 0 || s.set.comp > 0;
        if (want && !s.dyn && this.ctx.audioWorklet) {
            this.dynamics = this.dynamics || this.ctx.audioWorklet.addModule('./desk-worklet.js?v=1');
            try { await this.dynamics; } catch (e) { this.dynamics = null; this.h.toast('This browser cannot run the gate and comp'); return; }
            if (s.dyn || !this.strips.has(s.key) || this.strips.get(s.key) !== s || !(s.set.gate > 0 || s.set.comp > 0)) return;
            s.dyn = new AudioWorkletNode(this.ctx, 'soupjam-dynamics', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2] });
            s.in.disconnect();
            s.in.connect(s.dyn).connect(s.lo);
        }
        if (!s.dyn) return;
        s.dyn.port.postMessage({ gate: s.set.gate, comp: s.set.comp });
        if (!want) {
            s.in.disconnect();
            s.in.connect(s.lo);
            s.dyn.port.postMessage('end');
            s.dyn.disconnect();
            s.dyn = null;
        }
    }

    /** Solo is for your ears: it changes A1 and A2, never what the room hears. */
    _balance() {
        const solo = [...this.strips.values()].some(s => s.set.solo && (this.can(s, 'a1')));
        for (const s of this.strips.values()) {
            for (const [r, g] of Object.entries(s.sends)) this._ease(g.gain, s.set[r] && (r === 'b' || !solo || s.set.solo) ? 1 : 0);
        }
    }

    _applyOut(k) {
        const n = this.nodes[k], o = this.outs[k];
        if (!n) return;
        for (const b of ['lo', 'mid', 'hi']) this._ease(n[b].gain, o[b]);
        this._ease(n.vol.gain, o.mute ? 0 : gainOf(o.vol));
        n.in.channelCountMode = 'explicit';
        if (n.in.channelCount !== (o.mono ? 1 : 2)) n.in.channelCount = o.mono ? 1 : 2;
    }

    /** Peak of a strip or an output, 0..1 and over. */
    level(key) {
        const m = (this.strips.get(key) || this.nodes[key] || {}).meter;
        if (!m) return 0;
        const a = this._buf || (this._buf = new Float32Array(1024));
        m.getFloatTimeDomainData(a);
        let pk = 0;
        for (let i = 0; i < a.length; i++) pk = Math.max(pk, Math.abs(a[i]));
        return pk;
    }

    // ---- outputs

    canRoute(k) {
        return k === 'a1' ? typeof AudioContext !== 'undefined' && 'setSinkId' in AudioContext.prototype
            : typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype;
    }

    async outputs() {
        if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return [];
        return (await navigator.mediaDevices.enumerateDevices().catch(() => [])).filter(d => d.kind === 'audiooutput');
    }

    async setDevice(k, dev, quiet) {
        const o = this.outs[k], all = await this.outputs();
        let d = all.find(x => x.deviceId === dev);
        if (!d && o.label && dev === o.dev) d = all.find(x => x.label === o.label);      // the same device under a new id
        const id = d ? d.deviceId : dev, off = k === 'a2' && id === 'off';
        try {
            if (k === 'a1') { if (this.ctx.setSinkId) await this.ctx.setSinkId(id); } else if (off) {
                if (this.second) { this.second.pause(); this.second.srcObject = null; this.second = null; }
            } else {
                const el = this.second || new Audio();
                await el.setSinkId(id);
                el.srcObject = this.nodes.a2.dest.stream;
                this.second = el;
                await el.play();
            }
            Object.assign(o, { dev: id, label: d ? d.label : '' });
        } catch (e) {
            // A device that is not there now stays chosen; until then A1 plays on the default one.
            if (!quiet || !d) this.h.toast((o.label || 'That output') + ' is not there. ' + (k === 'a1' ? 'You hear SoupJam on the default output.' : 'A2 is silent.'));
            if (!quiet) { this.h.changed(k, 'dev'); return false; }
        }
        this.save();
        this.h.changed(k, 'dev');
        return true;
    }

    // ---- inputs

    /** An input opened: decide if the person should hear it, and keep their speakers theirs. */
    async opened(key, label, heard = false) {
        const s = this.strips.get(key);
        s.label = label;
        s.set.a1 = typeof this.hear[label] === 'boolean' ? this.hear[label] : heard || isCable(label);
        this._balance();
        this.h.changed(key, 'a1');
        const all = await this.outputs();
        const into = k => { const o = this.outs[k]; return (all.find(d => d.deviceId === (o.dev || 'default')) || o).label; };
        if (sameCable(label, into('a2')) && this.outs.a2.dev !== 'off') {
            await this.setDevice('a2', 'off');
            this.h.toast('A2 is off now: it played into the same cable that comes in here.');
        }
        if (sameCable(label, into('a1'))) {
            const to = this.canRoute('a1') ? realOutput(all) : null;
            if (to && await this.setDevice('a1', to.deviceId)) this.h.toast('You hear everything on ' + to.label + ' now. Choose another under A1 in the mixer.');
            else {
                s.set.a1 = false;                       // hearing it here would send it round and round
                this._balance();
                this.h.changed(key, 'a1');
                this.h.toast('Your computer plays into the same cable that comes in here. Choose your speakers in the sound settings of the computer.');
            }
        } else if (s.set.a1 && isCable(label)) this.h.toast('You still hear ' + label + ': the mixer plays it on A1.');
    }
}

// ---- the panel -----------------------------------------------------------------------------

const el = (tag, attrs = {}, kids = []) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
        if (k === 'text') e.textContent = v;
        else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
        else e.setAttribute(k, v);
    }
    for (const kid of [].concat(kids)) if (kid) e.append(kid);
    return e;
};
const TINT = { in: '#2EC4B6', mic: '#7EE8DD', share: '#5C8DFF', friend: '#E84393', jam: '#8A5CF6', out: '#F2C230' };
const EQS = [['hi', 'High', -12, 12, 0, 1], ['mid', 'Mid', -12, 12, 0, 1], ['lo', 'Low', -12, 12, 0, 1]];
const DYN = [['gate', 'Gate', 0, 10, 0, 1], ['comp', 'Comp', 0, 10, 0, 1], ['pan', 'Pan', -1, 1, 0]];
const SAY = { a1: 'You hear this on A1, your speakers or headphones', a2: 'Also play this on your second output', b: 'The room hears this live' };

/**
 * h: desk, ui, project(), lockOf(track), op(op), level(trackId), inputs: [{ key, inp, pick(value) }],
 *    route(strip) -> on or off for B, toggleB(strip), askNames()
 */
export function bindDesk(h) {
    const $ = s => document.querySelector(s), { desk, ui } = h;
    const box = $('#desk'), row = $('#desk-strips'), outs = $('#desk-outs');
    let sig = '', due = 0, live = [], bars = [];

    const knob = (spec, get, put) => {
        const r = ui._knob(spec, get(), put);
        live.push(() => r._set(get()));
        return r;
    };
    const tog = (text, cls, title, get, put, off) => {
        const b = el('button', { type: 'button', class: 'dk-b ' + cls, text, title, 'aria-label': title, onclick: put });
        if (off) b.disabled = true;
        const show = () => { const on = String(!!get()); if (b.getAttribute('aria-pressed') !== on) b.setAttribute('aria-pressed', on); };
        show();
        live.push(show);
        return b;
    };
    /** A fader with its meter. lo..hi in dB, or 0..1 for a track. */
    const fader = (name, lo, hi, step, rest, get, put, level, path) => {
        const f = el('input', { type: 'range', class: 'dk-f', min: lo, max: hi, step, 'aria-label': 'Volume of ' + name, title: 'Double-click: back to normal', ...(path ? { 'data-path': path } : {}) });
        const say = el('output', { class: 'dk-v' });
        const send = ui._throttle(v => put(v));
        let hand = -1e9;
        const show = v => { const t = hi > 1 ? (v <= lo ? '−∞' : (v > 0 ? '+' : '') + (+v).toFixed(1)) : String(Math.round(v * 100)); if (say.textContent !== t) { say.textContent = t; f.setAttribute('aria-valuetext', t + (hi > 1 ? ' dB' : '')); } };
        f.value = get(); show(get());
        f.addEventListener('input', () => { hand = performance.now(); show(+f.value); send(+f.value); });
        f.addEventListener('dblclick', () => { f.value = rest; show(rest); put(rest); });
        live.push(() => { if (performance.now() - hand > 300) { f.value = get(); show(get()); } });
        const vu = el('span', { class: 'dk-vu', 'aria-hidden': 'true' }, [el('i')]);
        bars.push({ i: vu.firstChild, level, at: 0 });
        return el('div', { class: 'dk-fader' }, [f, vu, say]);
    };
    const shell = (cls, tint, name, head, knobs, fade, buttons) => el('section', { class: 'dk-s ' + cls, style: '--kc:' + tint, 'aria-label': name }, [
        el('h3', { text: name, title: name }), head, ...knobs.map(k => el('div', { class: 'dk-k' }, k)),
        el('div', { class: 'dk-low' }, [fade, el('div', { class: 'dk-bs' }, buttons)]),
    ]);

    function stripOf(s) {
        const get = k => () => s.set[k], put = k => v => desk.set(s.key, k, v), flip = k => () => desk.set(s.key, k, !s.set[k]);
        const inp = h.inputs.find(i => i.key === s.key);
        let head = el('p', { class: 'dk-sub', text: { mic: 'My voice', share: 'Shared with the screen', jam: 'All tracks, on this device', friend: s.sub || '' }[s.kind] || '' });
        if (inp) {
            head = el('select', { class: 'dk-dev', 'aria-label': 'Input for ' + s.name, onchange: () => inp.pick(head.value) });
            const fill = async () => {
                const all = await inp.inp.devices().catch(() => []), cur = inp.inp.live ? inp.inp.settings.device || '*' : '';
                head.replaceChildren(el('option', { value: '', text: 'Off' }), el('option', { value: '*', text: 'Default input' }), ...all.map((d, n) => el('option', { value: d.deviceId, text: d.label || 'Input ' + (n + 1) })));
                if (cur && ![...head.options].some(o => o.value === cur)) head.append(el('option', { value: cur, text: inp.inp.label || 'This input' }));
                head.value = cur;
            };
            fill();
            refill.push(fill);
        }
        const r = k => tog(k === 'b' ? 'B' : k.toUpperCase(), 'r-' + k, desk.can(s, k) ? SAY[k] : k === 'b' ? (s.kind === 'jam' ? 'Everyone in the room has the jam already' : 'This comes from the room') : 'You hear this from the computer itself already',
            () => (k === 'b' ? h.route(s) : s.set[k]), k === 'b' ? () => h.toggleB(s) : flip(k), !desk.can(s, k));
        return shell('k-' + s.kind, TINT[s.kind], s.name, head, [EQS.map(q => knob(q, get(q[0]), put(q[0]))), DYN.map(q => knob(q, get(q[0]), put(q[0])))],
            fader(s.name, -60, 12, 0.5, 0, get('vol'), put('vol'), () => desk.level(s.key)),
            [r('a1'), r('a2'), r('b'), tog('mono', 'word', 'Both sides together', get('mono'), flip('mono')), tog('solo', 'word solo', 'Only hear this one', get('solo'), flip('solo'), !desk.can(s, 'a1')), tog('mute', 'word mute', 'Mute ' + s.name, get('mute'), flip('mute'))]);
    }

    function trackOf(id) {
        const t = () => h.project().tracks[id], path = 'tr.' + id + '.', now = t(), l = h.lockOf(now);
        const put = (p, v) => h.op({ t: 'set', path: path + p, v });
        const k = (key, label, a, b, d) => { const r = knob([key, label, a, b, d], () => (t() ? t().mix[key] : d), v => put('mix.' + key, v)); r.dataset.path = path + 'mix.' + key; return r; };
        const b = (key, title) => { const x = tog(key, 'word ' + key, title, () => t() && t()[key], () => put(key, !t()[key])); x.dataset.path = path + key; return x; };
        const s = shell('k-track', now.color, now.name, el('p', { class: 'dk-sub', text: now.type }), [[k('pan', 'Pan', -1, 1, 0), k('delay', 'Delay', 0, 1, 0), k('verb', 'Verb', 0, 1, 0.12)]],
            fader(now.name, 0, 1, 0.01, 0.8, () => (t() ? t().mix.vol : 0), v => put('mix.vol', v), () => h.level(id), path + 'mix.vol'),
            [b('solo', 'Solo ' + now.name + ', for everyone'), b('mute', 'Mute ' + now.name + ', for everyone')]);
        if (l && !l.mine) { s.classList.add('locked'); s.inert = true; s.title = 'Locked by ' + l.name; }
        return s;
    }

    function outOf(k) {
        const o = desk.outs[k], names = { a1: 'A1 · my speakers', a2: 'A2 · second output', b: 'B · to the room' };
        const get = x => () => o[x], put = x => v => desk.setOut(k, x, v);
        let head = el('p', { class: 'dk-sub', text: 'My inputs with B on' });
        if (k !== 'b') {
            head = el('select', { class: 'dk-dev', 'aria-label': 'Device for ' + k.toUpperCase(), onchange: async () => { if (head.value === '?') await h.askNames(); else await desk.setDevice(k, head.value); fill(); } });
            const fill = async () => {
                const all = await desk.outputs(), named = all.some(d => d.label);
                const real = all.filter(d => d.deviceId && !['default', 'communications'].includes(d.deviceId));
                head.replaceChildren(...(k === 'a1' ? [el('option', { value: '', text: 'Default output' })] : [el('option', { value: 'off', text: 'Off' })]),
                    ...(named ? real.map(d => el('option', { value: d.deviceId, text: d.label })) : desk.canRoute(k) ? [el('option', { value: '?', text: 'Show my outputs…' })] : []));
                if (o.dev && ![...head.options].some(x => x.value === o.dev)) head.append(el('option', { value: o.dev, text: (o.label || 'Chosen output') + ' (not there)' }));
                head.value = o.dev;
                head.disabled = !desk.canRoute(k);
                head.title = head.disabled ? 'This browser always plays on the output of the computer' : o.label;
            };
            fill();
            refill.push(fill);
        }
        return shell('k-out', TINT.out, names[k], head, [EQS.map(q => knob(q, get(q[0]), put(q[0])))], fader(names[k], -60, 12, 0.5, 0, get('vol'), put('vol'), () => desk.level(k)),
            [tog('mono', 'word', 'Both sides together', get('mono'), () => desk.setOut(k, 'mono', !o.mono)), tog('mute', 'word mute', 'Mute ' + names[k], get('mute'), () => desk.setOut(k, 'mute', !o.mute))]);
    }

    let refill = [];
    function build() {
        const p = h.project(), at = row.scrollLeft, held = document.activeElement && box.contains(document.activeElement) ? document.activeElement.getAttribute('aria-label') : null;
        const own = document.activeElement && document.activeElement.closest('.dk-s'), whose = own && own.getAttribute('aria-label');
        live = []; bars = []; refill = [];
        const order = ['in', 'mic', 'share', 'friend', 'jam'];
        const strips = [...desk.strips.values()].filter(s => s.live).sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
        const group = (name, list) => (list.length ? el('div', { class: 'dk-g' }, [el('h2', { text: name }), el('div', { class: 'dk-row' }, list)]) : null);
        row.replaceChildren(...[
            group('My inputs', strips.filter(s => ['in', 'mic', 'share'].includes(s.kind)).map(stripOf)),
            group('Friends', strips.filter(s => s.kind === 'friend').map(stripOf)),
            group('Jam', strips.filter(s => s.kind === 'jam').map(stripOf)),
            group('Tracks, shared with everyone', p.order.map(trackOf)),
        ].filter(Boolean));
        outs.replaceChildren(group('Outputs', [outOf('a1'), outOf('a2'), outOf('b')]));
        row.scrollLeft = at;
        if (held) { const s = [...box.querySelectorAll('.dk-s')].find(x => x.getAttribute('aria-label') === whose), again = s && [...s.querySelectorAll('[aria-label]')].find(x => x.getAttribute('aria-label') === held); if (again) again.focus({ preventScroll: true }); }
    }

    const show = on => {
        box.hidden = !on;
        document.body.classList.toggle('desk-open', on);
        for (const b of document.querySelectorAll('[data-desk]')) b.setAttribute('aria-pressed', String(on));
        sig = '';
        ui.layoutEditor();
    };
    for (const b of document.querySelectorAll('[data-desk]')) b.addEventListener('click', () => { h.wake(); show(box.hidden); });
    $('#desk-close').addEventListener('click', () => show(false));
    box.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); show(false); } });
    if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) navigator.mediaDevices.addEventListener('devicechange', () => { for (const f of refill) f(); });

    let down = false;                      // no rebuilding under a finger that is on a fader
    box.addEventListener('pointerdown', () => { down = true; });
    for (const e of ['pointerup', 'pointercancel']) addEventListener(e, () => { down = false; });
    return {
        show,
        refill: () => { for (const f of refill) f(); },
        frame() {
            if (box.hidden || !desk.ctx) return;
            const t = performance.now();
            if (t > due) {
                due = t + 120;
                const p = h.project();
                const now = JSON.stringify([[...desk.strips.values()].map(s => [s.key, s.name, s.live]), p.order.map(id => { const x = p.tracks[id], l = h.lockOf(x); return [id, x.name, x.color, l && !l.mine && l.name]; })]);
                if (now !== sig && !down) { sig = now; build(); } else for (const f of live) f();
            }
            for (const b of bars) {
                const v = b.level(), db = v > 0 ? 20 * Math.log10(v) : -99;
                b.at = Math.max(clamp((db + 60) / 72, 0, 1), b.at - 0.018);
                b.i.style.transform = 'scaleY(' + (1 - b.at).toFixed(3) + ')';
            }
        },
    };
}
