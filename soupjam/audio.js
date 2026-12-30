/* SoupJam audio engine.

   Every browser in the room renders the song itself from the shared project, so
   nothing but tiny edits ever crosses the network. The scheduler turns the
   host's clock (see net.js) into AudioContext time, so everyone hears step N at
   the same wall-clock moment, give or take the clock-sync error (a few ms). */

import { STEPS_PER_BAR, loopSteps } from './state.js?v=7';

const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
// Concert pitch here is A4 = 432 Hz, for every instrument SoupJam plays. VST3
// instruments are moved to 432 too, when they are rendered (see plugins.js).
export const A4 = 432;
const hz = midi => A4 * Math.pow(2, (midi - 69) / 12);
const DELAY_STEPS = { '1/8': 2, '3/16': 3, '1/4': 4, '3/8': 6 };

function driveCurve(amount) {
    const n = 1024, c = new Float32Array(n), k = 1 + amount * 18, norm = Math.tanh(k);
    for (let i = 0; i < n; i++) {
        const x = (i / (n - 1)) * 2 - 1;
        c[i] = Math.tanh(k * x) / norm;
    }
    return c;
}

function impulse(ctx, size) {
    const secs = 0.8 + size * 3.2, len = Math.floor(ctx.sampleRate * secs);
    const buf = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
        const d = buf.getChannelData(ch);
        for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2.2 + (1 - size) * 2);
    }
    return buf;
}

export class Engine {
    /**
     * @param {BaseAudioContext} ctx  a live AudioContext or an OfflineAudioContext (export)
     * @param {Map<string, AudioBuffer>} buffers  decoded samples by sid
     */
    constructor(ctx, buffers, opts = {}) {
        this.ctx = ctx;
        this.buffers = buffers;
        this.full = opts.full || new Map();   // export: trackId -> the whole song of a plug-in track, in one piece
        this.raw = opts.raw === true;   // a bounce: the track alone, with no master effects
        this.chans = new Map();
        this.loops = new Map();         // trackId -> { src, sid, end } for rendered plug-in loops
        this.openHats = new Map();
        this.noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
        const nd = this.noise.getChannelData(0);
        for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;

        // Master: bus → DJ filter → glue comp → volume → analyser → out. Sends return into the bus.
        this.bus = ctx.createGain();
        // Two filters that are always in the path and wide open when off: switching one
        // filter's type while sound goes through it clicks.
        this.djLow = ctx.createBiquadFilter();
        this.djLow.type = 'lowpass';
        this.djLow.frequency.value = 20000;
        this.djHigh = ctx.createBiquadFilter();
        this.djHigh.type = 'highpass';
        this.djHigh.frequency.value = 10;
        this.comp = ctx.createDynamicsCompressor();
        this.comp.threshold.value = -10;
        this.comp.knee.value = 8;
        this.comp.ratio.value = 3;
        this.comp.attack.value = 0.004;
        this.comp.release.value = 0.2;
        this.out = ctx.createGain();
        this.analyser = ctx.createAnalyser();
        this.analyser.fftSize = 1024;
        if (this.raw) this.bus.connect(ctx.destination);
        else this.bus.connect(this.djLow).connect(this.djHigh).connect(this.comp).connect(this.out).connect(this.analyser).connect(opts.to || ctx.destination);

        this.delayIn = ctx.createGain();
        this.delay = ctx.createDelay(4);
        this.delayFb = ctx.createGain();
        this.delayTone = ctx.createBiquadFilter();
        this.delayTone.type = 'lowpass';
        this.delayTone.frequency.value = 3800;
        this.delayIn.connect(this.delay);
        this.delay.connect(this.delayTone).connect(this.delayFb).connect(this.delay);
        this.delayOut = ctx.createGain();
        this.delayTone.connect(this.delayOut).connect(this.bus);
        this.delaySecs = 0;

        this.verbIn = ctx.createGain();
        this.verb = null;               // { in, conv } for the room in use
        this.verbSize = -1;

        this.stepDur = 0.125;
    }

    /** Brings channels and master in line with the project. Cheap; call after any change. */
    sync(p) {
        const ctx = this.ctx, now = ctx.currentTime;
        this.stepDur = 60 / p.bpm / 4;
        const anySolo = p.order.some(id => p.tracks[id].solo);
        for (const id of p.order) {
            const t = p.tracks[id];
            let ch = this.chans.get(id);
            const fresh = !ch;
            if (!ch) ch = this._channel(id);
            if (ch.type !== t.type) ch.type = t.type;
            const audible = !t.mute && (!anySolo || t.solo);
            const vol = audible ? t.mix.vol * t.mix.vol * 1.2 : 0;
            ch.vol.gain.setTargetAtTime(vol, now, 0.015);
            ch.pan.pan.setTargetAtTime(t.mix.pan, now, 0.015);
            ch.dly.gain.setTargetAtTime(t.mix.delay * 0.8, now, 0.02);
            ch.rev.gain.setTargetAtTime(t.mix.verb * 0.9, now, 0.02);
            // Drums come in as two channels, so a drum can sit left or right. This keeps the
            // level and the track's own Pan exactly as they are for one channel.
            const trim = t.type === 'drum' ? 1 / (2 * Math.cos((1 - Math.abs(t.mix.pan)) * Math.PI / 4)) : 1;
            if (fresh) ch.trim.gain.value = trim; else ch.trim.gain.setTargetAtTime(trim, now, 0.015);
            if (t.type === 'drum') {
                if (t.rows) t.rows.forEach((r, i) => this._rowSet(ch, i, r, now));
                ch.tone.frequency.setTargetAtTime(900 * Math.pow(2, t.p.tone * 4.5), now, 0.02);
                if (ch.drive !== t.p.drive) {
                    ch.drive = t.p.drive;
                    ch.shaper.curve = t.p.drive > 0.01 ? driveCurve(t.p.drive) : null;
                }
            } else {
                ch.tone.frequency.setTargetAtTime(20000, now, 0.02);
                if (ch.drive !== 0) { ch.drive = 0; ch.shaper.curve = null; }
            }
        }
        for (const [id, ch] of this.chans) {
            if (!p.tracks[id]) {
                ch.vol.gain.setTargetAtTime(0, now, 0.02);
                this._endLoop(id, now);
                setTimeout(() => { try { ch.input.disconnect(); ch.vol.disconnect(); } catch (e) { /* already gone */ } }, 300);
                this.chans.delete(id);
            }
        }
        const m = p.master;
        this.out.gain.setTargetAtTime(m.vol * m.vol * 1.25, now, 0.02);
        const low = m.filter < 0.47, high = m.filter > 0.53;
        this.djLow.frequency.setTargetAtTime(low ? 20000 * Math.pow(2, -(0.47 - m.filter) / 0.47 * 7.5) : 20000, now, 0.02);
        this.djLow.Q.setTargetAtTime(low ? 4 : 0, now, 0.02);
        this.djHigh.frequency.setTargetAtTime(high ? 20 * Math.pow(2, (m.filter - 0.53) / 0.47 * 8.5) : 10, now, 0.02);
        this.djHigh.Q.setTargetAtTime(high ? 4 : 0, now, 0.02);
        this._delayTime(this.stepDur * (DELAY_STEPS[m.delayTime] || 3), m.delayFb, now);
        const size = Math.round(m.verbSize * 10) / 10;
        if (size !== this.verbSize) {
            this.verbSize = size;
            clearTimeout(this.verbTimer);
            // While the knob turns, wait for it to rest: each room is seconds of audio to make.
            if (!this.verb) this._room(size);
            else this.verbTimer = setTimeout(() => this._room(size), 120);
        }
    }

    /** Moves the echo to a new time behind a short fade; sliding or jumping is heard. */
    _delayTime(secs, fb, now) {
        const out = this.delayOut.gain, back = this.delayFb.gain, D = this.delay.delayTime;
        if (Math.abs(secs - this.delaySecs) < 1e-6) {
            // Leave a fade that is still running alone, and set the feedback after it.
            back.setTargetAtTime(fb, Math.max(now, this.delayBusy || 0), 0.02);
            return;
        }
        const first = !this.delaySecs, at = now + 0.03;
        this.delaySecs = secs;
        if (first) { D.value = secs; back.value = fb; return; }
        for (const g of [out, back, D]) g.cancelScheduledValues(now);
        out.setTargetAtTime(0, now, 0.004);
        back.setTargetAtTime(0, now, 0.004);
        D.setValueAtTime(secs, at);
        out.setTargetAtTime(1, at + 0.003, 0.01);
        back.setTargetAtTime(fb, at + 0.003, 0.01);
        this.delayBusy = at + 0.004;
    }

    /** Sends the reverb into a new room; the old one rings out by itself. */
    _room(size) {
        const ctx = this.ctx, now = ctx.currentTime, old = this.verb;
        const v = this.verb = { in: ctx.createGain(), conv: ctx.createConvolver() };
        v.conv.buffer = impulse(ctx, size);
        this.verbIn.connect(v.in).connect(v.conv).connect(this.bus);
        if (!old) return;
        v.in.gain.setValueAtTime(0, now);
        v.in.gain.linearRampToValueAtTime(1, now + 0.04);
        old.in.gain.setTargetAtTime(0, now, 0.01);
        setTimeout(() => { this.verbIn.disconnect(old.in); old.in.disconnect(); old.conv.disconnect(); }, 4500);
    }

    _channel(id) {
        const ctx = this.ctx;
        const ch = {
            input: ctx.createGain(), shaper: ctx.createWaveShaper(), tone: ctx.createBiquadFilter(),
            pan: ctx.createStereoPanner(), vol: ctx.createGain(), dly: ctx.createGain(), rev: ctx.createGain(),
            drive: 0, type: '', meter: ctx.createAnalyser(), trim: ctx.createGain(), rows: [],
        };
        ch.tone.type = 'lowpass';
        ch.tone.frequency.value = 20000;
        ch.vol.gain.value = 0;
        ch.meter.fftSize = 256;
        ch.input.connect(ch.shaper).connect(ch.tone).connect(ch.trim).connect(ch.pan).connect(ch.vol);
        ch.vol.connect(this.bus);
        ch.vol.connect(ch.dly).connect(this.delayIn);
        ch.vol.connect(ch.rev).connect(this.verbIn);
        ch.vol.connect(ch.meter);
        this.chans.set(id, ch);
        return ch;
    }

    /** The channel of one drum: low, mid, high, volume, pan. */
    _rowSet(ch, i, r, now) {
        const ctx = this.ctx;
        let c = ch.rows[i];
        const first = !c;
        if (first) {
            const eq = (type, f) => { const b = ctx.createBiquadFilter(); b.type = type; b.frequency.value = f; return b; };
            c = ch.rows[i] = { in: ctx.createGain(), lo: eq('lowshelf', 200), mid: eq('peaking', 1000), hi: eq('highshelf', 5000), vol: ctx.createGain(), pan: ctx.createStereoPanner() };
            c.mid.Q.value = 0.7;
            c.in.connect(c.lo).connect(c.mid).connect(c.hi).connect(c.vol).connect(c.pan).connect(ch.input);
        }
        const put = (p, v) => { if (first) p.value = v; else p.setTargetAtTime(v, now, 0.015); };
        for (const k of ['lo', 'mid', 'hi']) put(c[k].gain, r[k]);
        put(c.vol.gain, r.mute ? 0 : (r.vol / 0.8) ** 2 * Math.SQRT2);     // the panner takes 3 dB in the middle
        put(c.pan.pan, r.pan);
    }

    /** Peak level of a track's channel, 0..1, for the UI meters. */
    level(id) {
        const ch = this.chans.get(id);
        if (!ch) return 0;
        const a = this._meterBuf || (this._meterBuf = new Float32Array(256));
        ch.meter.getFloatTimeDomainData(a);
        let pk = 0;
        for (let i = 0; i < a.length; i++) pk = Math.max(pk, Math.abs(a[i]));
        return pk;
    }

    /** Plays one step of the whole song at audio time `t`. */
    /** A track's rendered loop, if it is here and still matches the song's tempo and length. */
    loopFor(tr, p) {
        const l = tr.loop;
        if (!l || l.bpm !== p.bpm || l.bars !== p.bars || Math.abs(l.swing - p.swing) > 1e-9) return null;
        return this.buffers.get(l.sid) || null;
    }

    stopLoops(t) {
        for (const id of [...this.loops.keys()]) this._endLoop(id, t || this.ctx.currentTime);
    }

    /** Fades a playing loop out from time t; a hard stop clicks. */
    _endLoop(id, t, secs = 0.012) {
        const l = this.loops.get(id);
        if (!l) return;
        this.loops.delete(id);
        try {
            l.g.gain.cancelScheduledValues(t);
            l.g.gain.setTargetAtTime(0, t, secs / 5);
            l.src.stop(t + secs);
        } catch (e) { /* not started */ }
    }

    _loop(tr, p, buf, sid, s, t) {
        const ch = this.chans.get(tr.id) || this._channel(tr.id);
        const cur = this.loops.get(tr.id);
        const fresh = s === 0, same = !!cur && cur.sid === sid;
        // Starts on the loop's first step, or mid-loop (on a straight step) when nothing plays
        // or a new render has arrived.
        if (!fresh && same && cur.end > t - 0.01) return;
        if (!fresh && s % 2) return;
        // The same loop again follows on from its own last sample.
        const seamless = fresh && same && Math.abs(cur.end - t) < 0.01 && cur.end > this.ctx.currentTime;
        if (seamless) t = cur.end;
        else this._endLoop(tr.id, t, fresh ? 0.012 : 0.04);
        const src = this.ctx.createBufferSource(), g = this.ctx.createGain();
        src.buffer = buf;
        // Past the channel's drive and tone: the render already went through them.
        src.connect(g).connect(ch.pan);
        const offset = Math.min(buf.duration, s * this.stepDur);
        if (!fresh) {
            g.gain.setValueAtTime(0, t);
            g.gain.linearRampToValueAtTime(1, t + 0.03);
        }
        src.onended = () => g.disconnect();
        src.start(t, offset);
        this.loops.set(tr.id, { src, g, buf, sid, bpm: p.bpm, bars: p.bars, end: t + buf.duration - offset });
    }

    playStep(p, step, t) {
        const len = loopSteps(p), s = step % len;
        const anySolo = p.order.some(id => p.tracks[id].solo);
        for (const id of p.order) {
            const tr = p.tracks[id];
            if (tr.mute || (anySolo && !tr.solo)) {
                this._endLoop(id, t);
                continue;
            }
            if (this.full.has(id)) {
                if (step === 0) {
                    const src = this.ctx.createBufferSource();
                    src.buffer = this.full.get(id);
                    src.connect((this.chans.get(id) || this._channel(id)).pan);
                    src.start(t);
                }
                continue;
            }
            // Plug-ins play back as their rendered loop. Until it is here (or after the
            // tempo changed), a built-in track plays dry and a plug-in track is silent.
            const plugged = tr.pl || tr.fx.length || tr.type === 'midi';
            const buf = plugged ? this.loopFor(tr, p) : null;
            if (buf) { this._loop(tr, p, buf, tr.loop.sid, s, t); continue; }
            // Its replacement is still on the way: the loop that plays goes on until then.
            const cur = this.loops.get(id);
            if (cur && plugged && tr.loop && cur.bpm === p.bpm && cur.bars === p.bars) {
                this._loop(tr, p, cur.buf, cur.sid, s, t);
                continue;
            }
            if (cur) this._endLoop(id, t);
            if (tr.type === 'plugin' || tr.type === 'midi') continue;
            for (const k in tr.notes) {
                const i = k.indexOf(':');
                if (+k.slice(i + 1) !== s) continue;
                const n = tr.notes[k];
                this.trigger(tr, +k.slice(0, i), t, n.l * this.stepDur, n.v);
            }
        }
    }

    /** Sounds one note of a track (also used for live auditioning). */
    trigger(tr, row, t, dur, vel) {
        const ch = this.chans.get(tr.id) || this._channel(tr.id);
        if (tr.type === 'plugin' || tr.type === 'midi') return;   // heard through its loop only
        if (tr.type === 'drum') this._drum(tr, ch.rows[row] ? ch.rows[row].in : ch.input, row, t, vel);
        else if (tr.type === 'synth') this._synth(tr.p, ch.input, row, t, dur, vel);
        else this._sample(tr, ch.input, row, t, dur, vel);
    }

    /** A key held down: sounds until off(), or ten minutes. Drums and one-shots end by themselves. */
    hold(tr, row, vel) {
        if (tr.type === 'plugin' || tr.type === 'midi') return null;
        const ch = this.chans.get(tr.id) || this._channel(tr.id), t = this.ctx.currentTime + 0.002;
        if (tr.type === 'drum') { this._drum(tr, ch.rows[row] ? ch.rows[row].in : ch.input, row, t, vel); return null; }
        return (tr.type === 'synth' ? this._synth(tr.p, ch.input, row, t, 600, vel) : this._sample(tr, ch.input, row, t, 600, vel)) || null;
    }

    // ---- instruments ------------------------------------------------------

    _env(param, t, peak, decay) {
        param.setValueAtTime(0, t);
        param.linearRampToValueAtTime(peak, t + 0.002);
        param.setTargetAtTime(0, t + 0.002, decay / 6.9);
    }

    _noise(t, dur) {
        const s = this.ctx.createBufferSource();
        s.buffer = this.noise;
        s.start(t, Math.random() * 1.2, dur);
        return s;
    }

    _drum(tr, out, row, t, vel) {
        const ctx = this.ctx, P = tr.p, tm = Math.pow(2, P.tune / 12), dm = P.decay;
        const g = ctx.createGain();
        g.connect(out);
        const done = secs => setTimeout(() => g.disconnect(), (t - ctx.currentTime + secs + 0.2) * 1000);
        switch (row) {
            case 0: { // kick: sine with a fast pitch drop and a click
                const o = ctx.createOscillator(), d = 0.5 * dm;
                o.frequency.setValueAtTime(48 * tm * 3.4, t);
                o.frequency.exponentialRampToValueAtTime(48 * tm, t + 0.07);
                this._env(g.gain, t, vel * 1.05, d);
                o.connect(g);
                o.start(t);
                o.stop(t + d + 0.05);
                const n = this._noise(t, 0.02), hp = ctx.createBiquadFilter(), cg = ctx.createGain();
                hp.type = 'highpass';
                hp.frequency.value = 2500;
                this._env(cg.gain, t, vel * 0.35, 0.008);
                n.connect(hp).connect(cg).connect(out);
                done(d);
                break;
            }
            case 1: { // snare: body tone + filtered noise
                const o = ctx.createOscillator(), og = ctx.createGain(), d = 0.2 * dm;
                o.type = 'triangle';
                o.frequency.setValueAtTime(220 * tm, t);
                o.frequency.exponentialRampToValueAtTime(170 * tm, t + 0.05);
                this._env(og.gain, t, vel * 0.55, 0.12 * dm);
                o.connect(og).connect(g);
                o.start(t);
                o.stop(t + d + 0.05);
                const n = this._noise(t, d + 0.05), bp = ctx.createBiquadFilter();
                bp.type = 'highpass';
                bp.frequency.value = 1200 * tm;
                const ng = ctx.createGain();
                this._env(ng.gain, t, vel * 0.7, d);
                n.connect(bp).connect(ng).connect(g);
                g.gain.value = 1;
                done(d);
                break;
            }
            case 2: { // clap: three slaps then a tail
                const n = this._noise(t, 0.5 * dm + 0.05), bp = ctx.createBiquadFilter();
                bp.type = 'bandpass';
                bp.frequency.value = 1150 * tm;
                bp.Q.value = 1.3;
                const G = g.gain;
                G.setValueAtTime(0, t);
                for (let i = 0; i < 3; i++) {
                    const ti = t + i * 0.011;
                    G.setValueAtTime(vel * 1.6, ti);
                    G.setTargetAtTime(0, ti, 0.0025);
                }
                G.setValueAtTime(vel * 1.2, t + 0.034);
                G.setTargetAtTime(0, t + 0.034, 0.28 * dm / 6.9);
                n.connect(bp).connect(g);
                done(0.5 * dm);
                break;
            }
            case 3: case 4: { // hats: six detuned squares through band + high pass
                const open = row === 4, d = (open ? 0.42 : 0.06) * dm;
                const prev = this.openHats.get(tr.id);
                if (prev) { prev.gain.cancelScheduledValues(t); prev.gain.setTargetAtTime(0, t, 0.004); }
                const mix = ctx.createGain();
                mix.gain.value = 0.18;
                for (const r of [2, 3, 4.16, 5.43, 6.79, 8.21]) {
                    const o = ctx.createOscillator();
                    o.type = 'square';
                    o.frequency.value = 40 * r * tm;
                    o.connect(mix);
                    o.start(t);
                    o.stop(t + d + 0.08);
                }
                const bp = ctx.createBiquadFilter(), hp = ctx.createBiquadFilter();
                bp.type = 'bandpass';
                bp.frequency.value = 10000;
                bp.Q.value = 1.1;
                hp.type = 'highpass';
                hp.frequency.value = 7000;
                this._env(g.gain, t, vel * 1.3, d);
                mix.connect(bp).connect(hp).connect(g);
                if (open) this.openHats.set(tr.id, g);
                done(d);
                break;
            }
            case 5: { // tom
                const o = ctx.createOscillator(), d = 0.35 * dm;
                o.frequency.setValueAtTime(150 * tm * 1.6, t);
                o.frequency.exponentialRampToValueAtTime(150 * tm, t + 0.1);
                this._env(g.gain, t, vel * 0.9, d);
                o.connect(g);
                o.start(t);
                o.stop(t + d + 0.05);
                done(d);
                break;
            }
            case 6: { // rim
                const o = ctx.createOscillator(), bp = ctx.createBiquadFilter(), d = 0.04 * dm;
                o.type = 'square';
                o.frequency.value = 820 * tm;
                bp.type = 'bandpass';
                bp.frequency.value = 1700 * tm;
                bp.Q.value = 3;
                this._env(g.gain, t, vel * 0.9, d);
                o.connect(bp).connect(g);
                o.start(t);
                o.stop(t + d + 0.05);
                done(d);
                break;
            }
            default: { // cowbell
                const d = 0.3 * dm, bp = ctx.createBiquadFilter(), mix = ctx.createGain();
                mix.gain.value = 0.5;
                for (const f of [540, 800]) {
                    const o = ctx.createOscillator();
                    o.type = 'square';
                    o.frequency.value = f * tm;
                    o.connect(mix);
                    o.start(t);
                    o.stop(t + d + 0.05);
                }
                bp.type = 'bandpass';
                bp.frequency.value = 1400 * tm;
                bp.Q.value = 1.4;
                const G = g.gain;
                G.setValueAtTime(0, t);
                G.linearRampToValueAtTime(vel * 0.9, t + 0.002);
                G.setTargetAtTime(vel * 0.3, t + 0.002, 0.01);
                G.setTargetAtTime(0, t + 0.03, d / 6.9);
                mix.connect(bp).connect(g);
                done(d);
                break;
            }
        }
    }

    _synth(P, out, row, t, dur, vel) {
        const ctx = this.ctx;
        const f = hz(12 * (P.octave + 1) + row);
        const o1 = ctx.createOscillator(), o2 = ctx.createOscillator();
        o1.type = o2.type = P.wave;
        o1.frequency.value = o2.frequency.value = f;
        o1.detune.value = -P.detune;
        o2.detune.value = P.detune;
        const filt = ctx.createBiquadFilter();
        filt.type = 'lowpass';
        const cut = 50 * Math.pow(2, P.cutoff * 8.5);
        const peakCut = clamp(cut * (1 + P.env * 10), 40, 18000);
        filt.Q.value = P.reso * 22;
        filt.frequency.setValueAtTime(cut, t);
        filt.frequency.linearRampToValueAtTime(peakCut, t + Math.max(0.003, P.attack));
        filt.frequency.setTargetAtTime(cut, t + Math.max(0.003, P.attack), Math.max(0.01, P.decay) / 3);
        const amp = ctx.createGain(), A = amp.gain, peak = vel * 0.28;
        const atk = Math.max(0.002, P.attack), relAt = t + Math.max(dur, atk + 0.01);
        A.setValueAtTime(0, t);
        A.linearRampToValueAtTime(peak, t + atk);
        A.setTargetAtTime(peak * P.sustain, t + atk, Math.max(0.01, P.decay) / 3);
        A.cancelScheduledValues(relAt);
        A.setTargetAtTime(0, relAt, Math.max(0.01, P.release) / 4);
        o1.connect(filt);
        o2.connect(filt);
        filt.connect(amp).connect(out);
        const end = relAt + P.release + 0.1;
        o1.start(t);
        o2.start(t);
        o1.stop(end);
        o2.stop(end);
        setTimeout(() => amp.disconnect(), (end - ctx.currentTime + 0.2) * 1000);
        return { off() {
            const at = Math.max(ctx.currentTime, t + atk + 0.005);
            if (at >= relAt) return;
            A.cancelScheduledValues(at);
            A.setTargetAtTime(0, at, Math.max(0.01, P.release) / 4);
            o1.stop(at + P.release + 0.1);
            o2.stop(at + P.release + 0.1);
        } };
    }

    _sample(tr, out, row, t, dur, vel) {
        const buf = tr.sample && this.buffers.get(tr.sample.sid);
        if (!buf) return;
        const ctx = this.ctx, P = tr.p;
        const src = ctx.createBufferSource();
        src.buffer = buf;
        const cuts = +P.chop || 0;
        if (cuts && row >= cuts) return;
        src.playbackRate.value = Math.pow(2, ((cuts ? 0 : row - 12) + P.root) / 12);
        const g = ctx.createGain(), G = g.gain, peak = vel;
        G.setValueAtTime(0, t);
        G.linearRampToValueAtTime(peak, t + Math.max(0.001, P.attack));
        const piece = buf.duration / (cuts || 1), offset = cuts ? row * piece : P.start * piece;
        let end;
        if (P.oneshot === 'one-shot') {
            const stop = t + (cuts ? piece : buf.duration - offset) / src.playbackRate.value;
            if (cuts) G.setTargetAtTime(0, stop, 0.002);          // the next slice must not be heard
            end = stop + (cuts ? 0.012 : 0.05);
        } else {
            const rel = t + Math.max(cuts ? Math.min(dur, piece / src.playbackRate.value) : dur, P.attack + 0.005);
            G.setTargetAtTime(0, rel, P.release / 4);
            end = rel + P.release + 0.05;
        }
        src.connect(g).connect(out);
        src.start(t, offset);
        src.stop(end);
        setTimeout(() => g.disconnect(), (end - ctx.currentTime + 0.2) * 1000);
        if (P.oneshot === 'one-shot') return null;
        return { off() {
            const at = Math.max(ctx.currentTime, t + P.attack + 0.005);
            if (at + P.release >= end) return;
            G.cancelScheduledValues(at);
            G.setTargetAtTime(0, at, P.release / 4);
            src.stop(at + P.release + 0.05);
        } };
    }
}

export const EXPORT_RATE = 48000;
export const TAIL = 4;              // seconds for echoes and reverbs to ring out

/**
 * Renders `loops` passes of the song offline and returns a 24-bit WAV Blob that
 * starts exactly on the first beat. `full` has the plug-in tracks played through
 * (Plugins.whole). With `only`, that one track before the master: such files add
 * up to the mix again.
 */
export async function renderWav(p, buffers, loops, full, only) {
    const sr = EXPORT_RATE, stepDur = 60 / p.bpm / 4, steps = loopSteps(p) * loops, lead = 0.1;
    const ctx = new OfflineAudioContext(2, Math.ceil(sr * (lead + steps * stepDur + TAIL)), sr);
    const eng = new Engine(ctx, buffers, { full, raw: !!only });
    if (only) p = { ...p, order: [only] };
    eng.sync(p);
    for (let s = 0; s < steps; s++) {
        const swing = s % 2 === 1 ? p.swing * stepDur : 0;
        eng.playStep(p, s, lead + s * stepDur + swing);
    }
    // The lead is for faders to get into place. The master's compressor looks 6 ms ahead,
    // so its sound comes that much later; without this the mix and the tracks are apart.
    return encodeWav(await ctx.startRendering(), 24, Math.round((lead + (only ? 0 : 0.006)) * sr));
}

/**
 * One track on its own, as it leaves its instrument (no mixer, no sends, no
 * master): the input to its VST3 effects. Renders `loops` loops at `rate`.
 */
export async function renderTrack(p, trackId, buffers, rate, loops, tail = 0) {
    const src = p.tracks[trackId];
    if (!src) return null;
    const stepDur = 60 / p.bpm / 4, steps = loopSteps(p) * loops;
    // A whole number of frames per loop, the same count plugins.js cuts at.
    const frames = Math.round(loopSteps(p) * stepDur * rate) * loops + tail;
    const ctx = new OfflineAudioContext(2, frames, rate);
    const eng = new Engine(ctx, buffers, { raw: true });
    const tr = JSON.parse(JSON.stringify(src));
    tr.mute = false; tr.solo = false; tr.loop = null; tr.fx = [];
    tr.mix = { vol: Math.sqrt(1 / 1.2), pan: 0, delay: 0, verb: 0 };   // unity through the channel
    const one = { ...p, tracks: { [tr.id]: tr }, order: [tr.id] };
    eng.sync(one);
    for (let s = 0; s < steps; s++) {
        const swing = s % 2 === 1 ? p.swing * stepDur : 0;
        eng.playStep(one, s, s * stepDur + swing);
    }
    return ctx.startRendering();
}

export function encodeWav(buf, bits = 16, from = 0) {
    const ch = buf.numberOfChannels, n = buf.length - from, sr = buf.sampleRate, by = bits / 8, top = 2 ** (bits - 1);
    const out = new Uint8Array(44 + n * ch * by), data = new DataView(out.buffer);
    const w = (o, s) => { for (let i = 0; i < s.length; i++) data.setUint8(o + i, s.charCodeAt(i)); };
    w(0, 'RIFF'); data.setUint32(4, 36 + n * ch * by, true); w(8, 'WAVE');
    w(12, 'fmt '); data.setUint32(16, 16, true); data.setUint16(20, 1, true); data.setUint16(22, ch, true);
    data.setUint32(24, sr, true); data.setUint32(28, sr * ch * by, true); data.setUint16(32, ch * by, true); data.setUint16(34, bits, true);
    w(36, 'data'); data.setUint32(40, n * ch * by, true);
    for (let c = 0; c < ch; c++) {
        const d = buf.getChannelData(c);
        for (let i = 0, o = 44 + c * by; i < n; i++, o += ch * by) {
            const v = Math.max(-top, Math.min(top - 1, Math.round(d[i + from] * top)));
            for (let k = 0; k < by; k++) out[o + k] = v >> (8 * k);
        }
    }
    return new Blob([out], { type: 'audio/wav' });
}

/** Changes the sample rate with a windowed sinc; both rates share a large divisor (43200 and 48000). */
export function resample(x, from, to) {
    const gcd = (a, b) => (b ? gcd(b, a % b) : a), g = gcd(from, to), L = to / g, M = from / g, half = 24;
    const cut = Math.min(1, to / from) * 0.98, bank = [];
    for (let k = 0; k < L; k++) {
        const h = new Float32Array(half * 2);
        let sum = 0;
        for (let i = 0; i < half * 2; i++) {
            const d = i - half + 1 - k / L, u = d / half, a = Math.PI * d * cut;
            sum += h[i] = Math.abs(u) >= 1 ? 0 : (a ? Math.sin(a) / a : 1) * (0.42 + 0.5 * Math.cos(Math.PI * u) + 0.08 * Math.cos(2 * Math.PI * u));
        }
        for (let i = 0; i < h.length; i++) h[i] /= sum;
        bank.push(h);
    }
    const n = Math.floor(x.length * L / M), y = new Float32Array(n);
    for (let i = 0; i < n; i++) {
        const q = i * M, at = Math.floor(q / L), h = bank[q % L], first = at - half + 1;
        let v = 0;
        for (let j = Math.max(0, -first), end = Math.min(half * 2, x.length - first); j < end; j++) v += x[first + j] * h[j];
        y[i] = v;
    }
    return y;
}

/** Several files as one .zip, stored as they are. files: [[name, Blob]] */
export async function zip(files) {
    const T = new Uint32Array(256).map((_, i) => { for (let k = 0; k < 8; k++) i = i & 1 ? 0xEDB88320 ^ (i >>> 1) : i >>> 1; return i; });
    const parts = [], dir = [];
    let at = 0, dirLen = 0;
    for (const [name, blob] of files) {
        const d = new Uint8Array(await blob.arrayBuffer()), nm = new TextEncoder().encode(name);
        let crc = ~0;
        for (let i = 0; i < d.length; i++) crc = T[(crc ^ d[i]) & 255] ^ (crc >>> 8);
        const head = (central) => {
            const b = new DataView(new ArrayBuffer(central ? 46 : 30)), o = central ? 2 : 0;
            b.setUint32(0, central ? 0x02014b50 : 0x04034b50, true);
            if (central) b.setUint16(4, 20, true);
            b.setUint16(4 + o, 20, true); b.setUint16(6 + o, 0x800, true);       // names are UTF-8
            b.setUint16(12 + o, 0x5a21, true);                                   // a fixed date: 2025-01-01
            b.setUint32(14 + o, ~crc >>> 0, true); b.setUint32(18 + o, d.length, true); b.setUint32(22 + o, d.length, true); b.setUint16(26 + o, nm.length, true);
            if (central) b.setUint32(42, at, true);
            return b.buffer;
        };
        parts.push(head(false), nm, blob);
        dir.push(head(true), nm);
        at += 30 + nm.length + d.length;
        dirLen += 46 + nm.length;
    }
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
    end.setUint32(12, dirLen, true); end.setUint32(16, at, true);
    return new Blob([...parts, ...dir, end.buffer], { type: 'application/zip' });
}

export { STEPS_PER_BAR };
