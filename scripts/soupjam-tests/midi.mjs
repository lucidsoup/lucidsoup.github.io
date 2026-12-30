// MIDI devices and clock, with stand-in ports and a clock the test moves. node midi.mjs file:///…/soupjam
import assert from 'node:assert/strict';
const root = process.argv[2];
const S = await import(root + '/state.js?v=7');
const { Midi, ClockIn, rowFor, noteFor, scaled, settingAt } = await import(root + '/midi.js');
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
const rested = new Set();
const store = { v: null, getItem() { return this.v; }, setItem(k, v) { this.v = v; } };
const p = S.newProject(); p.bpm = 120;
let ops = 0;
let tr = { playing: false, anchor: 0, step: 0, bpm: 120 }, sel = 'tkeys', role = 'host', plays = [], offs = 0, starts = [];
const setT = n => { const was = tr, pos = was.playing ? m._pos(now) : null; tr = n; if (!(pos !== null && n.playing && Math.abs(m._pos(now) - pos) < 0.5)) m.moved(); };
const h = {
    project: p, transport: () => tr, toHost: x => x + 70000, selected: () => p.tracks[sel], canLead: () => role !== 'guest', canEdit: () => true,
    addNote: (id, k, v) => S.applyOp(p, { t: 'note', id, k, v }), play: (a, row) => { plays.push(row); return { off() { offs++; } }; },
    start: (step, at, bpm) => { starts.push([step, bpm]); setT({ playing: true, anchor: at + 70000, step, bpm }); }, stop: () => setT({ ...tr, playing: false }),
    sync: (step, at, bpm) => setT({ playing: true, anchor: at + 70000, step, bpm }), tempo: b => { p.bpm = b; }, op: o => { ops++; S.applyOp(p, o); }, toast() {}, changed() {}, recorded: id => rested.has(id),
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
sent.length = 0; await m.digitakt(true); ok(m.set.from === 'Elektron Digitakt' && !m.set.to.length, 'one press: the Digitakt leads');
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
await m.digitakt(false); ok(m.set.to.join() === 'Elektron Digitakt' && !m.set.from, 'the other button: SoupJam leads');
await m.choose('from', '*'); m.leader = 'Elektron Digitakt'; await m.choose('to', '*'); ok(m._clockTo().join() === 'Synth', 'the clock never goes back to the machine it came from');

// Each track on its own
ok(scaled(S.SPECS.mix[1], 64) === 0 && scaled(S.SPECS.mix[1], 0) === -1 && scaled(S.SPECS.mix[1], 127) === 1 && scaled(S.SPECS.synth[0], 127) === 'sine' && scaled(S.SPECS.row[2], 127) === 12, 'a knob covers a setting from end to end, with an exact middle');
const cc = (d, v, ch = 0) => key([0xB0 | ch, d, v]), knob = path => m.arm(path), settle = () => { m.tick(); m.tick(); };
await m.choose('from', ''); await m.choose('to', ''); await m.learning(true);
knob('tr.tbass.mix.vol'); cc(21, 0); knob('tr.tdrums.row.0.pan'); cc(22, 64); knob('tr.tkeys.mute'); key([0x99, 44, 99]); knob('master.filter'); cc(21, 5, 3); await m.learning(false);
ok(m.set.map.length === 4 && JSON.parse(store.v).map.length === 4, 'learned: a volume, one drum, a mute on a pad and the DJ filter');
cc(21, 127); cc(22, 0); settle(); ok(p.tracks.tbass.mix.vol === 1 && p.tracks.tdrums.rows[0].pan === -1 && p.tracks.tdrums.mix.vol !== 1, 'each control turns its own track');
cc(21, 0, 3); settle(); ok(p.master.filter === 0 && p.tracks.tbass.mix.vol === 1, 'the same knob number on another channel is another control');
plays.length = 0; key([0x99, 44, 99]); key([0x89, 44, 0]); ok(p.tracks.tkeys.mute === true && !plays.length, 'the pad mutes, and plays nothing'); key([0x99, 44, 99]); key([0x89, 44, 0]); ok(!p.tracks.tkeys.mute, 'and again: unmutes');
ops = 0; for (let i = 0; i < 100; i++) cc(21, i); settle(); ok(ops === 1 && Math.abs(p.tracks.tbass.mix.vol - 0.777) < 0.01, 'a fast turn is sent as one change at a time');
await m.learning(true); knob('tr.tbass.mix.vol'); cc(30, 1); await m.learning(false); ok(m.set.map.filter(x => x.path === 'tr.tbass.mix.vol').length === 1, 'learning again replaces the old control');
m.forget(m.set.map.findIndex(x => x.d === 22)); cc(22, 127); settle(); ok(p.tracks.tdrums.rows[0].pan === -1, 'forgotten');
S.applyOp(p, { t: 'plug', id: 'tbass', slot: 0, pl: { id: 'vst3:x', name: 'X', params: [{ i: 7, n: 'Cut', lo: 0, hi: 4, d: 0 }] } });
await m.learning(true); knob('pv.tbass.0.7'); cc(40, 1); await m.learning(false); cc(40, 127); settle(); ok(p.tracks.tbass.fx[0].pv[7] === 4, 'plug-in knobs too');
ok(['', 'tr', 'tr.nope.mix.vol', 'tr.tbass.p.__proto__', 'tr.tbass.row.0.vol', 'pv.tbass.5.1', 'tr.tdrums.row.9.vol', 'x.y.z'].every(x => settingAt(p, x) === null), 'a setting that is not there does no harm');
await m.playedFrom('tbass', 'Keys 25', 2); await m.playedFrom('tdrums', 'Keys 25', 2); sel = 'tkeys'; plays.length = 0;
key([0x91, 48, 100]); ok(plays.length === 2, 'channel 2 plays its own two tracks'); offs = 0; key([0x81, 48, 0]); ok(offs === 2, 'and both stop');
plays.length = 0; key([0x90, 60, 100]); key([0x80, 60, 0]); ok(plays.join() === '12', 'other channels play the selected track');
await m.playedFrom('tbass', ''); await m.playedFrom('tdrums', ''); await m.strips(true);
cc(7, 0, 1); cc(10, 127, 0); cc(94, 1, 2); settle(); ok(p.tracks[p.order[1]].mix.vol === 0 && p.tracks[p.order[0]].mix.pan === 1 && p.tracks[p.order[2]].mute === true, 'one channel per track: volume, pan and mute');
cc(94, 0, 2); cc(7, 50, 9); settle(); ok(!p.tracks[p.order[2]].mute, 'mute off; a channel without a track does nothing');
plays.length = 0; key([0x91, 50, 90]); key([0x81, 50, 0]); key([0x99, 50, 90]); ok(plays.join() === '2', 'and its notes play that track'); await m.strips(false);

// Latch
m.latch(true); offs = 0; plays.length = 0; sel = 'tbass';
const hit = n => { key([0x90, n, 90]); key([0x80, n, 0]); };
key([0x90, 48, 90]); key([0x90, 52, 90]); key([0x80, 48, 0]); key([0x80, 52, 0]); ok(offs === 0 && m.held.size === 2, 'latched: a chord rings on after the keys are up');
hit(55); ok(offs === 2 && m.held.size === 1, 'the next key takes its place'); hit(55); ok(offs === 3 && !m.held.size, 'the same key again stops it');
hit(50); m.latch(false); ok(offs === 4 && !m.held.size, 'and so does turning Latch off');
m.latch(true); hit(50); setT({ playing: true, anchor: now + 70180, step: 0, bpm: 120 }); ok(m.held.size === 1, 'Play leaves it ringing'); setT({ ...tr, playing: false }); ok(!m.held.size, 'Stop ends it'); m.latch(false);

// A device as a track
{
    setT({ ...tr, playing: false }); await m.disconnectAll();
    ok(m.devices().map(d => d.name + (d.plays ? '+' : '')).join() === 'Elektron Digitakt+,Synth+,Keys 25', 'the list has the devices, and the plain keyboard as such');
    const mk = (id, grid) => { S.applyOp(p, { t: 'add', track: { ...S.makeTrack('midi', 'Gear', id, 0), p: { octave: 3, grid } } }); };
    mk('tgear', 'notes'); mk('tdigi', 'tracks');
    ok(p.tracks.tgear.type === 'midi' && S.applyOp(p, { t: 'plug', id: 'tgear', slot: 0, pl: { id: 'vst3:x' } }) === null, 'a device track; it takes no plug-ins');
    await m.route('tgear', 'Synth', m.freeChannel('Synth')); ok(m.freeChannel('Synth') === '2', 'the next track gets the next channel');
    await m.route('tdigi', 'Elektron Digitakt', '1');
    for (const [id, k] of [['tgear', '0:0'], ['tgear', '7:4'], ['tdigi', '2:0'], ['tdigi', '9:0']]) S.applyOp(p, { t: 'note', id, k, v: { l: 1, v: 1 } });
    sent.length = 0; setT({ playing: true, anchor: now + 70180, step: 0, bpm: 120 }); run(1500);
    const on = n => sent.filter(x => x.name === n && (x.b[0] & 0xF0) === 0x90).map(x => x.b[0] + ':' + x.b[1]).join();
    ok(on('Synth') === '144:48,144:55', 'its notes play on the device'); ok(on('Elektron Digitakt') === '146:2', 'rows are the tracks of a drum machine; rows beyond 8 are nothing');
    setT({ ...tr, playing: false }); rested.add('tgear'); sent.length = 0; setT({ playing: true, anchor: now + 70180, step: 0, bpm: 120 }); run(1500);
    ok(on('Synth') === '' && on('Elektron Digitakt') === '146:2', 'while its recording plays the device rests'); rested.clear(); setT({ ...tr, playing: false });
    sent.length = 0; m.tap(p.tracks.tgear, 12, 200); m.tap(p.tracks.tdigi, 12, 200); run(400); ok(sent.filter(x => x.name === 'Synth').map(x => x.b.join('/')).join() === '144/60/100,128/60/0', 'a tapped cell sounds once');
    ok(rowFor(p.tracks.tdigi, 3) === 3 && rowFor(p.tracks.tgear, 60) === 12, 'and keys find their row');
    for (const id of ['tgear', 'tdigi']) { await m.route(id, ''); S.applyOp(p, { t: 'del', id }); }
}

// The matrix
{
    const lit = (n, k = 0x90) => sent.filter(x => x.name === n && (x.b[0] & 0xF0) === k).map(x => x.b.join('/')).join();
    await m.disconnectAll(); ok(!Object.keys(m.set.routes).length && m.set.to.length === 0, 'everything apart');
    ok(m.link('tr:tbass', 'tr:tkeys') === null && m.link('clock', 'tr:tbass') === null && m.link('in:Synth', 'out:Synth') === null, 'what makes no sense cannot be connected');
    await m.connect('in:Keys 25', 'tr:tbass', true); await m.connect('in:Keys 25', 'tr:tkeys', true); sel = 'tdrums'; plays.length = 0; offs = 0;
    key([0x90, 48, 100]); key([0x80, 48, 0]); ok(plays.length === 2 && offs === 2, 'one keyboard plays two tracks');
    await m.connect('tr:tbass', 'out:Synth', true); await m.connect('tr:tbass', 'out:Elektron Digitakt', true, '5'); sent.length = 0; key([0x90, 48, 127]); key([0x80, 48, 0]);
    ok(lit('Synth') === '144/24/127' && lit('Elektron Digitakt') === '148/24/127' && lit('Synth', 0x80) && lit('Elektron Digitakt', 0x80), 'one track plays two devices, each on its own channel');
    await m.connect('in:Keys 25', 'tr:tbass', false); ok(m.link('in:Keys 25', 'tr:tkeys').on && !m.link('in:Keys 25', 'tr:tbass').on, 'one comes loose, the other stays');
    await m.connect('in:Keys 25', 'out:Synth', true); sent.length = 0; key([0x93, 70, 80]); key([0xB3, 1, 64]); key([0xE3, 0, 80]);
    ok(sent.filter(x => x.name === 'Synth').map(x => x.b.join('/')).join() === '147/70/80,179/1/64,227/0/80', 'device to device: notes, wheel and bend');
    await m.connect('in:Keys 25', 'out:Synth', false); ok(sent.at(-1).b.join('/') === '131/70/0', 'no note hangs when that is taken apart');
    await m.connect('clock', 'out:Synth', true); await m.connect('clock', 'out:Elektron Digitakt', true); sent.length = 0; run(500); ok(only(0xF8).some(x => x.name === 'Synth') && only(0xF8).some(x => x.name === 'Elektron Digitakt'), 'the clock goes to both');
    await m.connect('in:Elektron Digitakt', 'clock', true); ok(m.set.from === 'Elektron Digitakt', 'and one can lead'); await m.connect('in:Elektron Digitakt', 'clock', false);
    await m.choose('to', '*'); await m.connect('clock', 'out:Synth', false); ok(m.set.to.join() === 'Elektron Digitakt', 'all but one');
    const again = new Midi(h, store); ok(JSON.stringify(again.set.routes) === JSON.stringify(m.set.routes), 'it is all kept');
    const old = new Midi(h, { getItem: () => JSON.stringify({ to: 'Synth', routes: { tbass: { port: 'Synth', ch: '2' } }, ins: { tbass: { port: '*', ch: 0 } } }), setItem() {} });
    ok(old.set.to[0] === 'Synth' && old.link('tr:tbass', 'out:Synth').ch === '2' && old.link('in:Keys 25', 'tr:tbass').on, 'connections from before the matrix are still there');
    await m.disconnectAll(); sel = 'tbass';
}

// One button: MIDI in controls the clock
await m.choose('to', ''); await m.follow(false); p.bpm = 120;
const beat = n => { for (let i = 0; i < n; i++) { now += 2500 / 140; digiIn.onmidimessage({ data: [0xF8], timeStamp: now }); } };
beat(48); ok(p.bpm === 120 && /Elektron Digitakt is sending a clock/.test(m.say()), 'a clock nobody follows changes nothing, but it is mentioned');
await m.follow(true); beat(48); ok(m.set.from === 'Elektron Digitakt' && p.bpm === 140, 'one push follows the device that sends it');
digiIn.onmidimessage({ data: [0xFA], timeStamp: now }); beat(4); ok(tr.playing, 'its Start plays'); digiIn.onmidimessage({ data: [0xFC], timeStamp: now }); ok(!tr.playing, 'its Stop stops');
await m.follow(false); p.bpm = 120; beat(48); ok(m.set.from === '' && p.bpm === 120, 'pushed again: SoupJam has the tempo back');
now += 5000; await m.follow(true); ok(m.set.from === '*', 'with no clock yet it waits for any device'); await m.follow(false);

await m.choose('to', 'Synth'); synth.taken = false;
await m.disconnectAll(); await m.follow(true); await m.lead(); sent.length = 0; run(500);
ok(m.set.from === '' && only(0xF8).some(x => x.name === 'Synth') && only(0xF8).some(x => x.name === 'Elektron Digitakt'), 'the clock comes from SoupJam: every device hears it');
await m.choose('to', 'Synth'); await m.follow(true); await m.lead(); ok(m.set.to.join() === 'Synth', 'or only the ones that were picked');
synth.taken = true; await m.scan(); ok(/Another program is using Synth/.test(m.say()), 'a device in use elsewhere is named'); synth.taken = false;
key([0x90, 60, 100]); offs = 0; access.inputs.delete(2); await m.scan(); ok(offs === 1, 'an unplugged keyboard leaves no note hanging');
m.stop(); ok(!m.on && !JSON.parse(store.v).auto && !digiIn.onmidimessage, 'Disconnect lets go');
console.log('\n' + pass + ' passed');
process.exit();
