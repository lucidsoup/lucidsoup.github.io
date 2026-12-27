// The APC40 controller against a stand-in MIDI port and the real song logic.
// Usage: node apc.mjs <path or file URL of soupjam/>
import assert from 'node:assert/strict';
const root = process.argv[2];
let pass = 0; const ok = (c, m) => { assert.ok(c, m); pass++; console.log('  ok ' + m); };
const S = await import(root + '/state.js?v=2');
const { Controller } = await import(root + '/apc.js');

const sent = [];
let busy = false;
const port = name => ({ name, state: 'connected', connection: 'closed', onmidimessage: null,
    async open() { if (busy) throw new Error('in use'); this.connection = 'open'; }, async close() { this.connection = 'closed'; }, send(b) { sent.push([...b]); } });
const input = port('Akai APC40'), output = port('Akai APC40');
const midi = { inputs: new Map(), outputs: new Map() };
Object.defineProperty(globalThis, 'navigator', { value: { requestMIDIAccess: async () => midi }, configurable: true });

const p = S.newProject();
for (const id of [...p.order]) S.applyOp(p, { t: 'del', id });
for (const [type, id] of [['drum', 'tdrum'], ['synth', 'tsyn'], ['sampler', 'tsmp']]) S.applyOp(p, { t: 'add', track: S.makeTrack(type, id, id, 0) });
const seen = { status: '', toasts: [], rec: [], plays: 0, heard: [] };
let playing = false, step = -1;
const ui = {
    sel: 'tdrum', inspectorRows: {}, draw() {}, select(id) { this.sel = id; },
    _noteAt(t, row, s) { for (const k in t.notes) { const [r, at] = k.split(':').map(Number); if (r === row && s >= at && s < at + t.notes[k].l) return { k, s: at, n: t.notes[k] }; } return null; },
};
const c = new Controller({
    project: p, ui, recState: 'idle', op: o => S.applyOp(p, o), playing: () => playing, step: () => step, togglePlay() { playing = !playing; seen.plays++; },
    audio() {}, audition: (t, r) => seen.heard.push(r), toggleRecord: id => seen.rec.push(id), toast: m => seen.toasts.push(m), status: k => { seen.status = k; },
});
const msg = (...b) => input.onmidimessage({ data: b });
const press = (note, ch = 0) => msg(0x90 | ch, note, 127), lift = (note, ch = 0) => msg(0x80 | ch, note, 127);
const tap = (note, ch = 0) => { press(note, ch); lift(note, ch); };
const last = (a, b) => { for (let i = sent.length - 1; i >= 0; i--) if (sent[i][0] === a && sent[i][1] === b) return sent[i][2]; return undefined; };

await c.start();
ok(seen.status === 'none', 'says so when no APC40 is there');
midi.inputs.set('i', input); midi.outputs.set('o', output);
busy = true; await c.start();
ok(seen.status === 'busy', 'says so when another program has it');
busy = false; await c.start();
ok(seen.status === 'on1' && sent.some(b => b[0] === 0xF0 && b[3] === 0x73 && b[7] === 0x42), 'connects and takes over the lights of the original APC40');

tap(0x39, 0);                                    // bottom left pad
ok(p.tracks.tdrum.notes['0:0'].v === 0.8, 'the bottom left pad puts a kick on step 1');
ok(last(0x90, 0x39) === 1, 'and lights green');
tap(0x39, 0);
ok(!p.tracks.tdrum.notes['0:0'] && last(0x90, 0x39) === 0, 'pressing it again takes it away');
press(0x62); tap(0x35, 7); lift(0x62);
ok(p.tracks.tdrum.notes['4:7'].v === 1 && last(0x97, 0x35) === 3, 'Shift + pad: an accent, in red');
tap(0x60); tap(0x39, 0);
ok(p.tracks.tdrum.notes['0:8'], 'the right arrow moves the pads 8 steps');
tap(0x34, 1); tap(0x39, 0);
ok(p.tracks.tdrum.notes['0:16'], 'Clip Stop 2 goes to bar 2');
for (let i = 0; i < 9; i++) tap(0x60);
ok(c.step0 === S.loopSteps(p) - 8, 'the pads stop at the end of the loop');
tap(0x34, 0);

tap(0x33, 1);
ok(ui.sel === 'tsyn', 'Track Select 2 selects the second track');
const low = c.row0(p.tracks.tsyn);
press(0x39, 0); press(0x39, 3); lift(0x39, 3); lift(0x39, 0);
ok(p.tracks.tsyn.notes[low + ':0'].l === 4, 'hold a pad and press another: one note, four steps long');
press(0x39, 2); lift(0x39, 2);
ok(!p.tracks.tsyn.notes[low + ':0'], 'a press anywhere on a long note removes it');
tap(0x5E); ok(c.row0(p.tracks.tsyn) === low + 1, 'the up arrow moves one row');

const vol = p.tracks.tdrum.mix.vol;
msg(0xB0, 0x07, 10); c.tick();
ok(p.tracks.tdrum.mix.vol === vol, 'a fader away from its value does not make it jump');
msg(0xB0, 0x07, 120); msg(0xB0, 0x07, 90); c.tick();
ok(Math.abs(p.tracks.tdrum.mix.vol - 90 / 127) < 1e-9, 'once it passes the value it takes hold');
S.applyOp(p, { t: 'set', path: 'tr.tdrum.mix.vol', v: 0.2 });
msg(0xB0, 0x07, 91); c.tick();
ok(p.tracks.tdrum.mix.vol === 0.2, 'and lets go when somebody else moves it');

msg(0xB0, 0x31, 127); c.tick();
ok(p.tracks.tsyn.mix.pan === 1, 'top knob 2 pans track 2');
msg(0xB0, 0x31, 64); c.tick();
ok(p.tracks.tsyn.mix.pan === 0, 'and finds the exact middle');
tap(0x58); msg(0xB0, 0x31, 127); c.tick();
ok(p.tracks.tsyn.mix.delay === 1, 'with Send A it turns the delay send');
msg(0xB0, 0x10, 0); c.tick(); const w0 = p.tracks.tsyn.p.wave;
msg(0xB0, 0x10, 127); c.tick();
ok(w0 === 'saw' && p.tracks.tsyn.p.wave === 'sine', 'right knob 1 goes through the synth waves');
msg(0xB0, 0x13, 127); c.tick();
ok(p.tracks.tsyn.p.cutoff === 1, 'right knob 4 is the cutoff');
tap(0x3D); msg(0xB0, 0x10, 0); c.tick();
ok(p.tracks.tsyn.p.sustain === 0, 'Device right brings the next eight');

tap(0x32, 0); ok(p.tracks.tdrum.mute && last(0x90, 0x32) === 0, 'Activator mutes, and its light goes out');
tap(0x31, 0); ok(p.tracks.tdrum.solo && last(0x90, 0x31) === 127, 'Solo');
tap(0x30, 1); ok(!seen.rec.length && /Sampler/.test(seen.toasts.at(-1)), 'Rec Arm on a synth explains itself');
tap(0x30, 2); ok(seen.rec[0] === 'tsmp' && ui.sel === 'tsmp', 'Rec Arm on a sampler records there');
tap(0x5B); ok(playing, 'Play'); tap(0x5B, 0); playing = true; tap(0x5C); ok(!playing, 'Stop');
tap(0x5C); ok(!playing, 'Stop again does not start it');
const bpm = p.bpm; msg(0xB0, 0x2F, 3); msg(0xB0, 0x2F, 127); c.tick(); ok(p.bpm === bpm + 2, 'Cue Level turns the tempo');
step = 2; playing = true; c.tick(); ok(last(0x92, 0x39) === 5, 'the playing step shows amber');

const n = sent.length; c.tick(); c.tick(); ok(sent.length === n, 'nothing changed: nothing is sent');
S.applyOp(p, { t: 'del', id: 'tsmp' }); S.applyOp(p, { t: 'del', id: 'tsyn' }); S.applyOp(p, { t: 'del', id: 'tdrum' });
c.tick(); tap(0x39, 0); msg(0xB0, 0x07, 3); msg(0xB0, 0x10, 3); msg(0xB0, 0x30, 3); tap(0x3D); tap(0x5E); tap(0x52); c.tick();
ok(true, 'an empty song does not upset it');
msg(0xF0, 0x7E, 0, 0x06, 0x02, 0x47, 0x29, 0, 0x19, 0xF7);
ok(seen.status === 'on2' && c.surface.model === 0, 'it recognises a mkII by its answer');
c.stop(); ok(seen.status === 'off' && input.connection === 'closed', 'disconnecting frees it for other programs');
console.log(pass + ' passed');
