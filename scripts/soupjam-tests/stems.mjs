// Stems: tempo finding, stretching without a pitch change, notes and slices.
import assert from 'node:assert/strict';
const root = process.argv[2];
globalThis.document = { querySelector: () => null };
const { findTempo, stretch, loudness, loopNotes } = await import(root + '/stems.js');
const { applyOp, newProject, makeTrack } = await import(root + '/state.js?v=6');
let pass = 0; const ok = (c, m) => { assert.ok(c, m); pass++; console.log('  ok ' + m); };
const sr = 44100;

function beat(bpm, secs, late) {
    const x = new Float32Array(secs * sr), step = 60 / bpm;
    let seed = 7;
    for (let b = 0; late + b * step < secs; b++) {
        const kick = Math.round((late + b * step) * sr), hat = Math.round((late + (b + 0.5) * step) * sr);
        for (let i = 0; i < 8000 && kick + i < x.length; i++) x[kick + i] += 0.8 * Math.sin(2 * Math.PI * 55 * i / sr) * Math.exp(-i / 2200);
        for (let i = 0; i < 1500 && hat + i < x.length; i++) { seed = (seed * 16807) % 2147483647; x[hat + i] += 0.2 * (seed / 1073741823 - 1) * Math.exp(-i / 300); }
    }
    return x;
}
for (const [bpm, late] of [[126, 0.2], [93.5, 0.31], [174, 0.1], [140, 0]]) {
    const t = findTempo(beat(bpm, 60, late), sr), want = bpm > 170 ? [bpm, bpm / 2] : [bpm];
    const hit = want.find(w => Math.abs(t.bpm - w) < 0.06);
    ok(hit, bpm + ' BPM is found (' + t.bpm + ')');
    const off = Math.abs(((t.first - late) / (60 / bpm) + 0.5) % 1 - 0.5) * 60 / bpm;
    ok(off < 0.025, '  and its beat, ' + Math.round(off * 1000) + ' ms off');
}

const n = 4 * sr, tone = Float32Array.from({ length: n }, (_, i) => 0.5 * Math.sin(2 * Math.PI * 440 * i / sr)), half = tone.map(v => v * 0.25);
const pitch = x => { let c = 0; for (let i = 5001; i < x.length - 5000; i++) if (x[i - 1] < 0 && x[i] >= 0) c++; return c / ((x.length - 10001) / sr); };
for (const k of [0.8, 1.13, 1.5]) {
    const len = Math.round(n * k), [a, b] = stretch([tone, half], len);
    ok(a.length === len && Math.abs(pitch(a) - 440) < 3, 'times ' + k + ': the length changes and the pitch does not (' + pitch(a).toFixed(1) + ' Hz)');
    ok(Math.abs(loudness(a) / loudness(tone) - 1) < 0.05, '  as loud as before');
    ok(a.every((v, i) => Math.abs(v * 0.25 - b[i]) < 1e-5), '  and the parts stay together');
}
{
    const src = beat(120, 8, 0), out = stretch([src], Math.round(src.length * 120 / 126))[0], t = [];
    for (let b = 1; b < 15; b++) { const c = Math.round(b * 60 / 126 * sr); let top = 0, at = 0; for (let i = c - 2000; i < c + 3000; i++) { const v = Math.abs(out[i]); if (v > top) { top = v; at = i; } } t.push((at - c) / sr); }
    ok(Math.max(...t) - Math.min(...t) < 0.02, 'stretched hits land on the new beat, within ' + Math.round((Math.max(...t) - Math.min(...t)) * 1000) + ' ms');
}
ok(Object.keys(loopNotes(2, 64)).join() === '12:0,12:32', 'two bars play twice in a loop of four');
ok(loopNotes(8, 128)['12:0'].l === 64, 'a note is never longer than the song allows');

const p = newProject(), s = makeTrack('sampler', 'Drums', 'tstem', 0);
s.notes = loopNotes(2, 32);
applyOp(p, { t: 'add', track: s });
ok(p.tracks.tstem.p.chop === 'off' && p.tracks.tstem.notes['12:0'], 'a stem track arrives with its note, unchopped');
ok(applyOp(p, { t: 'set', path: 'tr.tstem.p.chop', v: '16' }) && p.tracks.tstem.p.chop === '16', 'chop can be set');
ok(!applyOp(p, { t: 'set', path: 'tr.tstem.p.chop', v: '5' }), 'but not to something odd');
console.log(pass + ' passed');
