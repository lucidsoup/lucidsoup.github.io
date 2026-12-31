/* SoupJam interface. Plain DOM for panels, one canvas for the note editor.

   The editor works the same with a mouse or a finger:
     drum tracks   tap a cell to toggle it, drag to paint; long-press (or shift)
                   for an accent
     synth/sampler tap an empty cell for a note and drag right to lengthen it;
                   tap a note to remove it; drag a note to move it; drag its
                   right edge to resize
   On touch screens two fingers scroll the grid, so one finger can always draw. */

import { SPECS, ROWS, DRUM_NAMES, STEPS_PER_BAR, MAX_TRACKS, MAX_FX, loopSteps, makeTrack } from './state.js?v=7';

const $ = (sel, root = document) => root.querySelector(sel);
const el = (tag, attrs = {}, kids = []) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
        if (k === 'text') e.textContent = v;
        else if (k === 'class') e.className = v;
        else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
        else e.setAttribute(k, v);
    }
    for (const kid of [].concat(kids)) if (kid) e.append(kid);
    return e;
};
const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const BLACK = new Set([1, 3, 6, 8, 10]);

function fmt(spec, v) {
    if (typeof spec[6] === 'function') return spec[6](v);
    if (Array.isArray(spec[2])) return String(v);
    if (spec[0] === 'pan') return v === 0 ? 'C' : (v < 0 ? 'L' : 'R') + Math.round(Math.abs(v) * 100);
    if (spec[5] === 1) return (spec[2] < 0 && v > 0 ? '+' : '') + v;
    if (spec[0] === 'attack' || spec[0] === 'decay' || spec[0] === 'release') return v < 1 ? Math.round(v * 1000) + 'ms' : v.toFixed(2) + 's';
    if (spec[0] === 'filter') return v < 0.47 ? 'LP' : v > 0.53 ? 'HP' : 'off';
    return Math.round(v * 100) + '';
}

/** A round dial: turn(0..1, where the coloured arc starts). It sweeps 270 degrees. */
function makeDial() {
    const NS = 'http://www.w3.org/2000/svg';
    const mk = (tag, attrs) => {
        const e = document.createElementNS(NS, tag);
        for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
        return e;
    };
    const ring = { cx: 24, cy: 24, r: 20, pathLength: 360, transform: 'rotate(135 24 24)' };
    const dial = mk('svg', { class: 'dial', viewBox: '0 0 48 48', 'aria-hidden': 'true' });
    const arc = mk('circle', { ...ring, class: 'd-arc' });
    const hand = mk('line', { class: 'd-hand', x1: 24, y1: 17, x2: 24, y2: 11 });
    dial.append(mk('circle', { ...ring, class: 'd-track', 'stroke-dasharray': '270 360' }), arc,
        mk('circle', { class: 'd-cap', cx: 24, cy: 24, r: 14.5 }), hand);
    const turn = (f, zero) => {
        f = Math.min(1, Math.max(0, f)) || 0;
        const from = Math.min(f, zero) * 270, len = Math.abs(f - zero) * 270;
        arc.setAttribute('stroke-dasharray', len.toFixed(1) + ' 360');
        arc.setAttribute('stroke-dashoffset', (-from).toFixed(1));
        hand.setAttribute('transform', 'rotate(' + (f * 270 - 135).toFixed(1) + ' 24 24)');
    };
    return { dial, turn };
}

export class UI {
    constructor(app) {
        this.app = app;
        this.sel = null;
        this.remote = new Map();     // userId -> { track, r, s, name, color }
        this.users = [];
        this.mobile = matchMedia('(max-width: 820px)');
        this.cellW = 28;
        this.cellH = 26;
        this.labelW = 64;
        this.drag = null;
        this.touches = new Map();
        this.lastPresence = 0;
        this._bindStatic();
        this._buildMaster();
        this.mobile.addEventListener('change', () => this.layoutEditor());
        window.addEventListener('resize', () => this.layoutEditor());
    }

    get p() { return this.app.project; }

    // ---- static chrome ---------------------------------------------------------

    _bindStatic() {
        const a = this.app;
        $('#play').addEventListener('click', () => a.togglePlay());
        $('#bpm').addEventListener('change', e => a.op({ t: 'set', path: 'bpm', v: +e.target.value }));
        $('#bpm-dn').addEventListener('click', () => a.op({ t: 'set', path: 'bpm', v: this.p.bpm - 1 }));
        $('#bpm-up').addEventListener('click', () => a.op({ t: 'set', path: 'bpm', v: this.p.bpm + 1 }));
        $('#swing').addEventListener('input', this._throttle(e => a.op({ t: 'set', path: 'swing', v: +e.target.value })));
        $('#bars').addEventListener('change', e => a.op({ t: 'set', path: 'bars', v: +e.target.value }));
        $('#share').addEventListener('click', () => a.share());
        for (const type of ['drum', 'synth', 'sampler', 'plugin']) {
            const b = $('#add-' + type);
            if (!b) continue;
            b.addEventListener('click', () => {
                if (type === 'plugin' && !a.plugins) return this.getHelper();
                if (this.p.order.length >= MAX_TRACKS) return this.toast('Track limit reached (' + MAX_TRACKS + ')');
                const names = { drum: 'Drums', synth: 'Synth', sampler: 'Sampler', plugin: 'Plug-in' };
                const t = makeTrack(type, names[type] + ' ' + (this.p.order.length + 1), null, this.p.order.length);
                a.op({ t: 'add', track: t });
                this.select(t.id);
                if (type === 'plugin') this.pickPlugin(t.id, 'inst');
            });
        }
        $('#add-stems').addEventListener('click', () => a.openStems());
        $('#add-midi').addEventListener('click', () => a.pickDevice());
        for (const b of document.querySelectorAll('#tabs button')) {
            b.addEventListener('click', () => this.showPane(b.dataset.pane));
        }
        $('#chat-form').addEventListener('submit', e => {
            e.preventDefault();
            const inp = $('#chat-in');
            if (inp.value.trim()) a.chat(inp.value);
            inp.value = '';
        });
        $('#export').addEventListener('click', () => a.exportWav());
        $('#save').addEventListener('click', () => a.saveFile());
        $('#load').addEventListener('change', e => { if (e.target.files[0]) a.loadFile(e.target.files[0]); e.target.value = ''; });

        const wrap = $('#grid-wrap'), cv = $('#grid');
        cv.addEventListener('pointerdown', e => this._down(e));
        cv.addEventListener('pointermove', e => this._move(e));
        cv.addEventListener('pointerup', e => this._up(e));
        cv.addEventListener('pointercancel', e => this._up(e, true));
        cv.addEventListener('pointerleave', () => this._presence(null));
        cv.addEventListener('contextmenu', e => e.preventDefault());
        wrap.addEventListener('scroll', () => this.draw());
    }

    showPane(name) {
        document.body.dataset.pane = name;
        for (const b of document.querySelectorAll('#tabs button')) b.setAttribute('aria-pressed', String(b.dataset.pane === name));
        if (name === 'edit') this.layoutEditor();
    }

    _throttle(fn, ms = 45) {
        let last = 0, timer = null, lastArgs;
        return (...args) => {
            lastArgs = args;
            const now = performance.now();
            if (now - last >= ms) { last = now; fn(...args); return; }
            clearTimeout(timer);
            timer = setTimeout(() => { last = performance.now(); fn(...lastArgs); }, ms - (now - last));
        };
    }

    /** One setting: a rotary knob, or a menu when the spec lists choices.
        The knob is drawn over a real range input, which keeps the value, the
        steps, the keyboard and screen readers working; the dial only turns it. */
    _knob(spec, value, onChange) {
        const [key, label] = spec;
        const menu = Array.isArray(spec[2]);
        const row = el('label', { class: 'knob' + (menu ? ' pick' : '') });
        const name = el('span', { class: 'k-name', text: label });
        row.dataset.key = key;
        if (menu) {
            const sel = el('select', { 'aria-label': label });
            for (const c of spec[2]) sel.append(el('option', { value: c, text: c }));
            sel.value = value;
            sel.addEventListener('change', () => onChange(sel.value));
            row.append(name, sel);
            row._set = v => { if (document.activeElement !== sel) sel.value = v; };
            return row;
        }
        const lo = spec[2], hi = spec[3];
        const step = spec[5] || (hi - lo) / 200;
        const input = el('input', { type: 'range', min: lo, max: hi, step, value, 'aria-label': label });
        const out = el('output', { class: 'k-val' });
        const { dial, turn } = makeDial();
        const zero = key === 'filter' ? 0.5 : lo < 0 && hi > 0 ? -lo / (hi - lo) : 0;  // two-way knobs fill from the middle
        const show = v => {
            out.textContent = fmt(spec, v);
            input.setAttribute('aria-valuetext', out.textContent);
            turn((v - lo) / (hi - lo), zero);
        };
        const send = this._throttle(v => onChange(v));
        let drag = null, touched = -1e9, tap = -1e9;
        const put = v => {
            const was = input.value;
            input.value = v;                       // the input rounds it to a step
            if (input.value === was) return;
            touched = performance.now();
            show(+input.value);
            send(+input.value);
        };
        const reset = () => put(spec[4]);
        input.addEventListener('input', () => { touched = performance.now(); show(+input.value); send(+input.value); });
        dial.addEventListener('pointerdown', e => {
            if (e.button || drag) return;
            e.preventDefault();
            input.focus({ preventScroll: true });
            if (performance.now() - tap < 350) { tap = -1e9; reset(); return; }
            dial.setPointerCapture(e.pointerId);
            drag = { id: e.pointerId, x: e.clientX, y: e.clientY, v: +input.value, moved: 0 };
            row.classList.add('turning');
        });
        dial.addEventListener('pointermove', e => {
            if (!drag || e.pointerId !== drag.id) return;
            const d = (drag.y - e.clientY) + (e.clientX - drag.x);  // up or right turns it up
            drag.x = e.clientX; drag.y = e.clientY;
            drag.moved += Math.abs(d);
            if (drag.moved < 3) return;                             // a tap is not a turn
            drag.v = Math.min(hi, Math.max(lo, drag.v + d * (hi - lo) / (e.shiftKey ? 1200 : 170)));
            put(drag.v);
        });
        const drop = e => {
            if (!drag || e.pointerId !== drag.id) return;
            tap = drag.moved < 3 ? performance.now() : -1e9;
            drag = null;
            row.classList.remove('turning');
        };
        dial.addEventListener('pointerup', drop);
        dial.addEventListener('pointercancel', drop);
        dial.addEventListener('lostpointercapture', drop);
        // Only the knob you picked up turns with the wheel, so scrolling past is safe.
        dial.addEventListener('wheel', e => {
            if (document.activeElement !== input || !e.deltaY) return;
            e.preventDefault();
            put(+input.value - Math.sign(e.deltaY) * (spec[5] || (hi - lo) / (e.shiftKey ? 200 : 50)));
        }, { passive: false });
        dial.addEventListener('click', e => e.preventDefault());
        row.append(name, input, dial, out);
        row._set = v => {
            if (drag || performance.now() - touched < 300) return;  // don't fight the hand on it
            input.value = v;
            show(v);
        };
        show(+value);
        return row;
    }

    _buildMaster() {
        const box = $('#master');
        box.textContent = '';
        this.masterRows = {};
        for (const s of SPECS.master) {
            const r = this._knob(s, this.p.master[s[0]], v => this.app.op({ t: 'set', path: 'master.' + s[0], v }));
            r.dataset.path = 'master.' + s[0];
            this.masterRows[s[0]] = r;
            box.append(r);
        }
    }

    // ---- full refresh & incremental updates ---------------------------------------

    full() {
        if (!this.sel || !this.p.tracks[this.sel]) this.sel = this.p.order[0] || null;
        this._buildMaster();
        this.renderTracks();
        this.renderInspector();
        this.renderTransport();
        this.layoutEditor();
    }

    changed(op) {
        if (op.t === 'set') {
            const parts = op.path.split('.');
            if (parts[0] === 'master') { const r = this.masterRows[parts[1]]; if (r) r._set(op.v); return; }
            if (parts[0] !== 'tr') { this.renderTransport(); if (op.path === 'bars') this.layoutEditor(); return; }
            if (parts.length === 4) {
                if (parts[1] === this.sel && this.inspectorRows) { const r = this.inspectorRows[parts[2] + '.' + parts[3]]; if (r) r._set(op.v); }
                if (parts[3] === 'grid' && parts[1] === this.sel) { this.renderInspector(); this.draw(); }
                if (parts[2] === 'mix' && parts[3] === 'vol') this.renderTracks();
                return;
            }
            if (parts[2] === 'row') {
                if (parts[1] !== this.sel) return;
                const r = this.inspectorRows[parts.slice(2).join('.')], chip = document.querySelectorAll('#inspector .drum-chip')[parts[3]];
                if (r) r._set(op.v);
                if (parts[4] === 'mute' && chip) {
                    chip.classList.toggle('muted', op.v);
                    const b = chip.querySelector('.tog');
                    b.classList.toggle('on', op.v);
                    b.setAttribute('aria-pressed', String(op.v));
                    this.draw();
                }
                return;
            }
            this.renderTracks();
            if (parts[1] === this.sel) this.renderInspector();
            return;
        }
        if (op.t === 'track') { this.full(); return; }
        if (op.t === 'lock') { this.renderTracks(); if (op.id === this.sel) this.renderInspector(); return; }
        if (op.t === 'note' || op.t === 'clear') { if (op.id === this.sel) this.draw(); return; }
        if (op.t === 'add' || op.t === 'del' || op.t === 'move') {
            if (!this.p.tracks[this.sel]) this.sel = this.p.order[0] || null;
            this.renderTracks();
            this.renderInspector();
            this.layoutEditor();
            return;
        }
        if (op.t === 'sample' && op.id === this.sel) this.renderInspector();
        if (op.t === 'pv' && op.id === this.sel && this.inspectorRows) { const r = this.inspectorRows['pv.' + op.slot + '.' + op.k]; if (r) r._set(op.v); return; }
        if (op.t === 'plug' && op.id === this.sel) this.renderInspector();
        if ((op.t === 'loop' || op.t === 'by') && op.id === this.sel) { if (this.p.tracks[op.id] && this.p.tracks[op.id].type === 'midi') this.renderInspector(); else this.refreshPlugNotes(); }
    }

    renderTransport() {
        const bpm = $('#bpm');
        if (document.activeElement !== bpm) bpm.value = this.p.bpm;
        const sw = $('#swing');
        if (document.activeElement !== sw) sw.value = this.p.swing;
        $('#bars').value = String(this.p.bars);
    }

    setPlaying(on) {
        const b = $('#play');
        b.textContent = on ? '■ Stop' : '▶ Play';
        b.setAttribute('aria-pressed', String(on));
    }

    renderTracks() {
        // Someone typing a new name keeps their text box; the list catches up after.
        if (this.renaming) { this.tracksDirty = true; return; }
        const list = $('#track-list');
        list.textContent = '';
        for (const id of this.p.order) {
            const t = this.p.tracks[id];
            const here = [...this.remote.values()].filter(u => u.track === id);
            const li = el('li', { class: 'track' + (id === this.sel ? ' sel' : ''), style: '--tc:' + t.color });
            const pick = el('button', { class: 'tname', 'aria-label': 'Edit ' + t.name, title: 'Double-click to rename', onclick: () => { this.select(id); if (this.mobile.matches) this.showPane('edit'); }, ondblclick: e => { e.preventDefault(); this.renameInline(li, id); } }, [
                el('span', { class: 'swatch' }),
                el('span', { class: 'tn', text: t.name }),
                el('span', { class: 'tt', text: t.type }),
            ]);
            const dots = el('span', { class: 'who' });
            for (const u of here) dots.append(el('span', { class: 'dot', style: 'background:' + u.color, title: u.name }));
            const m = el('button', { class: 'tog' + (t.mute ? ' on' : ''), text: 'M', 'data-path': 'tr.' + id + '.mute', 'aria-label': 'Mute ' + t.name, 'aria-pressed': String(t.mute), onclick: () => this.app.op({ t: 'set', path: 'tr.' + id + '.mute', v: !t.mute }) });
            const s = el('button', { class: 'tog solo' + (t.solo ? ' on' : ''), text: 'S', 'data-path': 'tr.' + id + '.solo', 'aria-label': 'Solo ' + t.name, 'aria-pressed': String(t.solo), onclick: () => this.app.op({ t: 'set', path: 'tr.' + id + '.solo', v: !t.solo }) });
            const vol = el('input', { type: 'range', min: 0, max: 1, step: 0.01, value: t.mix.vol, class: 'tvol', 'data-path': 'tr.' + id + '.mix.vol', 'aria-label': t.name + ' volume' });
            vol.addEventListener('input', this._throttle(() => this.app.op({ t: 'set', path: 'tr.' + id + '.mix.vol', v: +vol.value })));
            const meter = el('span', { class: 'meter' }, [el('i')]);
            meter.dataset.track = id;
            const l = this.app.lockOf(t);
            if (l && !l.mine) m.disabled = s.disabled = vol.disabled = true;
            if (this.app.inRoom()) dots.append(this._lockButton(t, l));
            li.append(pick, dots, m, s, vol, meter);
            list.append(li);
        }
        const full = this.p.order.length >= MAX_TRACKS;
        for (const type of ['drum', 'synth', 'sampler', 'plugin', 'midi']) { const b = $('#add-' + type); if (b) b.disabled = full; }
        const addPlug = $('#add-plugin');
        if (addPlug) addPlug.hidden = false;
    }

    /** Open lock: anyone may change the track. Closed: only the one who locked it. */
    _lockButton(t, l) {
        const say = !l ? 'Lock ' + t.name + ' so only you can change it' : l.mine ? 'Unlock ' + t.name : t.name + ' is locked by ' + l.name;
        return el('button', { class: 'lock' + (l ? ' on' : '') + (l && l.mine ? ' mine' : ''), type: 'button', text: l ? '🔒' : '🔓', title: say, 'aria-label': say, onclick: () => { if (!l || l.canUnlock) this.app.lock(t.id, !l); else this.app.canEdit(t.id); } });
    }

    /** Swaps the track's name in the list for a text box. Enter keeps it, Esc puts it back. */
    renameInline(li, id) {
        const t = this.p.tracks[id];
        const tn = li.querySelector('.tn');
        if (!t || !tn || !this.app.canEdit(id)) return;
        const box = el('input', { class: 'tn-edit', value: t.name, maxlength: 20, 'aria-label': 'New name for ' + t.name });
        let done = false;
        this.renaming = id;
        const finish = keep => {
            if (done) return;
            done = true;
            this.renaming = null;
            this.tracksDirty = false;
            const v = box.value.trim();
            if (keep && v && v !== t.name) this.app.op({ t: 'set', path: 'tr.' + id + '.name', v });
            this.renderTracks();
        };
        box.addEventListener('keydown', e => {
            if (e.key === 'Enter') { e.preventDefault(); finish(true); }
            else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
            e.stopPropagation();
        });
        box.addEventListener('blur', () => finish(true));
        box.addEventListener('click', e => e.stopPropagation());
        tn.replaceWith(box);
        box.focus();
        box.select();
    }

    select(id) {
        this.sel = id;
        this.renderTracks();
        this.renderInspector();
        this.layoutEditor();
        this._presence(null, true);
    }

    renderInspector() {
        const box = $('#inspector');
        box.textContent = '';
        this.inspectorRows = {};
        const t = this.p.tracks[this.sel];
        if (!t) { box.append(el('p', { class: 'hint', text: 'Add a track to start.' })); return; }
        const head = el('div', { class: 'insp-head', style: '--tc:' + t.color });
        const name = el('input', { class: 'insp-name', value: t.name, maxlength: 20, 'aria-label': 'Track name', title: 'Type to rename this track for everyone' });
        name.addEventListener('change', () => this.app.op({ t: 'set', path: 'tr.' + t.id + '.name', v: name.value }));
        name.addEventListener('keydown', e => { if (e.key === 'Enter') name.blur(); });
        const l = this.app.lockOf(t);
        head.append(name,
            this.app.inRoom() && !l ? el('button', { class: 'small', type: 'button', text: 'Lock', title: 'Only you can change this track until you unlock it', onclick: () => this.app.lock(t.id, true) }) : '',
            el('button', { class: 'small', text: 'Clear', onclick: () => { if (confirm('Clear every note on ' + t.name + ' for everyone?')) this.app.op({ t: 'clear', id: t.id }); } }),
            el('button', { class: 'small danger', text: 'Delete', onclick: () => { if (confirm('Delete ' + t.name + ' for everyone?')) this.app.op({ t: 'del', id: t.id }); } }));
        box.append(head);
        if (t.type === 'sampler') {
            const rs = this.app.recState;
            const len = el('select', { class: 'rec-len', 'aria-label': 'Recording length', title: 'Bar lengths start on the next bar while the music plays' });
            for (const [v, txt] of [['free', 'Free'], ['1', '1 bar'], ['2', '2 bars'], ['4', '4 bars'], ['loop', 'Loop']]) len.append(el('option', { value: v, text: txt }));
            len.value = this.app.recLength;
            len.disabled = rs !== 'idle';
            len.addEventListener('change', () => this.app.setRecLength(len.value));
            const inMeter = el('span', { class: 'meter in-meter', title: this.app.inputLive ? 'Input level' : 'Input is off — it opens when you record, or pick one under Mix › Audio in' }, [el('i')]);
            inMeter.dataset.track = 'input';
            const sm = el('div', { class: 'sample-row' }, [
                el('span', { class: 'sname', text: t.sample ? '♪ ' + t.sample.name + (this.app.hasSample(t.sample.sid) ? '' : ' (loading…)') : 'No sample yet' }),
                len,
                el('button', {
                    class: 'small rec' + (rs !== 'idle' ? ' ' + rs : ''), id: 'rec-btn',
                    text: rs === 'armed' ? '◌ Armed · cancel' : rs === 'rec' ? '■ Stop' : '● Rec',
                    'aria-label': rs === 'armed' ? 'Cancel armed recording' : rs === 'rec' ? 'Stop recording' : 'Record from audio input',
                    onclick: () => this.app.toggleRecord(t.id),
                }),
                inMeter,
                el('label', { class: 'small filebtn' }, [document.createTextNode('Load…'), el('input', { type: 'file', accept: 'audio/*', onchange: e => { if (e.target.files[0]) this.app.loadSample(t.id, e.target.files[0]); e.target.value = ''; } })]),
            ]);
            box.append(sm);
            if (+t.p.chop) box.append(el('div', { class: 'sample-row' }, [
                el('span', { class: 'hint', text: 'Each row plays one slice.' }),
                el('button', { class: 'small', type: 'button', text: 'Lay out the slices', title: 'Replaces the notes: every slice in its own place, so it sounds like before. Then move them.', onclick: () => this.app.layOutSlices(t.id) }),
            ]));
        }
        if (t.type === 'plugin') box.append(this._plugRow(t, 'inst', t.pl));
        if (t.type === 'midi') box.append(this._device(t));
        const grid = el('div', { class: 'knobs', style: '--kc:' + t.color });
        for (const s of SPECS[t.type]) {
            const r = this._knob(s, t.p[s[0]], v => this.app.op({ t: 'set', path: 'tr.' + t.id + '.p.' + s[0], v }));
            r.dataset.path = 'tr.' + t.id + '.p.' + s[0];
            this.inspectorRows['p.' + s[0]] = r;
            grid.append(r);
        }
        for (const s of SPECS.mix) {
            const r = this._knob(s, t.mix[s[0]], v => this.app.op({ t: 'set', path: 'tr.' + t.id + '.mix.' + s[0], v }));
            r.dataset.path = 'tr.' + t.id + '.mix.' + s[0];
            this.inspectorRows['mix.' + s[0]] = r;
            grid.append(r);
        }
        // On phones the knobs fold away so the note grid gets the screen.
        const fold = el('details', { class: 'knob-box' });
        if (!this.mobile.matches) fold.open = true;
        fold.append(el('summary', { text: 'Sound & mix' }), grid);
        box.append(fold);
        if (t.rows) box.append(this._drumMix(t));
        if (t.type !== 'midi') box.append(this._fxBox(t));
        if (l && !l.mine) for (const x of box.children) x.inert = true;
        if (l) box.prepend(el('div', { class: 'lock-note' }, [
            el('span', { text: '🔒 ' + (l.mine ? 'Only you can change this track.' : 'Locked by ' + l.name + (l.here ? '.' : ', who left.') + (l.canUnlock ? '' : l.here ? ' Ask them to unlock it.' : ' The host can unlock it.')) }),
            ...(l.canUnlock ? [el('button', { class: 'small', type: 'button', text: 'Unlock', onclick: () => this.app.lock(t.id, false) })] : []),
        ]));
    }

    /** A track played by gear on somebody's desk: which one here, and its sound for everyone. */
    _device(t) {
        const d = this.app.device(t), rs = this.app.recState, box = el('div', { class: 'device' });
        const pick = (label, options, value, onchange) => {
            const s = el('select', { 'aria-label': label });
            for (const [v, text] of options) s.append(el('option', { value: v, text }));
            s.value = value;
            s.addEventListener('change', () => onchange(s.value));
            return el('label', { class: 'dev-row' }, [el('span', { text: label }), s]);
        };
        if (!d.on) box.append(el('button', { class: 'small', type: 'button', text: 'Connect MIDI', onclick: () => this.app.connectMidi() }));
        else {
            box.append(pick('Plays on', [['', 'No device here'], ...d.ports.map(n => [n, n])], d.port, v => this.app.setDevice(t.id, v)));
            if (d.port && t.p.grid !== 'tracks') box.append(pick('Channel', Array.from({ length: 16 }, (_, i) => [String(i + 1), String(i + 1)]), d.ch, v => this.app.setDevice(t.id, d.port, v)));
        }
        if (d.port) {
            const ins = pick('Its sound comes in on', [['?', 'Choose…'], ['', 'Default input']], '?', v => { if (v !== '?') this.app.setDeviceInput(t.id, v); });
            const s = ins.querySelector('select');
            Promise.all([this.app.inputs(), this.app.deviceInput(t.id)]).then(([list, now]) => { for (const [v, text] of list) s.append(el('option', { value: v, text })); s.value = now === null ? '?' : now; if (s.selectedIndex < 0) s.value = '?'; });
            box.append(ins, el('div', { class: 'dev-row' }, [
                el('button', { class: 'small send-btn' + (d.live ? ' live' : ''), id: 'dev-live', type: 'button', 'aria-pressed': String(d.live),
                    text: d.live ? '■ Stop live' + (d.hearing ? ' (' + d.hearing + ' hearing)' : '') : 'Send live to everyone',
                    title: 'Everyone in the room hears this device as it plays', onclick: () => this.app.sendDevice(t.id, !d.live) }),
                (() => { const m = el('span', { class: 'meter in-meter' }, [el('i')]); m.dataset.track = 'gear:' + t.id; return m; })(),
            ]), el('div', { class: 'dev-row' }, [
                el('button', { class: 'small rec' + (rs !== 'idle' ? ' ' + rs : ''), id: 'dev-rec', type: 'button',
                    text: rs === 'armed' ? '◌ Waiting for the loop · cancel' : rs === 'rec' ? '● Recording the loop · cancel' : t.loop ? '● Record it again' : '● Record it in time',
                    title: 'Records one round of the loop from the device: everyone then hears that, exactly in time', onclick: () => this.app.recordDevice(t.id) }),
                t.loop && rs === 'idle' ? el('button', { class: 'small', type: 'button', text: 'Play the device again', title: 'Drops the recording: the notes go to the device again', onclick: () => this.app.op({ t: 'loop', id: t.id, loop: null }) }) : '',
            ]));
        }
        box.append(el('p', { class: 'hint', text: t.loop ? 'Everyone hears the recorded sound, and the knobs below work on it.' + (d.port ? ' Change a note and the device plays again.' : '')
            : d.live ? 'Everyone hears it live, a moment late. Record it to have it exactly in time.'
                : d.port ? 'You hear the device itself. Send it live, or record it, and the others hear it too.' : 'This track plays on somebody\u2019s own device. You hear it when they send it live or record its sound.' }));
        return box;
    }

    /** One small mixer per drum: a mute for each, and the knobs of the one that is picked. */
    _drumMix(t) {
        const at = this.drumRow = this.drumRow || 0, rowPath = (i, k) => 'tr.' + t.id + '.row.' + i + '.' + k;
        const chips = el('div', { class: 'drum-chips', role: 'group', 'aria-label': 'Drums' }, DRUM_NAMES.map((name, i) => {
            const r = t.rows[i], own = SPECS.row.some(s => r[s[0]] !== s[4]);
            return el('div', { class: 'drum-chip' + (i === at ? ' on' : '') + (r.mute ? ' muted' : '') }, [
                el('button', { type: 'button', class: 'dc-name', text: name + (own ? ' •' : ''), title: own ? 'Its knobs were turned' : 'Show its knobs', 'aria-pressed': String(i === at), onclick: () => { this.drumRow = i; this.renderInspector(); this.app.audio(); this.app.audition(t, i, 1); } }),
                el('button', { type: 'button', class: 'tog' + (r.mute ? ' on' : ''), text: 'M', 'data-path': rowPath(i, 'mute'), 'aria-label': 'Mute ' + name, 'aria-pressed': String(r.mute), onclick: () => this.app.op({ t: 'set', path: rowPath(i, 'mute'), v: !t.rows[i].mute }) }),
            ]);
        }));
        const knobs = el('div', { class: 'knobs drum-knobs', style: '--kc:' + t.color });
        for (const s of SPECS.row) {
            const r = this._knob(s, t.rows[at][s[0]], v => this.app.op({ t: 'set', path: rowPath(at, s[0]), v }));
            r.querySelector('input').setAttribute('aria-label', DRUM_NAMES[at] + ' ' + s[1]);
            r.dataset.path = rowPath(at, s[0]);
            this.inspectorRows['row.' + at + '.' + s[0]] = r;
            knobs.append(r);
        }
        const fold = el('details', { class: 'knob-box' });
        fold.open = this.drumMixOpen ?? !this.mobile.matches;
        fold.addEventListener('toggle', () => { this.drumMixOpen = fold.open; });
        fold.append(el('summary', { text: 'Drum mixer' }), chips, knobs);
        return fold;
    }

    // ---- VST3 plug-ins -------------------------------------------------------------

    /** Updates the "rendered on…" lines in place, so a knob in someone's hand stays put. */
    refreshPlugNotes() {
        const t = this.p.tracks[this.sel];
        if (!t) return;
        for (const old of document.querySelectorAll('#inspector .plug-note')) {
            const n = this._renderNote(t);
            if (n) old.replaceWith(n); else old.remove();
        }
    }

    /** Who renders this track, and a button to take over when you can. */
    _renderNote(t) {
        const P = this.app.plugins;
        if (!(t.pl || t.fx.length)) return null;
        const me = this.app.roomId ? this.app.roomId() : null;
        const u = this.users.find(x => x.id === t.by);
        const who = t.by && (t.by === me || (!me && t.by === 'solo')) ? { me: true } : u ? { me: false, name: u.name } : null;
        const can = P && P.canRender(t);
        const err = P && P.errors.get(t.id);
        const busy = P && P.busy.has(t.id);
        let text;
        if (who && who.me) text = busy ? 'Rendering on your computer…' : err ? 'Render failed: ' + err : 'Rendered on your computer';
        else if (who) text = 'Rendered on ' + who.name + "'s computer";
        else text = 'Nobody here renders it. The last render keeps playing.';
        const row = el('div', { class: 'plug-note' }, [el('span', { class: 'hint', text })]);
        if (can && !(who && who.me)) row.append(el('button', { class: 'small', type: 'button', text: 'Render here', title: 'Your helper has these plug-ins. Render this track on your computer.', onclick: () => P.takeOver(t.id) }));
        return row;
    }

    _plugRow(t, slot, pl) {
        const P = this.app.plugins;
        const head = el('div', { class: 'plug-row' }, [
            el('span', { class: 'plug-kind', text: slot === 'inst' ? 'VST3 instrument' : 'Effect ' + (slot + 1) }),
            el('b', { class: 'plug-name', text: pl ? pl.name : 'None yet' }),
            pl && pl.vendor ? el('span', { class: 'hint', text: pl.vendor }) : null,
        ]);
        if (P) head.append(el('button', { class: 'small', type: 'button', text: pl ? 'Change…' : 'Choose…', onclick: () => this.pickPlugin(t.id, slot) }));
        if (pl && slot !== 'inst') head.append(el('button', { class: 'small danger', type: 'button', text: 'Remove', 'aria-label': 'Remove ' + pl.name, onclick: () => P ? P.remove(t.id, slot) : this.app.op({ t: 'plug', id: t.id, slot, pl: null }) }));
        const wrap = el('div', { class: 'plug' }, [head]);
        if (slot === 'inst') { const n = this._renderNote(t); if (n) wrap.append(n); }
        if (!P && slot === 'inst' && !pl) wrap.append(el('p', { class: 'hint', text: 'Plug-ins need the SoupJam helper on the computer that plays them. Someone who has it can choose one.' }));
        if (pl && pl.params.length) {
            const grid = el('div', { class: 'knobs', style: '--kc:' + t.color });
            for (const q of pl.params) {
                // VST3 values are 0..1; CLAP values are the plug-in's own units.
                const show = x => (q.lo === 0 && q.hi === 1 && !q.st ? Math.round(x * 100) + '' : Math.abs(x) >= 100 ? Math.round(x) + '' : (+x.toFixed(2)) + '');
                const spec = [String(q.i), q.n, q.lo, q.hi, q.d, q.st ? 1 : undefined, show];
                const v = Number.isFinite(pl.pv[q.i]) ? pl.pv[q.i] : q.d;
                const r = this._knob(spec, v, val => this.app.op({ t: 'pv', id: t.id, slot, k: q.i, v: val }));
                r.title = q.n;
                r.dataset.path = 'pv.' + t.id + '.' + slot + '.' + q.i;
                this.inspectorRows['pv.' + slot + '.' + q.i] = r;
                grid.append(r);
            }
            const fold = el('details', { class: 'knob-box' });
            fold.append(el('summary', { text: pl.name + ' knobs' }), grid);
            wrap.append(fold);
        }
        return wrap;
    }

    _fxBox(t) {
        const P = this.app.plugins;
        const box = el('div', { class: 'fx-box' }, [el('h3', { text: 'VST3 effects' })]);
        t.fx.forEach((f, i) => box.append(this._plugRow(t, i, f)));
        if (t.type !== 'plugin' && t.fx.length) { const n = this._renderNote(t); if (n) box.append(n); }
        if (P && t.fx.length < MAX_FX) box.append(el('button', { class: 'small', type: 'button', text: '+ Add an effect…', onclick: () => this.pickPlugin(t.id, t.fx.length) }));
        if (!P && t.fx.length < MAX_FX) box.append(el('button', { class: 'small', type: 'button', text: '+ Add an effect…', onclick: () => this.getHelper() }));
        return box;
    }

    /** Where to get the helper, and to connect it. */
    getHelper() {
        const ua = navigator.userAgent, os = /Windows/.test(ua) ? 'windows' : /Macintosh/.test(ua) ? 'mac' : /Linux|X11/.test(ua) && !/Android/.test(ua) ? 'linux' : '';
        for (const l of document.querySelectorAll('#get-helper [data-os]')) l.classList.toggle('mine', l.dataset.os === os);
        if (this.app.toHelper) this.app.toHelper();
        $('#get-helper').hidden = false;
        $('#gh-close').focus();
    }

    /** The plug-in picker: instruments for 'inst', effects for a slot number. */
    async pickPlugin(trackId, slot) {
        const P = this.app.plugins;
        if (!P) return this.toast('Plug-ins need the SoupJam helper on this computer');
        const dlg = $('#plug-picker'), list = $('#plug-list'), find = $('#plug-find');
        $('#plug-title').textContent = slot === 'inst' ? 'Choose an instrument' : 'Choose an effect';
        list.textContent = '';
        list.append(el('p', { class: 'hint', text: 'Looking at your plug-ins…' }));
        dlg.hidden = false;
        const all = await P.choices(slot === 'inst' ? 'inst' : 'fx');
        const draw = () => {
            const q = find.value.trim().toLowerCase();
            list.textContent = '';
            const shown = all.filter(x => !q || (x.name + ' ' + x.vendor).toLowerCase().includes(q));
            if (!shown.length) list.append(el('p', { class: 'hint', text: all.length ? 'Nothing matches.' : 'No ' + (slot === 'inst' ? 'instruments' : 'effects') + ' found on this computer.' }));
            for (const x of shown) {
                list.append(el('button', { class: 'plug-choice', type: 'button', onclick: () => { dlg.hidden = true; P.choose(trackId, slot, x); } }, [
                    el('b', { text: x.name }), el('span', { class: 'hint', text: [x.vendor, x.format.toUpperCase()].filter(Boolean).join(' · ') }),
                ]));
            }
        };
        this._plugReport(P);
        find.value = '';
        find.oninput = draw;
        draw();
        find.focus();
    }

    /** Under the list: what was not found, why, and what to do about it. */
    _plugReport(P) {
        const box = $('#plug-report'), r = P.helper.report, app = /SoupJamApp/.test(navigator.userAgent) && P.helper.own;
        box.textContent = '';
        const add = (title, ...kids) => box.append(el('details', { class: 'howto' }, [el('summary', { text: title }), ...kids]));
        const base = p => String(p).split(/[\\/]/).pop();
        if (r.failed.length) add(r.failed.length + (r.failed.length === 1 ? ' plug-in' : ' plug-ins') + ' could not be opened',
            el('ul', {}, r.failed.slice(0, 100).map(f => el('li', { title: f.path }, [el('b', { text: base(f.path) }), document.createTextNode(': ' + f.why)]))));
        add('A plug-in is missing?', el('ul', {}, [
            el('li', { text: 'SoupJam plays VST3 and CLAP plug-ins, 64-bit. ' + (r.vst2 ? 'There are also older .dll files here (VST2), which it cannot open. Install the VST3 version of those.' : 'Older VST2 plug-ins do not work. Install the VST3 version.') }),
            ...(r.folders.length ? [el('li', { text: 'It looked in: ' + r.folders.join(', ') })] : []),
            el('li', { text: app ? 'In another folder: push Add a folder. Just installed: push Look again.' : 'In another folder: drag that folder onto Start SoupJam one time (Windows), or see START-HERE.txt. Just installed: start the helper again.' }),
        ]));
        if (app) for (const [text, what] of [['Look again', 'rescan'], ['Add a folder…', 'add-folder']]) box.append(el('button', { class: 'small', type: 'button', text, onclick: () => { $('#plug-picker').hidden = true; window.open('/soupjam-app/' + what); } }));
    }

    renderUsers(users) {
        this.users = users;
        const box = $('#users');
        box.textContent = '';
        users.forEach((u, i) => {
            box.append(el('span', { class: 'user', 'data-user': u.id, title: i === 0 ? u.name + ' (host)' : u.name }, [
                el('span', { class: 'dot', style: 'background:' + u.color }),
                document.createTextNode((i === 0 ? '★ ' : '') + u.name),
                i && this.app.canRemove() ? el('button', { type: 'button', class: 'link user-out', text: '✕', title: 'Remove ' + u.name + ' from the jam', 'aria-label': 'Remove ' + u.name + ' from the jam', onclick: () => this.app.removePerson(u) }) : null,
            ]));
        });
        for (const id of [...this.remote.keys()]) if (!users.some(u => u.id === id)) this.remote.delete(id);
        this.renderTracks();
    }

    /** Lights up the name of whoever speaks. level(id) is 0..1. */
    talking(level) {
        const now = performance.now();
        for (const u of document.querySelectorAll('#users .user')) {
            if (level(u.dataset.user) > 0.03) u._spoke = now;
            u.classList.toggle('talking', now - (u._spoke || -1e9) < 350);    // no flicker between words
        }
    }

    setRemote(id, data) {
        if (!data) { this.remote.delete(id); this.renderTracks(); this.draw(); return; }
        const u = this.users.find(x => x.id === id);
        if (!u) return;
        const prev = this.remote.get(id);
        const cur = { track: typeof data.track === 'string' ? data.track : null, r: data.r | 0, s: data.s | 0, on: data.on === true, name: u.name, color: u.color };
        this.remote.set(id, cur);
        if (!prev || prev.track !== cur.track) this.renderTracks();
        if (cur.track === this.sel || (prev && prev.track === this.sel)) this.draw();
    }

    chatLine(user, text, system) {
        const log = $('#chat-log');
        const line = el('p', { class: system ? 'sys' : '' });
        if (!system) line.append(el('b', { style: 'color:' + user.color, text: user.name + ' ' }));
        line.append(document.createTextNode(text));
        log.append(line);
        while (log.children.length > 200) log.firstChild.remove();
        log.scrollTop = log.scrollHeight;
        if (!system && this.mobile.matches && document.body.dataset.pane !== 'chat') $('#tab-chat').classList.add('ping');
    }

    /** People at the door (host only): one card each, with Let in and No. */
    renderKnocks(list, decide) {
        const box = $('#knocks');
        if (!box) return;
        box.textContent = '';
        for (const k of list) {
            box.append(el('div', { class: 'knock', role: 'alertdialog', 'aria-label': k.name + ' wants to join' }, [
                el('p', {}, [el('b', { text: k.name }), document.createTextNode((k.via === 'list' ? ' found your jam in the active rooms and wants to join.' : ' wants to join with your invite link.'))]),
                el('div', { class: 'knock-btns' }, [
                    el('button', { class: 'small go', type: 'button', text: 'Let in', onclick: () => decide(k.id, true) }),
                    k.keeps ? el('button', { class: 'small', type: 'button', text: 'Always let in', title: k.name + ' comes into all your jams from now on without asking. You can end it under Invite.', onclick: () => decide(k.id, true, true) }) : null,
                    el('button', { class: 'small', type: 'button', text: 'No', onclick: () => decide(k.id, false) }),
                ]),
            ]));
        }
        box.hidden = !list.length;
        if (list.length) this.toast(list[list.length - 1].name + ' is waiting to join');
    }

    /** The invite panel (host only): the link, how long it works, and a way to cancel it. */
    renderInvite(v) {
        const box = $('#invite-body');
        if (!box) return;
        box.textContent = '';
        const left = Math.max(0, v.expires - Date.now());
        const mins = Math.round(left / 60000);
        const when = left <= 0 ? 'It has expired.' : mins < 90 ? 'It works for ' + mins + ' more minutes.' : 'It works for ' + Math.round(mins / 60) + ' more hours.';
        const link = el('input', { class: 'invite-link', readonly: '', value: v.link, 'aria-label': 'Invite link' });
        link.addEventListener('focus', () => link.select());
        const names = { '30m': '30 minutes', '2h': '2 hours', '12h': '12 hours', '1d': '1 day' };
        const ttl = el('select', { 'aria-label': 'How long a new link works' });
        for (const t of v.ttls) ttl.append(el('option', { value: t, text: names[t] || t }));
        ttl.value = v.ttl;
        box.append(
            el('p', { class: 'hint', text: 'Send this link only to the people you want in. You still let each person in yourself. ' + (v.locked ? 'They need the password too. ' : '') + when }),
            el('div', { class: 'invite-row' }, [link, el('button', { class: 'small go', type: 'button', text: 'Copy link', onclick: () => v.copy() })]),
            el('div', { class: 'invite-row' }, [
                el('span', { class: 'hint', text: 'New link works for' }), ttl,
                el('button', { class: 'small', type: 'button', text: 'Make a new link', title: 'The old link stops working', onclick: () => v.renew(ttl.value) }),
            ]),
        );
        const listed = el('input', { type: 'checkbox', id: 'inv-listed' });
        listed.checked = v.listed;
        listed.addEventListener('change', () => v.door({ listed: listed.checked }));
        const title = el('input', { id: 'inv-title', maxlength: '40', value: v.title, placeholder: v.titleHint, 'aria-label': 'Name of the jam in the list' });
        title.addEventListener('change', () => v.door({ title: title.value }));
        const pass = el('input', { id: 'inv-pass', maxlength: '64', autocomplete: 'off', spellcheck: 'false', value: v.password, placeholder: v.locked ? 'Password is set' : 'No password', 'aria-label': 'Room password' });
        const save = () => { if (pass.value) v.door({ password: pass.value }); };
        pass.addEventListener('keydown', e => { if (e.key === 'Enter') save(); });
        box.append(
            el('label', { class: 'check' }, [listed, document.createTextNode(' Show in active rooms')]),
            el('p', { class: 'hint', text: !v.listed ? 'Off: only people with your link can knock.' : v.listState === 'full' ? 'The list is full right now. SoupJam keeps trying.' : 'Anyone can see the name of the jam, your name and how many are in, and can knock.' }),
        );
        if (v.listed) box.append(el('div', { class: 'invite-row' }, [title]));
        box.append(el('div', { class: 'invite-row' }, [
            pass, el('button', { class: 'small', type: 'button', text: v.locked ? 'Change' : 'Set password', onclick: save }),
            ...(v.locked ? [el('button', { class: 'small', type: 'button', text: 'Remove', onclick: () => v.door({ password: '' }) })] : []),
        ]));
        this._always(box, v.always);
    }

    /** Under Invite: who comes in without asking. people: [{ name, on, set(on) }] */
    _always(box, people) {
        if (!people.length) return;
        box.append(el('p', { class: 'hint', text: 'Always let in: no link, password or question for these people, in all your jams.' }));
        for (const p of people) {
            const c = el('input', { type: 'checkbox' });
            c.checked = p.on;
            c.addEventListener('change', () => p.set(c.checked));
            box.append(el('label', { class: 'check always' }, [c, document.createTextNode(' ' + p.name)]));
        }
    }

    /** The list of active rooms on the start screen. rooms: null while nothing was asked yet. */
    renderRooms({ rooms, looking, error }, join) {
        const box = $('#rooms-list');
        box.textContent = '';
        for (const r of rooms) {
            box.append(el('div', { class: 'room-row' }, [
                el('div', { class: 'room-what' }, [
                    el('b', { text: r.title }),
                    el('span', { class: 'hint', text: r.host + ' · ' + r.people + (r.people === 1 ? ' person' : ' people') + (r.locked ? ' · 🔒 password' : '') }),
                ]),
                el('button', { class: 'small go', type: 'button', text: 'Join', 'aria-label': 'Join ' + r.title, onclick: () => join(r) }),
            ]));
        }
        if (error) box.append(el('p', { class: 'hint', text: 'Could not get the list. Check your connection and try again.' }));
        else if (looking) box.append(el('p', { class: 'hint', text: 'Looking for rooms…' }));
        else if (!rooms.length) box.append(el('p', { class: 'hint', text: 'No open rooms right now. Start one!' }));
        $('#rooms-find').textContent = looking ? 'Looking…' : 'Refresh';
        $('#rooms-find').disabled = looking;
    }

    toast(msg) {
        const t = $('#toast');
        t.textContent = msg;
        t.classList.add('show');
        clearTimeout(this._toastTimer);
        this._toastTimer = setTimeout(() => t.classList.remove('show'), 2600);
    }

    status(text, kind) {
        const s = $('#status');
        s.textContent = text;
        s.dataset.kind = kind || '';
    }

    // ---- editor canvas ------------------------------------------------------------

    rows() { const t = this.p.tracks[this.sel]; return t ? ROWS[t.type] : 0; }

    layoutEditor() {
        const t = this.p.tracks[this.sel];
        const wrap = $('#grid-wrap'), cv = $('#grid');
        if (!t) { cv.width = cv.height = 0; return; }
        const steps = loopSteps(this.p), rows = ROWS[t.type];
        const touch = this.mobile.matches || matchMedia('(pointer: coarse)').matches;
        this.labelW = t.type === 'drum' ? (touch ? 66 : 78) : (touch ? 40 : 48);
        const avail = Math.max(200, wrap.clientWidth - this.labelW - 4);
        this.cellW = touch ? 34 : Math.max(20, Math.min(44, Math.floor(avail / steps)));
        const availH = Math.max(160, wrap.clientHeight - 4);
        this.cellH = t.type === 'drum' ? Math.max(touch ? 36 : 26, Math.min(48, Math.floor(availH / rows))) : (touch ? 26 : Math.max(16, Math.min(26, Math.floor(availH / rows))));
        const w = this.labelW + steps * this.cellW, h = rows * this.cellH;
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        cv.width = Math.round(w * dpr);
        cv.height = Math.round(h * dpr);
        cv.style.width = w + 'px';
        cv.style.height = h + 'px';
        this.dpr = dpr;
        this.draw();
    }

    /** Converts a pointer event to { row, step, x } in grid units. */
    _cell(e) {
        const r = $('#grid').getBoundingClientRect();
        const x = e.clientX - r.left - this.labelW, y = e.clientY - r.top;
        const rows = this.rows();
        const row = rows - 1 - Math.floor(y / this.cellH);   // row 0 at the bottom, like a piano roll
        const step = Math.floor(x / this.cellW);
        return { row, step, fx: x / this.cellW - step, inGrid: x >= 0 && row >= 0 && row < rows && step >= 0 && step < loopSteps(this.p) };
    }

    _noteAt(t, row, step) {
        for (const k in t.notes) {
            const i = k.indexOf(':');
            if (+k.slice(0, i) !== row) continue;
            const s = +k.slice(i + 1), n = t.notes[k];
            if (step >= s && step < s + n.l) return { k, s, n };
        }
        return null;
    }

    _down(e) {
        const t = this.p.tracks[this.sel];
        if (!t) return;
        this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (e.pointerType === 'touch' && this.touches.size >= 2) {
            // Second finger: cancel any edit in progress and scroll instead.
            if (this.drag && this.drag.preview) { this.drag = null; this.draw(); }
            this.drag = { mode: 'scroll', sx: $('#grid-wrap').scrollLeft, sy: $('#grid-wrap').scrollTop, cx: this._centroid() };
            return;
        }
        const c = this._cell(e);
        if (!c.inGrid) return;
        e.preventDefault();
        $('#grid').setPointerCapture(e.pointerId);
        this.app.audio();
        const accent = e.shiftKey;
        if (t.type === 'drum') {
            const k = c.row + ':' + c.step, on = !(k in t.notes);
            this.drag = { mode: 'paint', on, id: e.pointerId, last: k, vel: accent ? 1 : 0.8 };
            this.app.op({ t: 'note', id: t.id, k, v: on ? { l: 1, v: this.drag.vel } : null });
            if (on) this.app.audition(t, c.row, 1);
            // Long-press turns a fresh hit into an accent (the touch equivalent of shift).
            if (on) this.drag.hold = setTimeout(() => { this.app.op({ t: 'note', id: t.id, k, v: { l: 1, v: 1 } }); this.toast('Accent'); }, 450);
            return;
        }
        const hit = this._noteAt(t, c.row, c.step);
        if (hit) {
            const atEnd = c.step === hit.s + hit.n.l - 1 && c.fx > 0.6;
            this.drag = { mode: atEnd ? 'resize' : 'move', id: e.pointerId, hit, row: c.row, step: c.step, moved: false, preview: { row: c.row, s: hit.s, l: hit.n.l, v: hit.n.v } };
        } else {
            this.drag = { mode: 'new', id: e.pointerId, row: c.row, s: c.step, preview: { row: c.row, s: c.step, l: 1, v: accent ? 1 : 0.8 } };
            this.app.audition(t, c.row, 1);
        }
        this.draw();
    }

    _centroid() {
        let x = 0, y = 0;
        for (const p of this.touches.values()) { x += p.x; y += p.y; }
        return { x: x / this.touches.size, y: y / this.touches.size };
    }

    _move(e) {
        if (this.touches.has(e.pointerId)) this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
        const t = this.p.tracks[this.sel];
        if (!t) return;
        const d = this.drag;
        if (d && d.mode === 'scroll') {
            const c = this._centroid(), wrap = $('#grid-wrap');
            wrap.scrollLeft = d.sx - (c.x - d.cx.x);
            wrap.scrollTop = d.sy - (c.y - d.cx.y);
            return;
        }
        const c = this._cell(e);
        this._presence(c.inGrid ? c : null);
        if (!d || d.id !== e.pointerId) return;
        if (d.mode === 'paint') {
            if (!c.inGrid) return;
            const k = c.row + ':' + c.step;
            if (k === d.last) return;
            clearTimeout(d.hold);
            d.last = k;
            if ((k in t.notes) !== d.on) this.app.op({ t: 'note', id: t.id, k, v: d.on ? { l: 1, v: d.vel } : null });
            return;
        }
        const steps = loopSteps(this.p), rows = this.rows();
        if (d.mode === 'new') {
            d.preview.l = Math.max(1, Math.min(64, c.step - d.s + 1, steps - d.s));
        } else if (d.mode === 'resize') {
            d.preview.l = Math.max(1, Math.min(64, c.step - d.hit.s + 1, steps - d.hit.s));
            d.moved = true;
        } else if (d.mode === 'move') {
            const dr = c.row - d.row, ds = c.step - d.step;
            if (dr || ds) d.moved = true;
            d.preview.row = Math.max(0, Math.min(rows - 1, d.row + dr));
            d.preview.s = Math.max(0, Math.min(steps - d.hit.n.l, d.hit.s + ds));
        }
        this.draw();
    }

    _up(e, cancelled) {
        this.touches.delete(e.pointerId);
        const d = this.drag;
        if (!d) return;
        if (d.mode === 'scroll') { if (this.touches.size === 0) this.drag = null; return; }
        if (d.id !== e.pointerId) return;
        clearTimeout(d.hold);
        this.drag = null;
        const t = this.p.tracks[this.sel];
        if (!t || cancelled || d.mode === 'paint') { this.draw(); return; }
        const pv = d.preview;
        if (d.mode === 'new') {
            this.app.op({ t: 'note', id: t.id, k: pv.row + ':' + pv.s, v: { l: pv.l, v: pv.v } });
        } else if (!d.moved) {
            this.app.op({ t: 'note', id: t.id, k: d.hit.k, v: null });     // tap on a note removes it
        } else {
            const k = pv.row + ':' + pv.s;
            if (k !== d.hit.k) this.app.op({ t: 'note', id: t.id, k: d.hit.k, v: null });
            this.app.op({ t: 'note', id: t.id, k, v: { l: pv.l, v: pv.v } });
            if (d.mode === 'move') this.app.audition(t, pv.row, 1);
        }
        this.draw();
    }

    _presence(c, force) {
        const now = performance.now();
        if (!force && now - this.lastPresence < 70) return;
        this.lastPresence = now;
        this.app.presence(c ? { track: this.sel, r: c.row, s: c.step, on: true } : { track: this.sel, on: false });
    }

    draw(playStep) {
        if (playStep !== undefined) this.playStep = playStep;
        const t = this.p.tracks[this.sel];
        const cv = $('#grid');
        if (!t || !cv.width) return;
        const g = cv.getContext('2d'), dpr = this.dpr || 1;
        const rows = ROWS[t.type], steps = loopSteps(this.p), W = this.cellW, H = this.cellH, L = this.labelW;
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        g.fillStyle = '#160F1D';
        g.fillRect(0, 0, cv.width / dpr, cv.height / dpr);
        // Row backgrounds and labels.
        g.font = (t.type === 'drum' ? '600 11px ' : '600 10px ') + 'var(--lucid-mono), ui-monospace, monospace';
        g.textBaseline = 'middle';
        const base = t.type === 'synth' || t.type === 'plugin' || t.type === 'midi' ? 12 * (t.p.octave + 1) : 48;
        for (let r = 0; r < rows; r++) {
            const y = (rows - 1 - r) * H;
            const semitone = r % 12;
            const dark = t.type !== 'drum' && !(t.type === 'midi' && t.p.grid === 'tracks') && BLACK.has(semitone);
            g.fillStyle = dark ? '#1A1222' : (r % 2 ? '#211829' : '#1D1526');
            g.fillRect(L, y, steps * W, H);
            g.fillStyle = dark ? '#120C17' : '#2A2034';
            g.fillRect(0, y, L - 2, H - 1);
            g.fillStyle = dark ? '#9C8FAA' : '#E9DFF2';
            const cuts = t.type === 'sampler' ? +t.p.chop || 0 : 0;
            const own = t.type === 'midi' && t.p.grid === 'tracks';      // a drum machine's tracks
            const label = own ? (r < 8 ? 'Trk ' + (r + 1) : '') : cuts ? (r < cuts ? 'Slice ' + (r + 1) : '') : t.type === 'drum' ? DRUM_NAMES[r] : NOTE_NAMES[semitone] + (semitone === 0 ? Math.floor((base + r) / 12) - 1 : '');
            if (t.rows && t.rows[r].mute) g.globalAlpha = 0.35;
            g.fillText(label, 6, y + H / 2);
            g.globalAlpha = 1;
        }
        // Beat and bar lines.
        for (let s = 0; s <= steps; s++) {
            g.fillStyle = s % STEPS_PER_BAR === 0 ? '#8A5CF6' : s % 4 === 0 ? '#4A3A5C' : '#2C2238';
            g.fillRect(L + s * W - (s % STEPS_PER_BAR === 0 ? 1 : 0), 0, s % STEPS_PER_BAR === 0 ? 2 : 1, rows * H);
        }
        // Playhead column.
        if (this.playStep !== undefined && this.playStep >= 0) {
            g.fillStyle = 'rgba(126,232,221,0.13)';
            g.fillRect(L + (this.playStep % steps) * W, 0, W, rows * H);
        }
        // Notes.
        const hiding = this.drag && this.drag.hit && this.drag.moved ? this.drag.hit.k : null;
        for (const k in t.notes) {
            if (k === hiding) continue;
            const i = k.indexOf(':'), r = +k.slice(0, i), s = +k.slice(i + 1), n = t.notes[k];
            if (s >= steps) continue;
            this._note(g, t.color, L + s * W, (rows - 1 - r) * H, Math.min(n.l, steps - s) * W, H, n.v, this.playStep !== undefined && this.playStep % steps >= s && this.playStep % steps < s + n.l);
        }
        if (this.drag && this.drag.preview) {
            const pv = this.drag.preview;
            this._note(g, '#7EE8DD', L + pv.s * W, (rows - 1 - pv.row) * H, pv.l * W, H, pv.v, false);
        }
        // Where the controller's pads are.
        if (this.padView) {
            const v = this.padView;
            g.strokeStyle = '#F2C230';
            g.lineWidth = 2;
            g.strokeRect(L + v.step * W + 1, (rows - v.row - v.rows) * H + 1, v.cols * W - 2, v.rows * H - 2);
        }
        // Everyone else's cursors on this track.
        g.font = '600 10px ui-sans-serif, system-ui, sans-serif';
        for (const u of this.remote.values()) {
            if (u.track !== this.sel || !u.on || u.r >= rows || u.s >= steps) continue;
            const x = L + u.s * W, y = (rows - 1 - u.r) * H;
            g.strokeStyle = u.color;
            g.lineWidth = 2;
            g.strokeRect(x + 1, y + 1, W - 2, H - 2);
            g.fillStyle = u.color;
            const tw = g.measureText(u.name).width + 8;
            g.fillRect(x, Math.max(0, y - 14), tw, 14);
            g.fillStyle = '#160F1D';
            g.fillText(u.name, x + 4, Math.max(7, y - 7));
        }
    }

    _note(g, color, x, y, w, h, vel, lit) {
        g.globalAlpha = 0.45 + vel * 0.55;
        g.fillStyle = lit ? '#F6F1FA' : color;
        const r = Math.min(5, h / 3);
        g.beginPath();
        g.roundRect ? g.roundRect(x + 2, y + 2, w - 4, h - 4, r) : g.rect(x + 2, y + 2, w - 4, h - 4);
        g.fill();
        g.globalAlpha = 1;
        if (vel >= 0.99) { g.fillStyle = '#160F1D'; g.fillRect(x + 5, y + 5, 4, 4); }
    }

    /** Called every animation frame by main.js. */
    frame(playStep, levels) {
        if (playStep !== this.playStep) this.draw(playStep);
        for (const m of document.querySelectorAll('.meter')) {
            const v = levels(m.dataset.track);
            m.firstChild.style.transform = 'scaleX(' + Math.min(1, v * 1.4).toFixed(3) + ')';
        }
        const pos = $('#pos');
        if (playStep >= 0) {
            const s = playStep % loopSteps(this.p);
            pos.textContent = (Math.floor(s / 16) + 1) + '.' + (Math.floor((s % 16) / 4) + 1) + '.' + ((s % 4) + 1);
        } else pos.textContent = '–.–.–';
    }
}
