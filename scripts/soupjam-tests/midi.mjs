// MIDI devices and clock, with stand-in ports and a clock the test moves. node midi.mjs file:///…/soupjam
import assert from 'node:assert/strict';
const root = process.argv[2];
const S = await import(root + '/state.js?v=4');
const { Midi, ClockIn, rowFor, noteFor } = await import(root + '/midi.js');
let pass = 0; const ok = (c, m) => { assert.ok(c, m); pass++; console.log('  ok ' + m); };
let now = 1000; performance.now = () => now;
const noise = i => Math.sin(i * 12.9898) * 1.5;              // up to 1.5 ms of jitter

// The clock alone
let c = new ClockIn(), t = 0;
for (let i = 0; i < 48; i++) c.tick(5000 + i * 2500 / 120.5 + noise(i));
let f = c.fit();
ok(Math.abs(f.bpm - 120.5) < 0.25 && Math.abs(f.at - (5000 + 47 * 2500 / 120.5)) < 1, 'a jittery clock gives a steady tempo: ' + f.bpm.toFixed(2));
t = c.last; for (let i = 1; i <= 14; i++) c.tick(t + i * 2500 / 150);
ok(Math.abs(c.fit().bpm - 150) < 0.5, 'a turned tempo knob is followed within a beat');
c.start(); ok(c.tick(c.last + 16) && c.running && c.n === 0, 'the first tick after Start is the one');
for (let i = 0; i < 9; i++) c.tick(c.last + 16); c.stop(); c.cont(); c.tick(c.last + 16);
ok(c.n === 10, 'Continue goes on where Stop came'); c.stop(); c.point(8); c.cont(); c.tick(c.last + 16); ok(c.n === 48, 'or where the device points');

// Ports and a small room
const sent = [], port = (name, kind) => ({ name, state: 'connected', async open() { if (this.taken) throw new Error('in use'); }, async close() {}, ...(kind === 'in' ? { onmidimessage: null } : { send(b, at) { sent.push({ name, b: [...b], t: at ?? now }); } }) });
const digiIn = port('Elektron Digitakt', 'in'), keysIn = port('Keys 25', 'in'), apc = port('Akai APC40', 'in');
const digiOut = port('Elektron Digitakt', 'out'), synth = port('Synth', 'out');
const access = { inputs: new Map([[1, digiIn], [2, keysIn], [3, apc]]), outputs: new Map([[1, digiOut], [2, synth]]) };
Object.defineProperty(globalThis, 'navigator', { value: { requestMIDIAccess: async () => access }, configurable: true });
const store = { v: null, getItem() { return this.v; }, setItem(k, v) { this.v = v; } };
const p = S.newProject(); p.bpm = 120;
let tr = { playing: false, anchor: 0, step: 0, bpm: 120 }, sel = 'tkeys', role = 'host', plays = [], offs = 0, starts = [];
const setT = n => { const was = tr, pos = was.playing ? m._pos(now) : null; tr = n; if (!(pos !== null && n.playing && Math.abs(m._pos(now) - pos) < 0.5)) m.moved(); };
const h = {
    project: p, transport: () => tr, toHost: x => x + 70000, selected: () => p.tracks[sel], canLead: () => role !== 'guest', canEdit: () => true,
    addNote: (id, k, v) => S.applyOp(p, { t: 'note', id, k, v }), play: (a, row) => { plays.push(row); return { off() { offs++; } }; },
    start: (step, at, bpm) => { starts.push([step, bpm]); setT({ playing: true, anchor: at + 70000, step, bpm }); }, stop: () => setT({ ...tr, playing: false }),
    sync: (step, at, bpm) => setT({ playing: true, anchor: at + 70000, step, bpm }), tempo: b => { p.bpm = b; }, toast() {}, changed() {},
};
const m = new Midi(h, store);
const run = (ms, each = () => {}) => { for (let e = now + ms; now < e; now += 25) { each(); m.tick(); } };
await m.start();
ok(keysIn.onmidimessage && !apc.onmidimessage && !m.names('inputs').includes('Akai APC40'), 'keyboards connect; the APC40 stays with its own code');
ok(JSON.parse(store.v).auto, 'and it is remembered');

// Keys
const key = (b, at = now) => keysIn.onmidimessage({ data: b, timeStamp: at });
key([0x90, 60, 100]); ok(plays.at(-1) === 12, 'middle C plays row 12'); key([0x80, 60, 0]); ok(offs === 1, 'and stops when the key goes up');
key([0xB0, 64, 127]); key([0x90, 62, 90]); key([0x90, 62, 0]); ok(offs === 1, 'the pedal holds it'); key([0xB0, 64, 0]); ok(offs === 2, 'until it goes up');
ok(rowFor(p.tracks.tdrums, 36) === 0 && rowFor(p.tracks.tdrums, 38) === 1 && rowFor(p.tracks.tdrums, 42) === 3 && [...Array(128).keys()].every(n => { const r = rowFor(p.tracks.tdrums, n); return r >= 0 && r < 8; }), 'every pad finds a drum');
ok([...Array(128).keys()].every(n => { const r = rowFor(p.tracks.tkeys, n); return r >= 0 && r < 24 && r % 12 === n % 12; }), 'every key finds its note on the grid');
ok(noteFor(p.tracks.tbass, 0) === 24, 'a synth row sends the pitch it plays');

// Clock out: free, start, stop, late
await m.choose('to', 'Synth'); run(2000);
const cl = () => sent.filter(x => x.name === 'Synth' && x.b[0] === 0xF8), only = b => sent.filter(x => x.b[0] === b);
ok(Math.abs(cl().length - 100) < 8 && !only(0xFA).length, 'the tempo goes out before Play');
sent.length = 0; const t0 = now + 180; setT({ playing: true, anchor: t0 + 70000, step: 0, bpm: 120 }); run(4000);
const st = only(0xFA)[0], after = cl().filter(x => x.t >= st.t);
ok(st.t <= t0 && st.t > t0 - 5 && Math.abs(after[0].t - t0) < 0.01, 'Start, then the first tick exactly on the one');
ok(after.every((x, i) => Math.abs(x.t - (t0 + i * 2500 / 120)) < 0.01), 'then 24 even ticks a beat');
ok(sent.every((x, i) => !i || x.t >= sent[i - 1].t - 0.01), 'in order');
setT({ ...tr, bpm: 120.4, anchor: now + 70000, step: m._pos(now) }); sent.length = 0; run(500);
ok(!only(0xFC).length && !only(0xFA).length && cl().length > 20, 'a small tempo change does not stop the clock');
setT({ ...tr, playing: false }); ok(only(0xFC).length === 1, 'Stop'); run(300);
await m.choose('to', ''); setT({ playing: true, anchor: now + 70000, step: 0, bpm: 120 }); run(1300); sent.length = 0;
const a0 = tr.anchor - 70000; await m.choose('to', 'Synth'); run(4000);
ok(only(0xFA).length === 1 && Math.abs(only(0xFA)[0].t + 2 - (a0 + 32 * 125)) < 0.1, 'connected late: it starts when the loop comes round');

// Notes out
setT({ ...tr, playing: false }); run(200); await m.choose('to', ''); await m.route('tdrums', 'Elektron Digitakt', 'tracks'); await m.route('tkeys', 'Synth', '3');
sent.length = 0; const n0 = now + 180; setT({ playing: true, anchor: n0 + 70000, step: 0, bpm: 120 }); run(4000);
const on = (name, ch) => sent.filter(x => x.name === name && x.b[0] === (0x90 | ch) && x.b[2]);
ok(on('Elektron Digitakt', 0).length === 6 && on('Elektron Digitakt', 0).every(x => x.b[1] === 0) && on('Elektron Digitakt', 2).every(x => x.b[1] === 2) && on('Elektron Digitakt', 2).length === 4, 'drum rows play Digitakt tracks 1 to 8');
ok(on('Synth', 2).map(x => x.b[1]).join() === [12, 15, 19, 10, 14, 17].map(r => 48 + r).join(), 'the keys go to channel 3, at their own pitch');
ok(Math.abs(on('Elektron Digitakt', 0)[0].t - n0) < 0.01, 'on time');
setT({ ...tr, playing: false });
const down = new Map(); for (const x of [...sent].sort((a, b) => a.t - b.t)) { const s = x.b[0] & 0xF0, k = x.name + (x.b[0] & 15) + '/' + x.b[1]; if (s === 0x90) down.set(k, 1); if (s === 0x80) down.delete(k); }
ok(down.size === 0, 'nothing hangs after Stop');
p.tracks.tdrums.mute = true; sent.length = 0; setT({ playing: true, anchor: now + 70180, step: 0, bpm: 120 }); run(1000);
ok(!on('Elektron Digitakt', 0).length && on('Synth', 2).length, 'a muted track sends nothing'); p.tracks.tdrums.mute = false; setT({ ...tr, playing: false });

// Recording
S.applyOp(p, { t: 'clear', id: 'tkeys' }); m.record = true;
const r0 = now; setT({ playing: true, anchor: r0 + 70000, step: 0, bpm: 120 }); run(525);
key([0x90, 48, 127], r0 + 4 * 125 + 30); run(250); key([0x80, 48, 0], r0 + 4 * 125 + 270); ok(!p.tracks.tkeys.notes['0:4'], 'a recorded note waits, so it does not sound twice');
run(1000); ok(p.tracks.tkeys.notes['0:4']?.l === 2 && p.tracks.tkeys.notes['0:4'].v === 1, 'then it is in the loop, on the nearest step');
key([0x90, 50, 64], r0 + 33 * 125); key([0x80, 50, 0], r0 + 33 * 125 + 50); run(4000); ok(p.tracks.tkeys.notes['2:1'], 'the second time round lands in the same loop');
setT({ ...tr, playing: false }); m.record = false;

// The Digitakt leads
sent.length = 0; await m.digitakt(true); ok(m.set.from === 'Elektron Digitakt' && !m.set.to, 'one press: the Digitakt leads');
const dt = (b, at) => digiIn.onmidimessage({ data: b, timeStamp: at });
let k = 0, d0 = now, per = 2500 / 133.3; const feed = () => { while (d0 + k * per <= now) { dt([0xF8], d0 + k * per + noise(k)); k++; } };
run(1500, feed); ok(p.bpm === 133 && !tr.playing, 'its tempo comes across before Play: ' + p.bpm);
dt([0xFA], now); const k0 = k; run(6000, feed);
const real = (now - 25 - (d0 + k0 * per)) / (per * 6), mine = m._pos(now - 25);
ok(starts.at(-1)[0] === 0 && tr.playing && Math.abs(real - mine) * per * 6 < 4, 'Start: in step after 6 s, ' + (Math.abs(real - mine) * per * 6).toFixed(2) + ' ms off');
ok(Math.abs(tr.bpm - 133.3) < 0.3, 'at a tempo between whole numbers');
dt([0xFC], now); ok(!tr.playing, 'its Stop stops the jam'); run(500, feed);
m.byHand(); setT({ playing: true, anchor: now + 70180, step: 0, bpm: p.bpm }); run(3000, feed);
const near = m._pos(d0 + (k - 1) * per) * 6; ok(Math.abs(near - Math.round(near)) < 0.25 && tr.playing, 'Play pressed here locks on to the running clock');
dt([0xFC], now); role = 'guest'; dt([0xFA], now); run(300, feed); ok(!tr.playing && /Only the host/.test(m.say()), 'a guest cannot take the tempo over'); role = 'host';
await m.digitakt(false); ok(m.set.to === 'Elektron Digitakt' && !m.set.from, 'the other button: SoupJam leads');
await m.choose('from', '*'); m.leader = 'Elektron Digitakt'; await m.choose('to', '*'); ok(m._clockTo().join() === 'Synth', 'the clock never goes back to the machine it came from');

synth.taken = true; await m.scan(); ok(/Another program is using Synth/.test(m.say()), 'a device in use elsewhere is named'); synth.taken = false;
key([0x90, 60, 100]); offs = 0; access.inputs.delete(2); await m.scan(); ok(offs === 1, 'an unplugged keyboard leaves no note hanging');
m.stop(); ok(!m.on && !JSON.parse(store.v).auto && !digiIn.onmidimessage, 'Disconnect lets go');
console.log('\n' + pass + ' passed');
process.exit();
