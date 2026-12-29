/* SoupJam VST3 plug-ins: instruments on their own tracks, and effects on any track.

   A browser cannot run a .vst3. The SoupJam helper on your computer can, faster
   than real time. So a plug-in track is not played live: the person whose
   computer has the plug-in renders the track's whole loop (twice, so reverb and
   delay tails wrap round), and the room gets the result as a stereo loop that
   every browser plays in time, like a shared sample. Turn a knob or move a note
   and it renders again, in a fraction of a second.

   - Anyone in the room can play notes and turn the plug-in's knobs. Only the
     renderer needs the plug-in and the helper. If they leave, the last render
     keeps playing, and anyone whose helper has the same plug-in can take over.
   - A4 = 432 Hz. Most instruments tune to 440, so by default the instrument is
     told it runs at 44000 Hz while its audio plays at 43200 Hz: every pitch it
     makes lands 432/440 lower, exactly on 432. Note times are placed in the
     43200 Hz clock, so the groove stays on the beat. Choose Tune "as is" to
     skip this for a plug-in you have already tuned yourself.
   - Effects on a built-in track: the track is played on its own (no mixer, no
     sends), sent through the effects, and the processed loop takes the dry
     track's place. Until the first render arrives you hear it dry. */

import { loopSteps, STEPS_PER_BAR, MAX_PARAMS, MAX_FX, cleanText } from './state.js?v=6';
import { renderTrack, resample, EXPORT_RATE, TAIL } from './audio.js?v=10';

const PLAY_RATE = 43200;            // a multiple of 54, so 432/440 of the plug-in rate is a whole number
const PLAY_RATE_LONG = 32400;       // for long loops, to stay under the room's size limit
const RETUNE = 440 / 432;           // plug-in rate ÷ playback rate
const MAX_LOOP_BYTES = 7 * 1024 * 1024;
const DEBOUNCE_MS = 350;

const isInstrument = p => /(^|,)\s*(instrument|synth|sampler)/i.test(p.features || '') || /Instrument/.test(p.features || '');

/** Which of a plug-in's parameters the room gets to turn: the first 64 that can be set.
    They start (and reset) where the plug-in itself starts. Its stated default is often
    something else, and sending that would change the sound before anyone touched a knob. */
export function pickParams(list) {
    const out = [];
    for (const q of list || []) {
        if (out.length >= MAX_PARAMS) break;
        if (/^(reserved|unused)[ _-]?\d*$/i.test(q.name || '')) continue;   // placeholders, not knobs
        if (q.readonly || q.bypass || !Number.isFinite(q.min) || !Number.isFinite(q.max) || q.max <= q.min) continue;
        out.push({ i: q.id >>> 0, n: cleanText(q.name, 32) || 'Param', lo: q.min, hi: q.max, d: [q.value, q.default].find(Number.isFinite) ?? q.min, st: !!(q.stepped || q.enum) });
    }
    return out;
}

/** Notes of one track as timed hits, in frames of `rate`, for `loops` loops. */
export function loopNotes(p, tr, rate, loops) {
    const stepDur = 60 / p.bpm / 4, len = loopSteps(p), hits = [];
    const base = 12 * ((tr.p.octave ?? 3) + 1);
    for (let n = 0; n < loops; n++) {
        for (const k of Object.keys(tr.notes)) {
            const i = k.indexOf(':'), row = +k.slice(0, i), step = +k.slice(i + 1);
            if (step >= len) continue;
            const note = tr.notes[k];
            const t = ((n * len + step) * stepDur) + (step % 2 ? p.swing * stepDur : 0);
            const key = Math.max(0, Math.min(127, base + row));
            hits.push([Math.round(t * rate), Math.max(1, Math.round(note.l * stepDur * rate * 0.98)), key, 0, note.v]);
        }
    }
    return hits.sort((a, b) => a[0] - b[0]);
}

/** Planar Float32 channels → the room's loop record (stereo Int16, left then right). */
export function toLoopRecord(sid, name, left, right, sr) {
    const n = left.length, pcm = new Int16Array(n * 2);
    let peak = 0;
    for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(left[i]), Math.abs(right[i]));
    // Only turn it down if it would clip; quiet stays quiet, like the plug-in made it.
    const g = peak > 0.99 ? 0.99 / peak : 1;
    for (let i = 0; i < n; i++) {
        pcm[i] = Math.max(-32767, Math.min(32767, Math.round(left[i] * g * 32767)));
        pcm[n + i] = Math.max(-32767, Math.min(32767, Math.round(right[i] * g * 32767)));
    }
    return { sid, name, sr, ch: 2, loop: true, pcm: pcm.buffer };
}

export class Plugins {
    /**
     * @param {object} app  project, op(o), myId(), users(), toast(msg), shareLoop(rec), buffers, ui
     * @param {import('./helper.js').Helper} helper
     */
    constructor(app, helper) {
        this.app = app;
        this.helper = helper;
        this.list = null;           // what this computer's helper has
        this.timers = new Map();    // trackId -> debounce timer
        this.busy = new Map();      // trackId -> { again: bool }
        this.errors = new Map();    // trackId -> last error text
    }

    get available() { return this.helper.present; }

    async scan() {
        if (!this.helper.present) return [];
        try { this.list = await this.helper.plugins(); } catch (e) { this.list = []; this.app.toast('The helper did not answer: ' + String(e.message || e).slice(0, 100)); }
        return this.list;
    }

    has(id) { return !!(this.list && this.list.some(p => p.id === id)); }

    /** Can this computer render every plug-in on the track? */
    canRender(tr) {
        if (!this.helper.present || !this.list) return false;
        const ids = [tr.pl && tr.pl.id, ...tr.fx.map(f => f.id)].filter(Boolean);
        return ids.length > 0 && ids.every(id => this.has(id));
    }

    whoRenders(tr) {
        const u = this.app.users().find(x => x.id === tr.by);
        if (tr.by && tr.by === this.app.myId()) return { me: true, name: 'you' };
        return u ? { me: false, name: u.name } : null;
    }

    // ---- choosing ------------------------------------------------------------------

    /** Instruments or effects this computer has, for the picker. */
    async choices(kind) {
        const list = this.list || await this.scan();
        // One that does not say what it is could be either.
        const unsure = p => !p.features || p.features === 'audio-effect';
        return list.filter(p => (kind === 'inst' ? isInstrument(p) || unsure(p) : !isInstrument(p)));
    }

    /** Puts a plug-in in a slot ('inst', or an effect index) and renders here from now on. */
    async choose(trackId, slot, plugin) {
        let info;
        try { info = await this.helper.params(plugin.id, PLAY_RATE); } catch (e) {
            this.app.toast('Could not load ' + cleanText(plugin.name, 40) + ': ' + String(e.message || e).slice(0, 120));
            return;
        }
        const pl = { id: plugin.id, name: plugin.name, vendor: plugin.vendor, fmt: plugin.format === 'clap' ? 'clap' : 'vst3', params: pickParams(info.params), pv: {} };
        this.app.op({ t: 'plug', id: trackId, slot, pl, by: this.app.myId() || 'solo' });
        this.schedule(trackId, 0);
    }

    remove(trackId, slot) { this.app.op({ t: 'plug', id: trackId, slot, pl: null }); this.schedule(trackId, 0); }

    takeOver(trackId) { this.app.op({ t: 'by', id: trackId, by: this.app.myId() || 'solo' }); this.schedule(trackId, 0); }

    // ---- rendering ------------------------------------------------------------------

    /** Called after every change to the song: re-render what this computer renders. */
    changed(op) {
        const p = this.app.project;
        const mine = id => { const t = p.tracks[id]; return t && (t.pl || t.fx.length) && t.by && t.by === (this.app.myId() || 'solo'); };
        if (op.t === 'loop') return;
        if (op.t === 'set' && ['bpm', 'bars', 'swing'].includes(op.path)) {
            for (const id of p.order) if (mine(id)) this.schedule(id);
            return;
        }
        const id = op.id || (op.t === 'set' && op.path.startsWith('tr.') ? op.path.split('.')[1] : null);
        if (!id || !mine(id)) return;
        // Mixer moves change nothing in the render: the loop plays through the mixer.
        if (op.t === 'set' && /^tr\.[^.]+\.(mix\.|mute$|solo$|name$|color$)/.test(op.path)) return;
        this.schedule(id);
    }

    /** Re-renders every track this computer renders (after a reload, or a new room id). */
    renderAllMine() {
        const p = this.app.project, me = this.app.myId() || 'solo';
        for (const id of p.order) { const t = p.tracks[id]; if (t && (t.pl || t.fx.length) && t.by === me) this.schedule(id, 0); }
    }

    schedule(trackId, ms = DEBOUNCE_MS) {
        clearTimeout(this.timers.get(trackId));
        this.timers.set(trackId, setTimeout(() => this.render(trackId), ms));
    }

    async render(trackId) {
        const b = this.busy.get(trackId);
        if (b) { b.again = true; return; }
        // One render at a time across all tracks: the helper takes only a few at once,
        // and a tempo change asks for every track together.
        if (this._running && this._running !== trackId) {
            this.waiting = this.waiting || new Set();
            this.waiting.add(trackId);
            return;
        }
        this._running = trackId;
        const job = { again: false };
        this.busy.set(trackId, job);
        if (this.app.ui) this.app.ui.refreshPlugNotes();
        try {
            await this._render(trackId);
            this.errors.delete(trackId);
        } catch (e) {
            this.errors.set(trackId, String(e.message || e).slice(0, 160));
            this.app.toast('Plug-in render failed: ' + this.errors.get(trackId));
        } finally {
            this.busy.delete(trackId);
            this._running = null;
            if (this.waiting && this.waiting.size) {
                const next = this.waiting.values().next().value;
                this.waiting.delete(next);
                setTimeout(() => this.render(next), 0);
            }
            if (this.app.ui) this.app.ui.refreshPlugNotes();
        }
        if (job.again) this.schedule(trackId, 0);
    }

    /** `loops` loops of a track through its plug-ins, plus `tail` frames, at the rate `play`: planar stereo, or null. */
    async _through(p, tr, play, loops, tail) {
        const retune = tr.type === 'plugin' && tr.p.tune !== 'as is';
        const rate = retune ? Math.round(play * RETUNE) : play;   // what the plug-in is told
        const bpm = p.bpm * rate / play;                          // the room's tempo, by the plug-in's clock
        const values = pl => pl.params.map(q => [q.i, Number.isFinite(pl.pv[q.i]) ? pl.pv[q.i] : q.d]);

        const frames = Math.round(loopSteps(p) * 60 / p.bpm / 4 * play) * loops + tail;
        let chans;
        if (tr.type === 'plugin' && tr.pl) {
            const r = await this.helper.render({ id: tr.pl.id, rate, bpm, frames: frames, params: values(tr.pl), notes: loopNotes(p, tr, play, loops), input: null });
            chans = r.channels;
        } else if (tr.type === 'plugin') {
            return null;
        } else {
            const dry = await renderTrack(p, tr.id, this.app.buffers, play, loops, tail);
            chans = [dry.getChannelData(0), dry.getChannelData(1)];
        }
        if (!chans.length) throw new Error('the plug-in made no audio');
        if (chans.length === 1) chans = [chans[0], chans[0]];
        chans = chans.slice(0, 2);
        for (const fx of tr.fx) {
            const r = await this.helper.render({ id: fx.id, rate, bpm, frames: frames, params: values(fx), notes: [], input: chans });
            if (r.channels.length) chans = r.channels.length === 1 ? [r.channels[0], r.channels[0]] : r.channels.slice(0, 2);
        }
        return chans;
    }

    /** For an export: the track played through from the first beat to the last echo, as an
     *  AudioBuffer. Nothing is looped, cut or squeezed into 16 bits. */
    async whole(p, trackId, loops) {
        const L = await this._through(p, p.tracks[trackId], PLAY_RATE, loops, TAIL * PLAY_RATE);
        if (!L) return null;
        const out = new AudioBuffer({ numberOfChannels: 2, length: Math.floor(L[0].length * EXPORT_RATE / PLAY_RATE), sampleRate: EXPORT_RATE });
        for (const c of [0, 1]) out.copyToChannel(resample(L[c], PLAY_RATE, EXPORT_RATE), c);
        return out;
    }

    async _render(trackId) {
        const p = this.app.project, tr = p.tracks[trackId];
        if (!tr || !(tr.pl || tr.fx.length)) return;
        if (!this.list) await this.scan();
        if (!this.canRender(tr)) throw new Error('this computer does not have every plug-in on the track');
        const snapshot = JSON.stringify([p.bpm, p.bars, p.swing, tr.notes, tr.p, tr.pl, tr.fx, tr.sample, tr.rows]);
        const loopSec = loopSteps(p) * 60 / p.bpm / 4;
        let play = PLAY_RATE;
        if (loopSec * play * 4 > MAX_LOOP_BYTES) play = PLAY_RATE_LONG;
        if (loopSec * play * 4 > MAX_LOOP_BYTES) throw new Error('the loop is too long for a plug-in track at this tempo');
        const N = Math.round(loopSec * play);
        // Two loops back to back: the second one carries the first one's tails.
        const chans = await this._through(p, tr, play, 2, 0);
        if (!chans) return;         // an empty plug-in track renders nothing
        // Somebody changed the track while it rendered: this one is already old.
        const now = this.app.project.tracks[trackId];
        if (!now || JSON.stringify([p.bpm, p.bars, p.swing, now.notes, now.p, now.pl, now.fx, now.sample, now.rows]) !== snapshot) {
            const b = this.busy.get(trackId);
            if (b) b.again = true;
            return;
        }
        const sid = 's' + Array.from(crypto.getRandomValues(new Uint32Array(2)), x => x.toString(36)).join('').slice(0, 12);
        const rec = toLoopRecord(sid, 'LOOP', chans[0].subarray(N, 2 * N), chans[1].subarray(N, 2 * N), play);
        this.app.shareLoop(rec);
        this.app.op({ t: 'loop', id: trackId, loop: { sid, bpm: p.bpm, bars: p.bars, swing: p.swing } });
    }
}

export { MAX_FX, STEPS_PER_BAR };
