// The live sound of MIDI device tracks. node gear.mjs file:///…/soupjam
import assert from 'node:assert/strict';
const { Gear, guess } = await import(process.argv[2] + '/gear.js?v=1');
let pass = 0; const ok = (c, m) => { assert.ok(c, m); pass++; console.log('  ok ' + m); };
const D = (deviceId, label) => ({ deviceId, label });
const all = [D('mic', 'Microphone Array (Realtek)'), D('digi', 'Digitakt (2- Elektron Digitakt)'), D('sp', 'Line (SP-404MKII)'), D('if', 'Line In (USB Audio Interface)')];
ok(guess('Elektron Digitakt', all).deviceId === 'digi' && guess('SP-404MKII MIDI 1', all).deviceId === 'sp', 'a device that brings its own input is found by name');
ok(!guess('Arturia BeatStep Pro', all) && !guess('USB MIDI Interface', all) && !guess('Digitakt', [...all, D('x', 'Digitakt 2')]), 'nothing is guessed from words like USB, or between two');

const drawer = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) }; };
function studio(store = drawer(), devs = all) {
    const s = { told: [], sending: false, room: true, fails: false, opened: 0, ports: { t1: 'Elektron Digitakt', t2: 'MicroFreak', t3: 'JU-06A' }, names: { t1: 'DIGI', t2: 'FREAK', t3: 'JUNO' } };
    const strips = new Map([['in1', { set: { b: false, a1: false } }]]);
    s.strips = strips;
    s.desk = { strips, strip: (k, o) => strips.set(k, { name: o.name, set: { b: false, a1: false } }), set: (k, w, v) => { strips.get(k).set[w] = v; }, drop: k => strips.delete(k) };
    s.inputs = [{ key: 'in1', inp: { live: false, settings: { device: '' } } }];
    s.gear = new Gear({ desk: s.desk, inputs: s.inputs, make: () => ({ live: false, settings: {}, onChange() {}, level: () => 0.5, dispose() { this.live = false; this.gone = true; } }),
        open: async (dev, e) => { s.opened++; await new Promise(r => setTimeout(r, 5)); if (s.fails) return false; e.inp.live = true; e.inp.label = dev; e.inp.settings.device = dev; return true; },
        port: id => s.ports[id] || '', name: id => s.names[id] || '', devices: async () => devs, allow: async () => {}, start: () => (s.sending = s.room), stop: () => { if (![...strips.values()].some(x => x.set.b)) s.sending = false; }, toast: t => s.told.push(t), changed() {} }, store);
    return s;
}
const keep = drawer(), s = studio(keep), g = s.gear;
ok(await g.live('t1', true) && g.isLive('t1') && s.sending && s.strips.get('gear:1').name === 'DIGI', 'one push and the Digitakt is live, on its own strip');
ok(!(await g.live('t2', true)) && /choose/.test(s.told.at(-1)) && !g.isLive('t2') && s.opened === 1, 'an input nobody chose is never sent: it could be the microphone');
await g.choose('t2', 'if'); await g.choose('t3', 'if');
ok((await Promise.all([g.live('t2', true), g.live('t3', true)])).every(Boolean) && s.opened === 2 && g.of('t2') === g.of('t3') && s.strips.get(g.of('t2').key).name === 'FREAK + JUNO', 'two devices on one input share it');
await g.live('t2', false); ok(g.isLive('t3') && s.sending, 'one of them stops, the other goes on');
await g.live('t3', false); ok(s.inputs.length === 2 && g.isLive('t1') && s.sending, 'the last one closes the input');
await g.choose('t1', 'sp'); ok(g.isLive('t1') && g.of('t1').dev === 'sp' && s.inputs.length === 2, 'another input while live: it goes on from there');
delete s.names.t1; g.tidy(); ok(s.inputs.length === 1 && !s.sending && !s.strips.has('gear:1'), 'the track is deleted: nothing is sent any more');
ok(await studio(keep).gear.choice('t2') === 'if' && await studio(keep, [D('new', all[3].label)]).gear.choice('t2') === 'new' && await studio(keep, []).gear.choice('t2') === null, 'the choice is remembered, also when the input comes back under another id');
{
    const x = studio(); x.fails = true; ok(!(await x.gear.live('t1', true)) && x.inputs.length === 1 && x.strips.size === 1, 'an input that does not open leaves nothing behind');
    x.fails = false; x.room = false; ok(!(await x.gear.live('t1', true)) && x.inputs.length === 1, 'outside a room nothing opens for good');
    x.room = true; x.inputs[0].inp = { live: true, settings: { device: 'digi' } }; x.strips.get('in1').set.b = true;
    ok(await x.gear.live('t1', true) && !x.strips.get('in1').set.b, 'the same input under Audio in is not sent twice');
    const e = x.gear.of('t1'); e.inp.live = false; e.inp.onChange(); ok(x.inputs.length === 1 && /gone/.test(x.told.at(-1)), 'the cable is pulled out: it says so and lets go');
    const r = await x.gear.open('t1', 'digi'), letGo = x.gear.hold(r); x.gear.tidy(true); ok(x.inputs.length === 2, 'an input that is recorded from stays'); letGo(); ok(x.inputs.length === 1, 'and closes after the take');
}
console.log('\n' + pass + ' passed'); process.exit(0);
