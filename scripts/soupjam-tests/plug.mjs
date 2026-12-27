// plugins.js against the real helper: a VST3/CLAP instrument loop at A4 = 432, and an effect after it.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
const repo = process.argv[2];
const PORT = 7796, TOKEN = 'b'.repeat(48), BASE = 'http://127.0.0.1:' + PORT;
let pass = 0; const ok = (c, m) => { assert.ok(c, m); pass++; console.log('  ok ' + m); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const host = spawn(repo + '/pluginhost/pluginhost', ['--token', TOKEN, '--site', repo, '--port', String(PORT), '--no-open', '--scan', repo + '/pluginhost/test'], { stdio: ['ignore', 'pipe', 'pipe'] });
let log = ''; host.stdout.on('data', d => { log += d; }); host.stderr.on('data', d => { log += d; });
try {
    for (let i = 0; i < 50 && !log.includes('127.0.0.1:' + PORT); i++) await sleep(100);
    globalThis.location = { hostname: '127.0.0.1' };
    globalThis.document = { querySelector: () => ({ getAttribute: () => TOKEN }) };
    const realFetch = globalThis.fetch;
    globalThis.fetch = (p, o) => realFetch(BASE + p, o);
    const { Helper } = await import(repo + '/soupjam/helper.js?v=1');
    const S = await import(repo + '/soupjam/state.js');
    const { Plugins, loopNotes } = await import(repo + '/soupjam/plugins.js?v=2');
    const helper = new Helper();
    const project = S.newProject();
    project.bpm = 120; project.bars = 1; project.swing = 0;
    const shared = [], ops = [];
    const app = {
        get project() { return project; }, op: o => { const c = S.applyOp(project, o); ops.push(c); if (c) P.changed(c); }, myId: () => null, users: () => [],
        toast: m => console.log('    toast: ' + m), shareLoop: r => shared.push(r), buffers: new Map(), ui: null,
    };
    const P = new Plugins(app, helper);
    await P.scan();
    const tone = P.list.find(p => p.name === 'Toneplug'), gain = P.list.find(p => p.name === 'Gainplug');
    ok(tone && gain, 'the helper lists the test instrument and effect');
    const inst = await P.choices('inst'), fx = await P.choices('fx');
    ok(inst.some(p => p.id === tone.id) && !inst.some(p => p.id === gain.id), 'the picker sorts instruments');
    ok(fx.some(p => p.id === gain.id) && !fx.some(p => p.id === tone.id), 'and effects');
    const t = S.makeTrack('plugin', 'Tone', 'ttone', 0);
    t.p.octave = 4;                      // row 9 at octave 4 = MIDI 69, A4
    t.notes['9:0'] = { l: 4, v: 1 };
    t.notes['9:8'] = { l: 2, v: 0.5 };
    app.op({ t: 'add', track: t });
    await P.choose('ttone', 'inst', tone);
    for (let i = 0; i < 100 && !shared.length; i++) await sleep(50);
    ok(shared.length === 1, 'choosing an instrument renders the loop');
    const rec = shared[0], tr = project.tracks.ttone;
    ok(tr.loop && tr.loop.sid === rec.sid && tr.loop.bpm === 120 && tr.loop.bars === 1, 'the track points at the new loop');
    const ch = rec.ch, pcm = new Int16Array(rec.pcm), n = pcm.length / 2;
    ok(ch === 2 && rec.loop === true && rec.sr === 43200, 'a stereo loop at 43200 Hz');
    ok(n === 2 * 43200, 'one bar at 120 BPM is exactly 2 s');
    const L = Array.from(pcm.subarray(0, n), x => x / 32767);
    // Pitch: zero crossings over the first note (steps 0-3 = 0.5 s).
    let cross = 0; for (let i = 1; i < 0.49 * 43200; i++) if (L[i - 1] < 0 && L[i] >= 0) cross++;
    const f = cross / 0.49;
    ok(Math.abs(f - 432) < 3, 'A4 comes out at 432 Hz (' + f.toFixed(1) + ' Hz)');
    ok(Math.abs(L[0]) < 0.02 && Math.max(...L.slice(10, 200).map(Math.abs)) > 0.4, 'the note starts on the first frame of the loop');
    const s8 = 8 * 0.125 * 43200;        // step 8 = 1 s
    ok(Math.max(...L.slice(s8 - 2000, s8 - 100).map(Math.abs)) < 0.001, 'silence between the notes');
    const pk2 = Math.max(...L.slice(s8 + 10, s8 + 2000).map(Math.abs));
    ok(Math.abs(pk2 - 0.25) < 0.02, 'the second note has velocity 0.5 (peak ' + pk2.toFixed(3) + ')');
    // Tune "as is": no retune.
    app.op({ t: 'set', path: 'tr.ttone.p.tune', v: 'as is' });
    for (let i = 0; i < 100 && shared.length < 2; i++) await sleep(50);
    const L2 = Array.from(new Int16Array(shared[1].pcm).subarray(0, n), x => x / 32767);
    cross = 0; for (let i = 1; i < 0.49 * 43200; i++) if (L2[i - 1] < 0 && L2[i] >= 0) cross++;
    ok(Math.abs(cross / 0.49 - 440) < 3, 'Tune "as is" leaves it at 440 Hz (' + (cross / 0.49).toFixed(1) + ' Hz)');
    app.op({ t: 'set', path: 'tr.ttone.p.tune', v: '432' });
    for (let i = 0; i < 100 && shared.length < 3; i++) await sleep(50);
    // An effect after the instrument: Gainplug at 2x.
    const before = shared.length;
    await P.choose('ttone', 0, gain);
    for (let i = 0; i < 100 && shared.length === before; i++) await sleep(50);
    const gp = project.tracks.ttone.fx[0];
    ok(gp && gp.params.some(q => q.n === 'Gain'), 'the effect and its knobs are on the track');
    const gid = gp.params.find(q => q.n === 'Gain').i;
    const b2 = shared.length;
    app.op({ t: 'pv', id: 'ttone', slot: 0, k: gid, v: 2 });
    for (let i = 0; i < 100 && shared.length === b2; i++) await sleep(50);
    const L3 = Array.from(new Int16Array(shared[shared.length - 1].pcm).subarray(0, n), x => x / 32767);
    const pk3 = Math.max(...L3.slice(s8 + 10, s8 + 2000).map(Math.abs));
    ok(Math.abs(pk3 - 0.5) < 0.03, 'turning the effect gain to 2 doubles the render (peak ' + pk3.toFixed(3) + ')');
    ok(Math.abs(L3[0]) < 0.03, 'the effect latency is compensated: the note still starts on frame 0');
    // Mixer moves do not render again.
    const b3 = shared.length;
    app.op({ t: 'set', path: 'tr.ttone.mix.vol', v: 0.3 });
    await sleep(800);
    ok(shared.length === b3, 'a fader move does not render again');
    // A new tempo does.
    app.op({ t: 'set', path: 'bpm', v: 100 });
    for (let i = 0; i < 100 && shared.length === b3; i++) await sleep(50);
    ok(project.tracks.ttone.loop.bpm === 100 && new Int16Array(shared[shared.length - 1].pcm).length / 2 === Math.round(2.4 * 43200), 'a tempo change renders a longer loop');
    // Note timing helper with swing.
    const p2 = { ...project, bpm: 120, bars: 1, swing: 0.5 };
    const hits = loopNotes(p2, { p: { octave: 4 }, notes: { '9:1': { l: 1, v: 1 } } }, 43200, 2);
    ok(hits.length === 2 && hits[0][0] === Math.round((0.125 + 0.0625) * 43200) && hits[1][0] === Math.round((2.125 + 0.0625) * 43200), 'swing moves odd steps in both loops');
    console.log(pass + ' passed');
} finally {
    host.kill('SIGTERM');
}
