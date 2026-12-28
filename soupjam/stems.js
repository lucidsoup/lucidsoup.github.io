/* SoupJam stems: a song (or stem files) → Sampler tracks that play in time.

   The person picks a section by bars. A single song goes through the splitter
   (stems-worker.js); several files are taken as stems that are split already.
   Every stem is cut at the same place, brought to the jam's tempo together, and
   keeps its loudness next to the others, so all of them at once is the song. */

import { makeTrack, cleanText, MAX_TRACKS, STEPS_PER_BAR, loopSteps } from './state.js?v=3';

const $ = s => document.querySelector(s);
export const STEMS = [['Drums', 0], ['Bass', 1], ['Vocals', 3], ['Other', 2]];   // name, place in the model's answer
const MAX_SECONDS = 20;              // what a shared sample may last (main.js)
const RATE = 44100, OUT_RATE = 32000;
const MAX_FILE = 300 * 1024 * 1024;
const PAD = 0.75;                    // seconds around the section that the splitter hears too

// ---- sound arithmetic (no page needed, so the tests can run it) ----------------------

/** How much louder each 10 ms gets: the hits of a song. */
export function hits(x, sr) {
    const hop = Math.round(sr / 100), n = Math.floor(x.length / hop), out = new Float32Array(n);
    let low = 0, before = 0, beforeLow = 0;
    for (let i = 0; i < n; i++) {
        let e = 0, el = 0;
        for (let k = i * hop, end = k + hop; k < end; k++) { low += 0.03 * (x[k] - low); e += x[k] * x[k]; el += low * low; }
        const a = Math.log1p(1000 * e / hop), b = Math.log1p(4000 * el / hop);
        out[i] = Math.max(0, a - before) + Math.max(0, b - beforeLow);
        before = a;
        beforeLow = b;
    }
    let mean = 0;
    for (const v of out) mean += v / (n || 1);
    for (let i = 0; i < n; i++) out[i] -= mean;
    return out;
}

/** { bpm, first } — the tempo, and the time of a beat. */
export function findTempo(x, sr) {
    const h = hits(x, sr), at = t => { const i = Math.floor(t), f = t - i; return i >= 0 && i + 1 < h.length ? h[i] * (1 - f) + h[i + 1] * f : 0; };
    const match = (bpm, far) => {
        const lag = 6000 / bpm;
        let s = 0, n = 0;
        for (let m = 1; m <= far; m++) {
            const d = m * lag, end = h.length - d - 1;
            if (end < 200) break;
            for (let i = 0; i < end; i += 1) s += h[i] * at(i + d);
            n += end;
        }
        return n ? s / n : 0;
    };
    let best = 120, top = -Infinity;
    for (let b = 70; b < 180; b += 0.5) {
        const v = match(b, 4) * Math.exp(-0.5 * (Math.log2(b / 118) / 0.7) ** 2);   // of two tempos that both fit, the usual one
        if (v > top) { top = v; best = b; }
    }
    for (const [span, step, far] of [[0.6, 0.1, 16], [0.12, 0.02, 48]]) {           // far beats tell close tempos apart
        const mid = best;
        top = -Infinity;
        for (let b = mid - span; b <= mid + span + 1e-9; b += step) { let v = 0; for (const m of [far >> 1, far]) { const d = m * 6000 / b; let s = 0, n = h.length - d - 1; if (n < 200) continue; for (let i = 0; i < n; i++) s += h[i] * at(i + d); v += s / n; } if (v > top) { top = v; best = b; } }
    }
    if (Math.abs(best - Math.round(best)) < 0.06) best = Math.round(best);
    const beat = 6000 / best;
    let first = 0;
    top = -Infinity;
    for (let p = 0; p < beat; p++) { let s = 0; for (let t = p; t < h.length; t += beat) s += at(t); if (s > top) { top = s; first = p; } }
    return { bpm: +best.toFixed(2), first: first / 100 };
}

/**
 * Longer or shorter without a change of pitch (WSOLA). All parts move by the same
 * steps, chosen on their sum, so they stay together to the sample.
 */
export function stretch(parts, len) {
    const n = parts[0].length;
    if (len === n) return parts.map(p => p.slice());
    const W = 2048, H = W / 2, SEEK = 600, sum = new Float32Array(n);
    for (const p of parts) for (let i = 0; i < n; i++) sum[i] += p[i];
    const out = parts.map(() => new Float32Array(len)), weight = new Float32Array(len), win = new Float32Array(W);
    for (let i = 0; i < W; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * (i + 0.5) / W);
    let prev = 0;
    for (let o = 0; o < len; o += H) {
        const want = Math.round(o * n / len);
        let from = want;
        if (o) {
            // The place near `want` that carries on best from where the last piece left off.
            const next = prev + H;
            let top = -Infinity;
            for (let d = -SEEK; d <= SEEK; d += 4) {
                const c = want + d;
                if (c < 0 || c + H > n || next + H > n) continue;
                let xy = 0, yy = 1e-6;
                for (let i = 0; i < H; i += 4) { const y = sum[c + i]; xy += sum[next + i] * y; yy += y * y; }
                const v = xy / Math.sqrt(yy);
                if (v > top) { top = v; from = c; }
            }
        }
        for (let i = 0; i < W && o + i < len; i++) {
            const w = o === 0 && i < H ? 1 : win[i], k = from + i;
            weight[o + i] += w;
            if (k < n) for (let p = 0; p < parts.length; p++) out[p][o + i] += w * parts[p][k];
        }
        prev = from;
    }
    for (const x of out) for (let i = 0; i < len; i++) x[i] /= weight[i] || 1;
    return out;
}

export const loudness = x => { let s = 0; for (const v of x) s += v * v; return Math.sqrt(s / (x.length || 1)); };

/** The notes that play a sample of `bars` bars all through a loop of `steps` steps. */
export function loopNotes(bars, steps) {
    const notes = {}, every = bars * STEPS_PER_BAR;
    for (let s = 0; s < steps; s += every) notes['12:' + s] = { l: Math.min(64, every), v: 1 };
    return notes;
}

// ---- the dialog -----------------------------------------------------------------------

export class Stems {
    /** @param {object} app  audio() → { ctx, out }, project, op(o), addRec(rec), newSid(), toast(msg), select(id) */
    constructor(app) {
        this.app = app;
        this.files = [];            // [{ name, buf }]
        this.bpm = 120;
        this.first = 0;
        this.start = 0;
        this.worker = null;
        this.busy = null;           // rejects the split that runs
        this.seq = 0;
        $('#st-file').addEventListener('change', e => { const f = [...e.target.files]; e.target.value = ''; if (f.length) this.load(f); });
        $('#st-close').addEventListener('click', () => this.close());
        $('#st-go').addEventListener('click', () => this.go());
        $('#st-play').addEventListener('click', () => (this.src ? this.quiet() : this.play()));
        $('#st-bpm').addEventListener('change', e => { this.bpm = Math.min(220, Math.max(40, +e.target.value || this.bpm)); this.show(); });
        $('#st-half').addEventListener('click', () => { if (this.bpm / 2 >= 40) { this.bpm /= 2; this.show(); } });
        $('#st-double').addEventListener('click', () => { if (this.bpm * 2 <= 220) { this.bpm *= 2; this.show(); } });
        $('#st-bars').addEventListener('change', () => this.show());
        $('#st-tempo').addEventListener('change', () => this.show());
        const wave = $('#st-wave');
        const seek = e => { const r = wave.getBoundingClientRect(); this.seek((e.clientX - r.left) / r.width * this.length()); };
        wave.addEventListener('pointerdown', e => { if (!this.files.length || this.busy) return; wave.setPointerCapture(e.pointerId); seek(e); });
        wave.addEventListener('pointermove', e => { if (wave.hasPointerCapture(e.pointerId)) seek(e); });
        wave.addEventListener('keydown', e => {
            const by = { ArrowLeft: -1, ArrowRight: 1, PageUp: -16, PageDown: 16 }[e.key];
            if (!by || !this.files.length || this.busy) return;
            e.preventDefault();
            this.seek(this.start + by * 60 / this.bpm);
        });
        const dlg = $('#stem-dlg');
        dlg.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); this.close(); } });
        dlg.addEventListener('dragover', e => e.preventDefault());
        dlg.addEventListener('drop', e => { e.preventDefault(); if (!this.busy && e.dataTransfer.files.length) this.load([...e.dataTransfer.files]); });
    }

    open() {
        $('#stem-dlg').hidden = false;
        this.show();
        $('#st-file').focus();
    }

    close() {
        this.quiet();
        this.seq++;
        if (this.busy) { this.busy(new Error('')); this.worker.terminate(); this.worker = null; this.busy = null; }
        this.files = [];            // a decoded song is big: let it go
        this.peaks = null;
        this.say('');
        $('#stem-dlg').hidden = true;
    }

    say(text, part) {
        $('#st-say').textContent = text;
        const bar = $('#st-bar');
        bar.hidden = part === undefined;
        if (part !== undefined) bar.value = part;
    }

    length() { return this.files.length ? Math.max(...this.files.map(f => f.buf.duration)) : 0; }
    get bars() { return +$('#st-bars').value; }
    get seconds() { return this.bars * 240 / this.bpm; }
    get follow() { return $('#st-tempo').value === 'jam'; }

    /** Seconds in the jam: what the finished samples last. */
    get target() { return this.follow ? this.bars * 240 / this.app.project.bpm : this.bars * 240 / this.jamBpm; }
    get jamBpm() { return Math.min(200, Math.max(50, Math.round(this.bpm))); }

    async load(files) {
        this.quiet();
        const me = ++this.seq, { ctx } = this.app.audio();
        files = files.slice(0, 8);
        if (files.some(f => f.size > MAX_FILE)) return this.say('That file is too big (300 MB at most).');
        this.files = [];
        this.show();
        this.say('Reading…');
        const got = [];
        for (const f of files) {
            try { got.push({ name: cleanText(f.name.replace(/\.[^.]+$/, ''), 40) || 'Stem', buf: await ctx.decodeAudioData(await f.arrayBuffer()) }); } catch (e) { if (me === this.seq) this.say('Could not read ' + cleanText(f.name, 60) + '. Try MP3, WAV, FLAC or M4A.'); return; }
            if (me !== this.seq) return;
        }
        this.files = got;
        const len = this.length();
        if (len < 1) { this.files = []; this.show(); return this.say('That is too short.'); }
        // One mono sum for the picture and the tempo.
        const sr = got[0].buf.sampleRate, sum = new Float32Array(Math.ceil(len * sr));
        for (const { buf } of got) for (let c = 0; c < buf.numberOfChannels; c++) { const d = buf.getChannelData(c); for (let i = 0; i < d.length; i++) sum[i] += d[i]; }
        const cols = 1000, per = sum.length / cols;
        this.peaks = new Float32Array(cols);
        let top = 1e-6;
        for (let i = 0; i < cols; i++) { let p = 0; for (let k = Math.floor(i * per), end = Math.min(sum.length, k + per); k < end; k += 3) p = Math.max(p, Math.abs(sum[k])); this.peaks[i] = p; top = Math.max(top, p); }
        for (let i = 0; i < cols; i++) this.peaks[i] /= top;
        this.say('Finding the tempo…');
        await new Promise(r => setTimeout(r, 30));        // lets the text appear
        const mid = Math.max(0, sum.length / 2 - 45 * sr) | 0, t = findTempo(sum.subarray(mid, mid + 90 * sr), sr);
        if (me !== this.seq) return;
        this.bpm = t.bpm;
        this.first = (t.first + mid / sr) % (60 / t.bpm);
        for (const o of $('#st-bars').options) o.disabled = false;
        for (const b of [8, 4, 2, 1]) { $('#st-bars').value = String(b); if (this.seconds <= Math.min(MAX_SECONDS, len) && this.target <= MAX_SECONDS && b <= 4) break; }
        this.seek(got.length > 1 ? 0 : len / 3);
        this.say('');
    }

    /** Moves the section to the beat nearest to t. */
    seek(t) {
        const beat = 60 / this.bpm;
        t = this.first + Math.round((t - this.first) / beat) * beat;
        while (t > 0 && t + this.seconds > this.length() + 0.05) t -= beat;
        this.start = Math.max(0, t);
        this.show();
        if (this.src) this.play();
    }

    play() {
        this.quiet();
        if (!this.files.length) return;
        const { ctx, out } = this.app.audio(), g = ctx.createGain();
        g.gain.value = 0.8 / Math.sqrt(this.files.length);
        g.connect(out);
        const at = ctx.currentTime + 0.03;
        this.src = this.files.map(({ buf }) => {
            const s = ctx.createBufferSource();
            s.buffer = buf;
            s.loop = true;
            s.loopStart = Math.min(this.start, buf.duration);
            s.loopEnd = Math.min(this.start + this.seconds, buf.duration);
            s.connect(g);
            s.start(at, this.start);
            return s;
        });
        this.srcOut = g;
        $('#st-play').textContent = '■ Stop';
    }

    quiet() {
        if (this.src) { for (const s of this.src) { try { s.stop(); } catch (e) { /* */ } } this.srcOut.disconnect(); this.src = null; }
        $('#st-play').textContent = '▶ Hear it';
    }

    show() {
        const have = this.files.length > 0, busy = !!this.busy, many = this.files.length > 1, p = this.app.project;
        $('#st-pick').hidden = busy;
        $('#st-name').textContent = !have ? '' : many ? this.files.length + ' stem files: ' + this.files.map(f => f.name).join(', ') : this.files[0].name;
        $('#st-edit').hidden = !have;
        $('#st-parts').hidden = !have || many;
        $('#st-bpm').value = +this.bpm.toFixed(2);
        for (const o of $('#st-tempo').options) o.textContent = o.value === 'jam' ? 'Fit the song to the jam (' + p.bpm + ')' : 'Set the jam to ' + this.jamBpm;
        for (const x of document.querySelectorAll('#st-edit input, #st-edit select, #st-edit button')) x.disabled = busy;
        const fits = have && this.seconds <= MAX_SECONDS + 0.01 && this.target <= MAX_SECONDS + 0.01 && this.start + this.seconds <= this.length() + 0.2;
        $('#st-note').textContent = !have ? '' : fits ? this.seconds.toFixed(1) + ' seconds, from ' + Math.floor(this.start / 60) + ':' + String(Math.floor(this.start % 60)).padStart(2, '0')
            : this.start + this.seconds > this.length() + 0.2 ? 'The song is not that long. Choose fewer bars.' : 'That is more than ' + MAX_SECONDS + ' seconds. Choose fewer bars.';
        $('#st-go').hidden = !have;
        $('#st-go').disabled = !fits || busy;
        $('#st-go').textContent = many ? 'Add these stems' : 'Split into stems';
        $('#st-close').textContent = busy ? 'Cancel' : 'Close';
        this.draw();
    }

    draw() {
        const c = $('#st-wave');
        if (!this.peaks || c.offsetParent === null) return;
        const w = c.width = Math.round(c.clientWidth * devicePixelRatio), h = c.height = Math.round(c.clientHeight * devicePixelRatio), g = c.getContext('2d'), len = this.length();
        const a = this.start / len * w, b = (this.start + this.seconds) / len * w;
        g.fillStyle = 'rgba(138, 92, 246, .35)';
        g.fillRect(a, 0, Math.max(3, b - a), h);
        for (let x = 0; x < w; x++) {
            const v = this.peaks[Math.floor(x / w * this.peaks.length)] * h * 0.46;
            g.fillStyle = x >= a && x <= b ? '#7EF0DF' : '#7c6b9c';
            g.fillRect(x, h / 2 - v, 1, Math.max(1, 2 * v));
        }
        c.setAttribute('aria-valuetext', 'Section starts at ' + this.start.toFixed(1) + ' seconds');
    }

    /** A piece of a decoded file as stereo at 44.1 kHz. Before the start and after the end is silence. */
    async cut(buf, from, secs) {
        const off = new OfflineAudioContext(2, Math.round(secs * RATE), RATE), s = off.createBufferSource();
        s.buffer = buf;
        s.connect(off.destination);
        if (from < 0) s.start(-from); else if (from < buf.duration) s.start(0, from);
        const r = await off.startRendering();
        return [r.getChannelData(0), r.getChannelData(1)];
    }

    split(l, r) {
        clearTimeout(this.idle);
        if (!this.worker) this.worker = new Worker('./stems-worker.js?v=1', { type: 'module' });
        const w = this.worker;
        return new Promise((done, fail) => {
            this.busy = fail;
            this.show();
            this.say('Starting the splitter…');
            w.onerror = () => { this.worker = null; fail(new Error('This browser cannot run the splitter. Try Chrome or Edge, or the SoupJam app.')); };
            w.onmessage = e => {
                const m = e.data;
                if (m.t === 'download') this.say('Downloading the splitter, this one time: ' + Math.round(m.got / 1e6) + ' of ' + Math.round(m.total / 1e6) + ' MB', m.got / m.total);
                else if (m.t === 'load') this.say(m.gpu ? 'Getting the splitter ready. This takes up to a minute the first time.' : 'Getting the splitter ready. No usable graphics card here, so this takes a few minutes. You can keep jamming.', 0);
                else if (m.t === 'piece') this.say('Splitting: part ' + (m.i + 1) + ' of ' + m.count, (m.i + 0.5) / m.count);
                else if (m.t === 'done') done(m.stems);
                else if (m.t === 'error') fail(new Error(m.text));
            };
            w.postMessage({ l, r }, [l.buffer, r.buffer]);
        });
    }

    async go() {
        const many = this.files.length > 1, me = this.seq, song = this.files[0].name;
        const want = many ? this.files.map((f, i) => [f.name, i]) : STEMS.filter(([n]) => $('#st-' + n.toLowerCase()).checked);
        const free = MAX_TRACKS - this.app.project.order.length;
        if (!want.length) return this.say('Choose at least one stem.');
        if (want.length > free) return this.say('A jam has ' + MAX_TRACKS + ' tracks at most, and ' + (free ? 'only ' + free + (free === 1 ? ' is' : ' are') : 'none are') + ' free. Delete some, or choose fewer stems.');
        $('#st-go').disabled = true;            // a double click must not add everything twice
        this.quiet();
        const { bars, start, seconds } = this, follow = this.follow, jamBpm = this.jamBpm;
        try {
            const mono = ([l, r]) => { const x = new Float32Array(l.length); for (let i = 0; i < x.length; i++) x[i] = (l[i] + r[i]) / 2; return x; };
            let parts;
            if (many) parts = await Promise.all(this.files.map(async f => mono(await this.cut(f.buf, start, seconds))));
            else {
                const [l, r] = await this.cut(this.files[0].buf, start - PAD, seconds + 2 * PAD);
                const all = await this.split(l, r), a = Math.round(PAD * RATE), n = Math.round(seconds * RATE);
                parts = want.map(([, i]) => mono(all[i]).subarray(a, a + n));
            }
            if (me !== this.seq) return;
            this.say('Fitting it to the jam…');
            await new Promise(r => setTimeout(r, 30));
            if (!follow) this.app.op({ t: 'set', path: 'bpm', v: jamBpm });
            const len = Math.round(bars * 240 / this.app.project.bpm * RATE);
            if (len / RATE > MAX_SECONDS + 0.01) throw new Error('At this tempo that is more than ' + MAX_SECONDS + ' seconds. Choose fewer bars.');
            parts = stretch(parts, len);
            // One gain for all, so they are as loud next to each other as in the song.
            const loud = parts.map(loudness), most = Math.max(...loud);
            if (most < 1e-4) throw new Error('That part of the song is silent.');
            let peak = 0;
            for (const x of parts) for (const v of x) peak = Math.max(peak, Math.abs(v));
            const empty = [], added = [];
            if (this.app.project.bars < bars) this.app.op({ t: 'set', path: 'bars', v: bars });
            for (let i = 0; i < parts.length; i++) {
                if (loud[i] < most * 0.01) { empty.push(want[i][0]); continue; }       // 40 dB below: nothing is there
                const rec = await this.record(parts[i], 0.89 / peak, many ? want[i][0] : want[i][0] + ' ' + song);
                const t = makeTrack('sampler', want[i][0], null, this.app.project.order.length);
                t.sample = { sid: rec.sid, name: rec.name };
                t.mix.verb = 0;                     // the song has its own room
                t.notes = loopNotes(bars, loopSteps(this.app.project));
                this.app.addRec(rec);
                this.app.op({ t: 'add', track: t });
                added.push(t);
            }
            this.busy = null;
            this.close();
            // Ready for the next song for a while; then its gigabyte of memory goes back.
            clearTimeout(this.idle);
            this.idle = setTimeout(() => { if (!this.busy && this.worker) { this.worker.terminate(); this.worker = null; } }, 300000);
            if (added.length) this.app.select(added[0].id);
            this.app.toast(added.length + (added.length === 1 ? ' stem' : ' stems') + ' in the jam' + (empty.length ? '. Nothing to hear in: ' + empty.join(', ') : ''));
        } catch (e) {
            if (me !== this.seq) return;
            this.busy = null;
            this.show();
            this.say(String(e.message || e));
        }
    }

    /** 44.1 kHz mono → a shared sample. */
    async record(x, gain, name) {
        const n = Math.round(x.length / RATE * OUT_RATE), off = new OfflineAudioContext(1, n, OUT_RATE), b = off.createBuffer(1, x.length, RATE), s = off.createBufferSource();
        b.copyToChannel(x, 0);
        s.buffer = b;
        s.connect(off.destination);
        s.start();
        const d = (await off.startRendering()).getChannelData(0), pcm = new Int16Array(n), fade = 96;    // 3 ms: no click where the loop meets itself
        for (let i = 0; i < n; i++) pcm[i] = Math.max(-32767, Math.min(32767, Math.round(d[i] * gain * Math.min(1, (i + 1) / fade, (n - i) / fade) * 32767)));
        return { sid: this.app.newSid(), name: cleanText(name, 24).toUpperCase(), sr: OUT_RATE, pcm: pcm.buffer };
    }
}
