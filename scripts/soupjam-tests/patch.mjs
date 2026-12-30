// Devices that control each other through cables: clock, circles, the APC40, all at once. node patch.mjs file:///…/soupjam
import assert from 'node:assert/strict';
const root = process.argv[2];
const S = await import(root + '/state.js?v=7');
const { Midi } = await import(root + '/midi.js');
const { boxName, moduleOf, hang, away } = await import(root + '/rack.js?v=1');
let pass = 0; const ok = (c, m) => { assert.ok(c, m); pass++; console.log('  ok ' + m); };
let now = 1000; performance.now = () => now;
const sent = [], said = [], p = S.newProject(); let tr = { playing: false, anchor: 0, step: 0, bpm: 120 };
const port = (name, kind) => ({ name, state: 'connected', async open() {}, async close() {}, ...(kind === 'in' ? { onmidimessage: null } : { send(b, t) { sent.push({ name, b: [...b], t: t ?? now }); if (echo === name) ins[name].onmidimessage?.({ data: [...b], timeStamp: now }); } }) });
let echo = '';
const N = ['BeatStep', 'Freak', 'SP', 'loopMIDI Port'], ins = Object.fromEntries([...N, 'Akai APC40', 'MIDIIN2 (BeatStep)'].map(n => [n, port(n, 'in')])), outs = [...N, 'Akai APC40', 'MIDIOUT2 (BeatStep)'].map(n => port(n, 'out'));
Object.defineProperty(globalThis, 'navigator', { value: { requestMIDIAccess: async () => ({ inputs: new Map(Object.entries(ins)), outputs: new Map(outs.map((o, i) => [i, o])) }) }, configurable: true });
const m = new Midi({ project: p, transport: () => tr, toHost: x => x, selected: () => p.tracks.tkeys, canLead: () => true, canEdit: () => true, addNote() {}, play: () => ({ off() {} }), start() {}, stop() {}, sync() {}, tempo() {}, op() {}, toast: t => said.push(t), changed() {}, recorded: () => false }, { getItem: () => null, setItem() {} });
await m.start();
const from = (n, b) => ins[n].onmidimessage && ins[n].onmidimessage({ data: b, timeStamp: now });
const got = n => sent.filter(x => x.name === n).map(x => x.b.join('/'));
const beat = (n, k, step = 20) => { for (let i = 0; i < k; i++) { now += step; from(n, [0xF8]); } };

// Clock through a cable
await m.connect('in:BeatStep', 'out:SP', true); await m.connect('in:SP', 'out:Freak', true);
from('BeatStep', [0xFA]); beat('BeatStep', 48); from('BeatStep', [0xFC]);
ok(got('SP')[0] === '250' && got('SP').filter(x => x === '248').length === 48 && got('SP').at(-1) === '252', 'Start, clock and Stop go through a cable');
ok(m.lit.has('in:BeatStep>out:SP') && !m.lit.has('in:SP>out:Freak'), 'and the cable knows that it carries something');
await m.connect('clock', 'out:SP', true); sent.length = 0; beat('BeatStep', 24); ok(!got('SP').length, 'a device on SoupJam’s clock does not get a second one');
await m.connect('clock', 'out:SP', false); sent.length = 0; now += 300; beat('BeatStep', 10); ok(got('SP').length === 10, 'without SoupJam’s, the cable gives it again');
sent.length = 0; await m.connect('in:BeatStep', 'out:SP', false); ok(got('SP').at(-1) === '252', 'pulled while it runs: it stops');
await m.disconnectAll();

// Both ways, and round in circles
await m.connect('in:BeatStep', 'out:SP', true); await m.connect('in:SP', 'out:BeatStep', true); now += 3000; sent.length = 0;
for (let i = 0; i < 40; i++) { now += 20; from('BeatStep', [0xF8]); from('SP', [0xF8]); }
ok(got('SP').length === 40 && !got('BeatStep').length, 'two that are cabled both ways: one clock, not two');
from('BeatStep', [0x90, 60, 100]); from('SP', [0x90, 61, 90]); ok(got('SP').at(-1) === '144/60/100' && got('BeatStep').at(-1) === '144/61/90', 'notes go both ways');
from('BeatStep', [0x80, 60, 0]); from('SP', [0x80, 61, 0]); sent.length = 0;
let hops = 0; const spin = () => { if (hops++ > 5000) return; now += 5; const x = sent.at(-1); from(x.name, x.b); };   // each device sends on what it hears
now += 1000; from('BeatStep', [0x90, 64, 100]); let last = -1; while (sent.length !== last && hops < 5000) { last = sent.length; spin(); }
ok(hops < 100 && /round in circles/.test(said.at(-1)), 'a note that goes round and round is cut off after ' + hops + ' turns, and it says so');
ok(!m.passed.size || [...m.passed.values()].every(v => v.note !== 64 || v.from), 'no note is forgotten');
now += 3000; sent.length = 0; from('BeatStep', [0x90, 65, 100]); from('BeatStep', [0x80, 65, 0]); ok(got('SP').length === 2, 'and later the cable works again');
sent.length = 0; for (let i = 0; i < 16; i++) { now += 37; from('BeatStep', [0x90, 36, 100]); now += 10; from('BeatStep', [0x80, 36, 0]); } ok(got('SP').length === 32, 'a fast roll is no circle');
sent.length = 0; for (let i = 0; i < 250; i++) { now += 2; from('BeatStep', [0xB0, 1, i % 128]); } ok(got('SP').length === 250, 'nor is a turned knob');
await m.disconnectAll();

// The wire inside the computer sends back what it gets
await m.connect('in:BeatStep', 'out:loopMIDI Port', true); await m.connect('in:loopMIDI Port', 'out:BeatStep', true); echo = 'loopMIDI Port'; now += 3000; sent.length = 0;
for (let i = 0; i < 30; i++) { now += 20; from('BeatStep', [0xF8]); } ok(!got('BeatStep').length, 'a clock does not come back to who sent it');
echo = ''; await m.disconnectAll();

// The APC40
ok(m.sources().includes('Akai APC40') && !m.names('inputs').includes('Akai APC40') && m.link('in:Akai APC40', 'tr:tbass') === null && m.link('in:Akai APC40', 'clock') === null, 'the APC40 has a jack too, for devices only');
await m.connect('in:Akai APC40', 'out:Freak', true); sent.length = 0; from('Akai APC40', [0xB0, 7, 99]); ok(got('Freak').join() === '176/7/99' && !got('SP').length, 'its faders reach a synth');
await m.connect('in:Akai APC40', 'out:Freak', false); ok(!ins['Akai APC40'].onmidimessage, 'and let go again');

// Everything at once
await m.connectAll();
ok(m.set.thru.length === 6 && m.set.keys === '*' && !m.set.thru.some(t => /loopMIDI|APC|MIDI(IN|OUT)2/.test(t.from + t.to) || t.from === t.to), 'patch all: each instrument to every other, no wires, no second ports');
ok(m.set.to.join() === 'BeatStep,Freak,SP', 'all on SoupJam’s clock');
sent.length = 0; from('Freak', [0x90, 60, 100]); ok(got('BeatStep').length === 1 && got('SP').length === 1 && !got('Freak').length, 'one key plays all the others');
await m.connectAll(); ok(m.set.thru.length === 6, 'twice is the same as once');

// The picture's sums
ok(boxName('MIDIIN2 (X)') === boxName('MIDIOUT2 (X)') && moduleOf('in:X') === moduleOf('out:X') && moduleOf('in@u:X') !== moduleOf('in:X') && moduleOf('tr:t1') === 'tr:t1' && moduleOf('in:a:b') === 'dev:a:b', 'two jacks, one module');
const l = hang({ x: 0, y: 0 }, { x: 200, y: 0 }, 1, 5, false, 1); ok(l[0].x === 0 && Math.abs(l.at(-1).x - 200) < 1e-9 && Math.abs(l.at(-1).y) < 1e-9 && l[9].y > 50, 'a cable hangs, and its ends stay in their jacks');
ok(away(l[5], l) < 0.01 && away({ x: 100, y: -200 }, l) > 100, 'and it can be found with a finger');
console.log('\n' + pass + ' passed'); process.exit();
