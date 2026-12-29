// The mixer: where strips go, cables that must not take the sound away, gate and comp.
// node desk.mjs file:///…/soupjam
import assert from 'node:assert/strict';
let pass = 0; const ok = (c, m) => { assert.ok(c, m); pass++; console.log('  ok ' + m); };
const store = new Map();
globalThis.localStorage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
let devices = [];
Object.defineProperty(globalThis, 'navigator', { value: { mediaDevices: { enumerateDevices: async () => devices } }, configurable: true });
globalThis.AudioContext = class { setSinkId() {} };
const param = () => ({ value: 0, setTargetAtTime(v) { this.value = v; } });
const node = kind => ({ kind, to: [], gain: param(), pan: param(), frequency: param(), Q: param(), channelCount: 2, connect(n) { this.to.push(n); return n; }, disconnect() { this.to = []; }, getFloatTimeDomainData() {}, stream: {} });
const ctx = () => { const c = { currentTime: 0, destination: node('out'), sink: '', async setSinkId(id) { if (id === 'gone') throw new Error('gone'); c.sink = id; } }; for (const k of ['Gain', 'BiquadFilter', 'Analyser', 'StereoPanner', 'MediaStreamDestination']) c['create' + k] = () => node(k); return c; };
const { Desk, isCable, isMirror, sameCable, realOutput, gainOf, sliderToDb, dbToSlider } = await import(process.argv[2] + '/desk.js?v=1');
const said = [], desk = () => { const d = new Desk({ toast: t => said.push(t), changed() {} }); d.start(ctx()); for (const n of ['in1', 'in2']) d.strip(n, { name: n, kind: 'in' }); d.strip('jam', { name: 'jam', kind: 'jam' }); return d; };
const wait = ms => new Promise(r => setTimeout(r, ms));

ok(['CABLE Output (VB-Audio Virtual Cable)', 'CABLE-A Output (VB-Audio Cable A)', 'BlackHole 2ch'].every(isCable) && !['Microphone (Realtek)', 'Voicemeeter Out B1 (VB-Audio Voicemeeter VAIO)', ''].some(isCable), 'knows a cable when it sees one');
ok(sameCable('CABLE Output (VB-Audio Virtual Cable)', 'Default - CABLE Input (VB-Audio Virtual Cable)') && sameCable('BlackHole 2ch', 'BlackHole 2ch') && !sameCable('CABLE-A Output (VB-Audio Cable A)', 'CABLE-B Input (VB-Audio Cable B)') && !sameCable('Mic (USB)', 'Mic (USB)'), 'and which two ends belong together');
ok(isMirror('Stereo Mix (Realtek(R) Audio)') && !isMirror('Line In'), 'and an input that hears the speakers');
const o = (deviceId, label) => ({ kind: 'audiooutput', deviceId, label });
const HD = o('h', 'C27F390 (NVIDIA High Definition Audio)'), SP = o('s', 'Speakers (2- Realtek(R) Audio)'), CA = o('c', 'CABLE Input (VB-Audio Virtual Cable)');
ok(realOutput([o('default', 'Default - ' + CA.label), HD, CA, SP]) === SP && realOutput([o('communications', 'Communications - ' + HD.label), SP, HD]) === HD && realOutput([CA]) === null, 'finds the real speakers, not a monitor or a cable');
ok([0, 0.1, 0.5, 1].every(v => Math.abs(dbToSlider(sliderToDb(v)) - v) < 1e-9) && gainOf(-60) === 0 && gainOf(0) === 1, 'faders and sliders agree');

{   // the friend's case: a DAW through a cable, speakers still the default
    devices = [o('default', 'Default - ' + SP.label), SP, CA];
    const d = desk(), s = d.strips.get('in1');
    ok(!s.set.a1 && !s.set.b && d.strips.get('jam').set.a1, 'inputs start off, the jam on');
    await d.opened('in1', 'Microphone (USB)');
    ok(!s.set.a1 && s.sends.a1.gain.value === 0, 'a microphone is not played back');
    await d.opened('in1', 'CABLE Output (VB-Audio Virtual Cable)');
    ok(s.set.a1 && s.sends.a1.gain.value === 1 && d.outs.a1.dev === '', 'a cable is: nobody loses their own sound');
    d.set('in1', 'a1', false); await d.opened('in1', 'CABLE Output (VB-Audio Virtual Cable)');
    ok(!s.set.a1, 'unless they turned that off before');
    d.set('in1', 'a1', true); await wait(350);
    const again = desk(); await again.opened('in1', 'CABLE Output (VB-Audio Virtual Cable)');
    ok(again.strips.get('in1').set.a1, 'which is remembered');
}
{   // worse: the whole computer plays into the cable
    devices = [o('default', 'Default - ' + CA.label), o('communications', 'Communications - ' + SP.label), HD, SP, CA];
    const d = desk(); await d.opened('in1', 'CABLE Output (VB-Audio Virtual Cable)');
    ok(d.outs.a1.dev === 's' && d.ctx.sink === 's' && d.strips.get('in1').set.a1 && /Speakers/.test(said.at(-1)), 'A1 moves off the cable to the speakers, and says so');
    devices = [o('default', 'Default - ' + CA.label), CA];
    store.clear(); const e = desk(); await e.opened('in1', 'CABLE Output (VB-Audio Virtual Cable)');
    ok(!e.strips.get('in1').set.a1 && /sound settings/.test(said.at(-1)), 'with no speakers to be found it does not feed the cable to itself');
}
{
    store.clear(); const d = desk(), to = node('peer'), f = d.strip('voice:x', { name: 'Theo', kind: 'friend', save: 'voice:Theo' }), m = d.strip('mic', { name: 'mic', kind: 'mic', to });
    ok(m.sends.b.to[0] === to && m.sends.b.gain.value === 1 && m.sends.a1.gain.value === 0, 'the mic goes to the room and not to my own speakers');
    d.set('voice:x', 'b', true); ok(!f.set.b && !f.sends.b, "a friend's sound never goes back to the room");
    d.set('jam', 'b', true); ok(!d.strips.get('jam').set.b, 'nor does the jam');
    d.set('in1', 'b', true); d.set('voice:x', 'solo', true);
    ok(d.strips.get('jam').sends.a1.gain.value === 0 && f.sends.a1.gain.value === 1 && d.strips.get('in1').sends.b.gain.value === 1 && m.sends.b.gain.value === 1, 'solo is for my ears only');
    d.set('voice:x', 'solo', false); d.set('voice:x', 'vol', -200); d.set('voice:x', 'mute', true); d.set('voice:x', 'nonsense', 1);
    ok(f.set.vol === -60 && !('nonsense' in f.set) && d.strips.get('jam').sends.a1.gain.value === 1, 'values stay in range');
    await wait(350); d.drop('voice:x');
    const back = d.strip('voice:y', { name: 'Theo', kind: 'friend', save: 'voice:Theo' });
    ok(back.set.vol === -60 && !back.set.mute && !desk().strips.get('in1').set.b, 'a friend comes back as loud as before, never muted; B never comes back by itself');
    ok(await d.setDevice('a1', 'gone') === false && d.outs.a1.dev === '' && /default output/.test(said.at(-1)), 'an output that is gone does not take the sound with it');
    store.set('soupjam.desk.v1', '{"strips":[1],"outs":{"a1":{"vol":"x","dev":5}},"hear":7}'); ok(desk().outs.a1.vol === 0, 'broken settings are ignored');
}
{
    globalThis.AudioWorkletProcessor = class {}; globalThis.registerProcessor = () => {};
    const { Dynamics } = await import(process.argv[2] + '/desk-worklet.js?v=1');
    const run = (set, amp, secs = 0.6) => { const d = new Dynamics(48000); d.set(set); let pk = 0; for (let b = 0; b < secs * 375; b++) { const i = [0, 1].map(() => Float32Array.from({ length: 128 }, (_, n) => amp * Math.sin((b * 128 + n) * 0.13))), u = i.map(() => new Float32Array(128)); d.run(i, u); if (b > secs * 300) for (const x of u[1]) pk = Math.max(pk, Math.abs(x)); } return pk; };
    ok(Math.abs(run({ gate: 0, comp: 0 }, 0.5) - 0.5) < 0.01, 'gate and comp at 0 change nothing');
    ok(run({ gate: 5, comp: 0 }, 0.001) < 0.0001 && run({ gate: 5, comp: 0 }, 0.3) > 0.29, 'the gate shuts out hiss and lets playing through');
    const q = run({ gate: 0, comp: 8 }, 0.05), l = run({ gate: 0, comp: 8 }, 0.9);
    ok(l / q < 9 && l <= 1 && l > 0.2, 'the comp brings loud and quiet together: ' + (0.9 / 0.05) + '× becomes ' + (l / q).toFixed(1) + '×');
}
console.log('\n' + pass + ' passed');
