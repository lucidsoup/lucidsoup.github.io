// Engine loop playback with a stand-in AudioContext: rendered plug-in loops start,
// restart and stop at the right times, and a stale loop is not played.
import assert from 'node:assert/strict';
const repo = process.argv[2];
let pass = 0; const ok = (c, m) => { assert.ok(c, m); pass++; console.log('  ok ' + m); };
const starts = [], stops = [];
const param = () => ({ value: 0, setTargetAtTime() {}, setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {}, cancelScheduledValues() {} });
function node(kind) {
    return new Proxy({ kind }, {
        get(t, k) {
            if (k in t) return t[k];
            if (k === 'connect') return x => x;
            if (k === 'disconnect') return () => {};
            if (k === 'start') return (when, off) => starts.push({ kind, when, off, buf: t.buffer });
            if (k === 'stop') return when => stops.push({ kind, when, buf: t.buffer });
            if (k === 'getFloatTimeDomainData') return () => {};
            t[k] = param();
            return t[k];
        },
        set(t, k, v) { t[k] = v; return true; },
    });
}
const ctx = new Proxy({ currentTime: 0, sampleRate: 48000, destination: node('dest') }, {
    get(t, k) {
        if (k in t) return t[k];
        if (k === 'createBuffer') return (ch, len, sr) => ({ numberOfChannels: ch, length: len, sampleRate: sr, duration: len / sr, getChannelData: () => new Float32Array(len) });
        if (typeof k === 'string' && k.startsWith('create')) return () => node(k.slice(6));
        return undefined;
    },
});
const S = await import(repo + '/soupjam/state.js');
const { Engine, A4 } = await import(repo + '/soupjam/audio.js?v=4');
ok(A4 === 432, 'concert pitch is A4 = 432');
const buffers = new Map();
const loopBuf = { duration: 2, length: 86400, sampleRate: 43200, numberOfChannels: 2 };
buffers.set('sloop1', loopBuf);
const p = S.newProject();
p.bpm = 120; p.bars = 1; p.swing = 0;
for (const id of [...p.order]) S.applyOp(p, { t: 'del', id });
const t = S.makeTrack('plugin', 'Tone', 'ttone', 0);
S.applyOp(p, { t: 'add', track: t });
S.applyOp(p, { t: 'plug', id: 'ttone', slot: 'inst', pl: { id: 'clap:x', name: 'X', params: [] }, by: 'me' });
const eng = new Engine(ctx, buffers);
eng.sync(p);
const loopStarts = () => starts.filter(s => s.buf === loopBuf);
eng.playStep(p, 0, 1.0);
ok(loopStarts().length === 0, 'no loop yet: a plug-in track is silent');
S.applyOp(p, { t: 'loop', id: 'ttone', loop: { sid: 'sloop1', bpm: 120, bars: 1, swing: 0 } });
eng.playStep(p, 0, 2.0);
ok(loopStarts().length === 1 && loopStarts()[0].when === 2.0 && loopStarts()[0].off === 0, 'the loop starts on step 0');
for (let s = 1; s < 16; s++) eng.playStep(p, s, 2.0 + s * 0.125);
ok(loopStarts().length === 1, 'and plays on without restarting');
eng.playStep(p, 16, 4.0);
ok(loopStarts().length === 2 && loopStarts()[1].when === 4.0, 'it starts again at the top of the loop');
eng.stopLoops(4.1);
eng.playStep(p, 21, 4.625);
ok(loopStarts().length === 2, 'mid-loop on an odd step: waits');
eng.playStep(p, 22, 4.75);
ok(loopStarts().length === 3 && Math.abs(loopStarts()[2].off - 6 * 0.125) < 1e-9, 'mid-loop on an even step: joins in at the right place');
S.applyOp(p, { t: 'set', path: 'bpm', v: 121 });
eng.sync(p);
let n = loopStarts().length;
const st0 = stops.length;
eng.playStep(p, 32, 6.0);
ok(loopStarts().length === n, 'after a tempo change the old loop is not played');
ok(stops.length > st0, 'and the one that was playing ends');
S.applyOp(p, { t: 'set', path: 'bpm', v: 120 });
S.applyOp(p, { t: 'set', path: 'tr.ttone.mute', v: true });
eng.sync(p);
// A new render replaces the loop in place; until it is here the old one goes on.
S.applyOp(p, { t: 'set', path: 'tr.ttone.mute', v: false });
eng.playStep(p, 32, 6.0);
const old = stops.length;
S.applyOp(p, { t: 'loop', id: 'ttone', loop: { sid: 'sloop2', bpm: 120, bars: 1, swing: 0 } });
eng.playStep(p, 34, 6.25);
ok(stops.length === old, 'while a new render is on its way the old loop plays on');
const loopBuf2 = { ...loopBuf };
buffers.set('sloop2', loopBuf2);
eng.playStep(p, 36, 6.5);
const sw = starts.filter(x => x.buf === loopBuf2);
ok(stops.length > old && sw.length === 1 && Math.abs(sw[0].off - 0.5) < 1e-9, 'then the new one takes over at the same place');
n = loopStarts().length;
S.applyOp(p, { t: 'set', path: 'tr.ttone.mute', v: true });
eng.sync(p);
const st = stops.length;
eng.playStep(p, 34, 7.0);
ok(stops.length > st && loopStarts().length === n, 'muting stops the loop');
// A built-in synth with an effect plays dry until its render arrives, then the loop instead.
const syn = S.makeTrack('synth', 'Bass', 'tsyn', 1);
syn.notes['0:0'] = { l: 1, v: 1 };
S.applyOp(p, { t: 'add', track: syn });
S.applyOp(p, { t: 'plug', id: 'tsyn', slot: 0, pl: { id: 'clap:fx', name: 'FX', params: [] }, by: 'me' });
eng.sync(p);
const osc0 = starts.filter(s => s.kind === 'Oscillator').length;
eng.playStep(p, 0, 8.0);
ok(starts.filter(s => s.kind === 'Oscillator').length > osc0, 'with no render yet, the synth plays dry');
S.applyOp(p, { t: 'loop', id: 'tsyn', loop: { sid: 'sloop1', bpm: 120, bars: 1, swing: 0 } });
const osc1 = starts.filter(s => s.kind === 'Oscillator').length;
eng.playStep(p, 16, 10.0);
ok(starts.filter(s => s.kind === 'Oscillator').length === osc1 && loopStarts().length > n, 'with its render, the processed loop plays instead');
console.log(pass + ' passed');
