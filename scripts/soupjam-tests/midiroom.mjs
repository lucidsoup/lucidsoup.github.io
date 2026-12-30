// The matrix with other people's devices: three browsers, one room. node midiroom.mjs file:///…/soupjam
import assert from 'node:assert/strict';
const root = process.argv[2];
const S = await import(root + '/state.js?v=7');
const { Midi, cleanPeer } = await import(root + '/midi.js');
let pass = 0; const ok = (c, m) => { assert.ok(c, m); pass++; console.log('  ok ' + m); };
let now = 1000; performance.now = () => now;
const flat = () => new Promise(r => setTimeout(r, 5));
const p = S.newProject();
let users = ['mia', 'theo', 'sam'].map(id => ({ id, name: id }));
let tr = { playing: false, anchor: 0, step: 0, bpm: 120 };
const all = new Map(), lines = [];

async function person(id, ins, outs) {
    const st = { id, sent: [], said: [], played: [], inRoom: true };
    const port = (name, kind) => ({ name, state: 'connected', async open() {}, async close() {}, ...(kind === 'in' ? { onmidimessage: null } : { send(b, t) { st.sent.push({ name, b: [...b], t: t ?? now }); } }) });
    st.ins = ins.map(n => port(n, 'in')); st.access = { inputs: new Map(st.ins.map((x, i) => [i, x])), outputs: new Map(outs.map((n, i) => [i, port(n, 'out')])) };
    Object.defineProperty(globalThis, 'navigator', { value: { requestMIDIAccess: async () => st.access }, configurable: true });
    st.m = new Midi({
        project: p, transport: () => tr, toHost: x => x, selected: () => p.tracks.tkeys, canLead: () => users[0].id === id, canEdit: () => true, addNote() {}, play: (t, row) => { st.played.push(t.id); return { off() {} }; },
        start() {}, stop() {}, sync() {}, tempo() {}, op() {}, toast: t => st.said.push(t), changed() {}, recorded: () => false,
        // What the network does: a copy, to one or to all the others.
        room: () => (st.inRoom ? { me: id, host: users[0].id, users, send: (to, data) => { lines.push([id, to, data]); for (const o of all.values()) if (o.inRoom && o !== st && (!to || to === o.id)) o.m.fromRoom(id, JSON.parse(JSON.stringify(data))); } } : null),
    }, { getItem: () => null, setItem() {} });
    await st.m.start(); all.set(id, st);
    st.key = b => st.ins[0].onmidimessage({ data: new Uint8Array(b), timeStamp: now });
    st.notes = () => st.sent.filter(x => x.b[0] < 0xF0).map(x => x.name + ' ' + x.b.join('/'));
    return st;
}
const M = await person('mia', ['Keys'], ['Synth']), T = await person('theo', ['Pads'], ['Moog', 'Drum: 1']), X = await person('sam', ['Seq'], ['Bass']);
for (const u of [M, T, X]) u.m.usersChanged();

// Nobody shares yet
ok(M.m.peers.size === 0 && lines.length === 0, 'nothing is told until somebody shares');
M.m.fromRoom('theo', { c: ['clock', 'out:Synth', true, null] }); M.m.fromRoom('theo', { m: ['Synth', 0x90, 60, 100] });
ok(!M.sent.length && !M.m.link('clock', 'out:Synth').on, 'and nobody can connect or play what is not shared');
ok(M.m.link('tr:tbass', 'out@theo:Moog') === null, 'no such square either');

// Theo shares
await T.m.sharing(true); await flat();
ok(M.m.peers.get('theo').outputs.join() === 'Moog,Drum: 1' && X.m.peers.has('theo') && !T.m.peers.size, 'the others see the devices of the one who shares');
M.m.connect('tr:tbass', 'out@theo:Moog', true); await flat();
ok(T.m.link('tr:tbass', 'out:Moog').on && M.m.link('tr:tbass', 'out@theo:Moog').on && X.m.link('tr:tbass', 'out@theo:Moog').on, 'a track to a friend’s synth: everybody sees it');
ok(!Object.keys(M.m.set.routes).length && /mia connected Moog/.test(T.said.join()), 'the friend’s computer keeps it, and says who did it');
M.m.connect('tr:tbass', 'out@theo:Moog', true, '5'); await flat();
ok(M.m.link('tr:tbass', 'out@theo:Moog').ch === '5' && T.m.set.routes.tbass[0].ch === '5', 'with its channel');
M.m.connect('tr:tdrums', 'out@theo:Drum: 1', true); await flat(); ok(T.m.link('tr:tdrums', 'out:Drum: 1').on, 'a colon in a name is no trouble');
M.m.connect('clock', 'out@theo:Moog', true); await flat(); ok(T.m.set.to.join() === 'Moog', 'the clock too');
S.applyOp(p, { t: 'note', id: 'tbass', k: '4:0', v: { v: 1, l: 1 } });
const n0 = lines.length; T.sent.length = 0; tr = { playing: true, anchor: now + 100, step: 0, bpm: 120 }; for (const u of [M, T]) u.m.moved();
for (let i = 0; i < 80; i++) { now += 25; T.m.tick(); M.m.tick(); }
ok(T.notes().some(x => x.startsWith('Moog 148/')) && T.sent.some(x => x.b[0] === 0xF8) && lines.length === n0, 'his own computer plays it, with nothing sent over the network');
tr = { ...tr, playing: false }; for (const u of [M, T]) { u.m.moved(); u.m.tick(); }
M.m.connect('in@theo:Pads', 'tr:tbass', true); await flat();
ok(M.m.link('in@theo:Pads', 'tr:tbass').on && T.m.link('in:Pads', 'tr:tbass').on, 'a friend’s keyboard to a track');
T.key([0x90, 60, 100]); ok(T.played.at(-1) === 'tbass', 'and it plays that track'); T.key([0x80, 60, 0]);
ok(M.m.link('in@theo:Pads', 'clock') === null && T.m.link('in@theo:Pads', 'clock') === null, 'the clock can only come from a device of the host');

// Keyboard here, synth there
T.sent.length = 0; M.m.connect('in:Keys', 'out@theo:Moog', true); await flat();
ok(M.m.link('in:Keys', 'out@theo:Moog').on, 'my keyboard to his synth');
M.key([0x91, 62, 90]); M.key([0xB1, 1, 40]); M.key([0x81, 62, 0]); M.key([0xF8]);
ok(T.notes().join() === 'Moog 145/62/90,Moog 177/1/40,Moog 129/62/0', 'keys and knobs arrive, on their channel');
T.sent.length = 0; M.key([0x90, 64, 90]); M.m.connect('in:Keys', 'out@theo:Moog', false); await flat();
ok(T.notes().at(-1) === 'Moog 128/64/0' && !M.m.cross.length, 'taken apart with a key down: the note ends');

// Two others, connected by a third
await X.m.sharing(true); await flat();
M.m.connect('in@sam:Seq', 'out@theo:Moog', true); await flat();
ok(X.m.cross.length === 1 && M.m.link('in@sam:Seq', 'out@theo:Moog').on && T.m.link('in@sam:Seq', 'out:Moog').on, 'his sequencer to his friend’s synth, connected by somebody else');
T.sent.length = 0; X.key([0x90, 50, 90]); ok(T.notes().join() === 'Moog 144/50/90', 'and it plays');
T.m.connect('in@sam:Seq', 'out:Moog', false); await flat();
ok(!X.m.cross.length && T.notes().at(-1) === 'Moog 128/50/0', 'the owner of the synth can take it apart');
T.m.connect('in@sam:Seq', 'out:Moog', true); await flat(); ok(X.m.cross.length === 1, 'and connect it');

// Leaving, unsharing, unplugging
T.sent.length = 0; X.key([0x90, 51, 90]); X.inRoom = false; users = users.slice(0, 2); for (const u of [M, T, X]) u.m.usersChanged(); await flat();
ok(T.notes().at(-1) === 'Moog 128/51/0', 'someone leaves with a key down: the note ends');
ok(!M.m.peers.has('sam') && !X.m.cross.length && !X.m.share && !X.m.peers.size, 'their devices go, and in the next room they are asked again');
M.m.connect('in:Keys', 'out@theo:Moog', true); M.key([0x90, 70, 90]); T.sent.length = 0; await T.m.sharing(false); await flat();
ok(T.notes().at(-1) === 'Moog 128/70/0' && !M.m.cross.length && !M.m.peers.size, 'sharing off: the note ends and the connection goes');
M.key([0x90, 71, 90]); ok(T.notes().length === 1, 'nothing plays it any more');
await T.m.sharing(true); await flat(); M.m.connect('in:Keys', 'out@theo:Moog', true);
T.access.outputs.delete(0); await T.m.scan(); await flat(); ok(!M.m.cross.length && !M.m.peers.get('theo').outputs.includes('Moog'), 'an unplugged synth is gone for everybody');

// Bad manners
const before = JSON.stringify(T.m.set) + T.sent.length;
for (const d of [null, 5, 'x', [], {}, { c: 1 }, { c: [] }, { c: ['in:Nope', 'tr:tbass', true] }, { c: ['tr:nope', 'out:Drum: 1', true] }, { c: ['tr:__proto__', 'out:Drum: 1', true] }, { c: ['clock', 'out:Nope', true] }, { c: ['clock', 'out@mia:Synth', true] },
    { c: ['in@mia:Keys', 'out:Drum: 1', true] }, { c: ['in:Pads', 'out@nobody:X', true] }, { c: ['in:Pads', 'out@theo:Drum: 1', true] }, { c: [{}, 'clock', true] }, { m: [] }, { m: ['Nope', 0x90, 1, 1] }, { m: ['Drum: 1', 0xF0, 1, 1] }, { m: ['Drum: 1', 0xFF] },
    { m: ['Drum: 1', 0x90, 200, 1] }, { m: ['Drum: 1', 0x90, 1.5, 1] }, { m: ['Drum: 1', 0x90, 1, 1, 1] }, { m: ['Drum: 1', '144', 1, 1] }]) T.m.fromRoom('mia', d);
T.m.fromRoom('ghost', { c: ['clock', 'out:Drum: 1', true, null] }); T.m.fromRoom('ghost', { m: ['Drum: 1', 0x90, 1, 1] });
ok(JSON.stringify(T.m.set) + T.sent.length === before && !T.m.cross.length, 'odd messages, and people who are not here, do nothing');
now += 2000; T.sent.length = 0; for (let i = 0; i < 5000; i++) T.m.fromRoom('mia', { m: ['Drum: 1', 0xB0, 1, i % 128] });
ok(T.sent.length === 800, 'a flood is cut off'); now += 1001; T.m.fromRoom('mia', { m: ['Drum: 1', 0xB0, 1, 1] }); ok(T.sent.length === 801, 'for a second');
const bad = cleanPeer({ inputs: [1, 'a', 'x'.repeat(200)], outputs: 'no', routes: { __proto__x: [], tbass: [{ port: 'a', ch: 99 }, null, { port: 3 }] }, ins: null, thru: [{ from: 'a' }], cross: [{ from: 'a', to: 'b', user: 'c', evil: 1 }], from: {}, to: null });
ok(JSON.stringify(bad) === '{"inputs":["a"],"outputs":[],"routes":{"tbass":[{"port":"a","ch":16}]},"ins":{},"thru":[],"cross":[{"from":"a","to":"b","user":"c"}],"from":"","to":[]}', 'what somebody says about their devices is cleaned');
console.log('\n' + pass + ' passed');
process.exit();
