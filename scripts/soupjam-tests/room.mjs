import assert from 'node:assert/strict';
import { FakePeer, installDom, wait, killPeer, fakeAudioCtx, fakeStream } from './fakes.mjs';
const root = process.argv[2];
installDom(['screen-btn', 'stage-btn', 'stage', 'stage-grow', 'stage-close', 'stage-tiles', 'voice-btn']);
globalThis.window = { Peer: FakePeer };
const { Net, newKey } = await import(root + '/net.js');
const { Media } = await import(root + '/media.js');
let pass = 0; const ok = (c, m) => { assert.ok(c, m); pass++; console.log('  ok ' + m); };

function fakeHelper(log) {
    return {
        present: true, canControl: true, armed: null,
        async health() { return { control: true }; },
        async screens() { return [{ index: 0, x: 0, y: 0, w: 2560, h: 1440, primary: true }, { index: 1, x: 2560, y: 0, w: 1920, h: 1080, primary: false }]; },
        async keys() { return ['KeyA']; },
        async arm(screen, keys) { this.armed = { screen, keys }; log.push('arm ' + screen + ' ' + keys); return { ok: true }; },
        async disarm() { this.armed = null; log.push('disarm'); return { ok: true }; },
        async input(evs) { log.push(...evs.map(e => 'in ' + e.join(','))); return { ok: true, paused: false }; },
    };
}

const ctx = fakeAudioCtx();
function person(name) {
    const st = { name, status: [], knocks: [], users: [], project: { v: 1, bpm: 120, swing: 0, bars: 2, master: {}, tracks: {}, order: [] } };
    const app = {
        me: () => ({ name, color: '#8A5CF6' }), get project() { return st.project; }, transport: () => ({ playing: false, anchor: 0, step: 0, bpm: 120 }),
        sampleList: () => [], onUsers: l => { st.users = l; if (st.media) st.media.usersChanged(); }, onStatus: (s, d) => st.status.push(s + ':' + d),
        onKnocks: l => { st.knocks = l; }, adoptProject() {}, setTransport() {}, onPresence() {}, onChat() {}, onSample() {}, applyRemote() {},
        hostApply: o => o, hostTransport() {}, hostRetime() {}, onMedia: (f, d) => st.media && st.media.onMedia(f, d),
        onMidi: (f, d) => st.midi.push([f, d]), onPeer: p => { if (st.media) { st.media.attach(p); p.on('open', () => st.media.reconcile()); } }, onCtl: c => st.media && st.media.onCtl(c),
    };
    const net = new Net(app);
    st.net = net;
    st.hlog = [];
    st.midi = [];
    st.media = new Media({ helper: fakeHelper(st.hlog), me: () => ({ name, color: '#8A5CF6' }), myId: () => net.myId, users: () => (net.role === 'host' || net.role === 'guest' ? st.users : []), online: () => net.role === 'host' || net.role === 'guest', toast() {}, sendMedia: d => net.sendMedia(d), onLiveIn: (id, stream, n, on) => { st.live.set(id, n); st.on.set(id, on); }, onLiveOn: (id, on) => st.on.set(id, on), onLiveGone: id => st.live.delete(id), setFeedVol() {}, audioCtx: () => ctx });
    st.on = new Map();
    st.live = new Map();
    return st;
}
const last = st => st.status[st.status.length - 1];

const H = person('Mia'), A = person('Theo'), B = person('Sam'), X = person('Stranger');
ok(await H.net.host('ABCDEF'), 'host opens a room');
const key = H.net.invite.key;
ok(/^[a-f0-9]{32}$/.test(key) && H.net.invite.expires > Date.now(), 'host has a fresh invite key');

const pa = A.net.join('ABCDEF', 0, key);
await wait(40);
ok(A.net.role === 'connecting' && last(A) === 'waiting:ABCDEF', 'a good key waits at the door');
ok(H.knocks.length === 1 && H.knocks[0].name === 'Theo', 'host sees who knocks');
H.net.decide(H.knocks[0].id, true);
ok(await pa, 'host lets Theo in');
ok(A.net.role === 'guest' && A.net.invite && A.net.invite.key === key, 'guest is in and holds the invite');
ok(H.net.users.length === 2 && H.knocks.length === 0, 'room has two people');

ok(!(await X.net.join('ABCDEF', 0)), 'no key: refused');
ok(last(X) === 'denied:nokey', 'told it needs the whole link');
ok(!(await X.net.join('ABCDEF', 0, newKey())), 'wrong key: refused');
ok(last(X) === 'denied:old', 'told the link no longer works');
const px = X.net.join('ABCDEF', 0, key);
await wait(40);
H.net.decide(H.knocks[0].id, false);
ok(!(await px) && last(X) === 'denied:declined', 'host says no');
H.net.invite.expires = Date.now() - 1;
ok(!(await X.net.join('ABCDEF', 0, key)) && last(X) === 'denied:expired', 'expired link refused');
H.net.newInvite('30m');
await wait(20);
ok(A.net.invite.key === H.net.invite.key && H.net.invite.key !== key, 'new link reaches the guests');
ok(!(await X.net.join('ABCDEF', 0, key)) && last(X) === 'denied:old', 'old link stops working after a new one');
ok(H.net.users.length === 2, 'nobody slipped in');

const pb = B.net.join('ABCDEF', 0, H.net.invite.key);
await wait(40);
H.net.decide(H.knocks[0].id, true);
ok(await pb, 'Sam let in with the new link');

// A person at the door when the host goes away is told, not left waiting.
{
    const T = person('Temp'), W = person('Waiter');
    await T.net.host('WAITZZ');
    const pw = W.net.join('WAITZZ', 0, T.net.invite.key);
    await wait(40);
    killPeer(T.net.myId);
    ok((await Promise.race([pw, wait(3000).then(() => 'hung')])) === false && W.net.role === 'offline', 'a knock ends when the host leaves');
}

// ---- screen share ----
await H.media.startScreen();
await wait(60);
ok(H.media.sharing && H.media.mine.calls.size === 2, 'host calls both guests');
ok(A.media.tiles.has(H.net.myId) && B.media.tiles.has(H.net.myId), 'both guests show the host screen');
ok(H.media.tiles.has('me'), 'host sees its own share');
await A.media.startScreen();
await wait(60);
ok(H.media.tiles.has(A.net.myId) && B.media.tiles.has(A.net.myId), 'a guest share reaches host and the other guest directly');
// ---- the sound of a share ----
{
    const from = 'screen:' + A.net.myId, m = A.media.mine;
    ok(H.live.get(from) === "Theo's screen" && H.on.get(from) === true && B.on.get(from) === true, 'the sound of a share lands in the mix of everyone who watches');
    ok([...H.media.tiles.values()].every(t => t.video.muted), 'and the picture itself stays silent, so nobody hears it twice');
    const calls = [...m.calls.values()];
    await A.media.toggleSound(); await wait(30);
    ok(!m.soundOn && m.gain.gain.value === 0 && H.on.get(from) === false, 'sound off reaches everyone');
    await A.media.toggleSound(); await wait(30);
    ok(m.soundOn && m.gain.gain.value === 1 && H.on.get(from) === true && [...m.calls.values()].every((c, i) => c === calls[i]), 'sound on again, in the same calls');
    m.track.onended(); await wait(30);
    ok(!m.track && H.on.get(from) === false, 'a sound that ends by itself switches off for everyone');
    const pick = navigator.mediaDevices.getDisplayMedia, picture = m.stream.getVideoTracks()[0];
    navigator.mediaDevices.getDisplayMedia = async () => fakeStream(false);
    await A.media.toggleSound(); await wait(20);
    ok(!m.track && !m.soundOn && A.media.sharing, 'a second pick without sound changes nothing');
    fakeStream.leavesJamOut = false;
    navigator.mediaDevices.getDisplayMedia = pick;
    await A.media.toggleSound(); await wait(30);
    ok(m.track && m.own && !m.soundOn && H.on.get(from) === false, 'sound that would carry the jam itself starts off');
    fakeStream.leavesJamOut = true;
    m.track.onended(); await A.media.toggleSound(); await wait(30);
    ok(m.soundOn && !picture.stopped && H.on.get(from) === true && [...m.calls.values()].every((c, i) => c === calls[i]), 'sound can be added while people watch; picture and calls stay');
}
// ---- voice chat ----
{
    const v = 'voice:' + B.net.myId;
    await B.media.toggleVoice(); await wait(60);
    ok(H.live.get(v) === 'Sam' && A.live.get(v) === 'Sam' && !B.live.has(v), 'a voice reaches everyone else, and not the one who speaks');
    ok(B.media.voiceLevel() > 0, 'the speaker sees their own level');
    const mic = B.media.voiceOut.stream.getAudioTracks()[0];
    await B.media.toggleVoice();
    ok(mic.enabled === false && !mic.stopped && B.media.voiceLevel() === 0 && B.media.voiceOut.calls.size === 2, 'mute silences the microphone and keeps the calls');
    await B.media.toggleVoice();
    ok(mic.enabled === true, 'and unmute brings it back at once');
    B.media.stopVoice(); await wait(40);
    ok(mic.stopped && !H.live.has(v) && !A.live.has(v), 'stopping lets go of the microphone and ends it for everyone');
    const gum = navigator.mediaDevices.getUserMedia;
    navigator.mediaDevices.getUserMedia = async () => { throw Object.assign(new Error('no'), { name: 'NotAllowedError' }); };
    await B.media.toggleVoice();
    ok(!B.media.voiceOut, 'a refused microphone leaves voice off');
    navigator.mediaDevices.getUserMedia = gum;
}
// A stranger's call is dropped.
const fakeCall = { peer: 'pX', metadata: { kind: 'screen' }, closed: false, close() { this.closed = true; }, answer() { throw new Error('answered a stranger'); }, on() {} };
B.media._incoming(fakeCall);
ok(fakeCall.closed, 'a call from outside the room is hung up');
A.media.stopScreen();
await wait(40);
ok(!H.media.tiles.has(A.net.myId) && !B.media.tiles.has(A.net.myId), 'stopping removes the tile everywhere');

// ---- remote control ----
await wait(20);
const hid = H.net.myId;
A.media.control.ask(hid, true);
await wait(40);
ok(H.media.control.asks.has(A.net.myId), 'host sees Theo ask for control');
ok(A.media.control.stateFor(hid) === 'asking', 'Theo waits for an answer');
await H.media.control.answer(A.net.myId, true, true);
await wait(40);
ok(H.hlog.includes('arm 1 true'), 'helper armed on the shared screen (1920x1080 = screen 1), with keys');
ok(A.media.control.stateFor(hid) === 'on', 'Theo has control');
A.media.control._send(hid, [1, 0, '', 0.5, 0.25], [5, 0, 'KeyA', 0, 0], [1, 0, '', NaN, 1], [9, 0, '', 0, 0]);
await wait(40);
ok(H.hlog.includes('in 1,0,,0.5,0.25') && H.hlog.includes('in 5,0,KeyA,0,0'), 'moves and keys reach the helper');
ok(!H.hlog.some(l => l.startsWith('in 9') || l.includes('NaN')), 'bad events are dropped');
// Sam opens his own channel and tries to send input without a grant.
const bconn = B.net.peer.connect(hid, { metadata: { kind: 'ctl' } });
await wait(30);
const before = H.hlog.length;
bconn.send({ t: 'in', ev: [[1, 0, '', 0.1, 0.1]] });
await wait(30);
ok(H.hlog.length === before, 'input from someone without a grant is ignored');
B.media.control.ask(hid, true);
await wait(40);
ok(B.media.control.stateFor(hid) === null && !H.media.control.asks.has(B.net.myId), 'a second person is told someone else has control');
H.media.control.stop('host');
await wait(40);
ok(H.hlog[H.hlog.length - 1] === 'disarm' && A.media.control.stateFor(hid) === null, 'Stop disarms the helper and ends it for Theo');
A.media.control.ask(hid, false);
await wait(30);
await H.media.control.answer(A.net.myId, true, false);
await wait(30);
const mark = H.hlog.length;
A.media.control._send(hid, [5, 0, 'KeyA', 0, 0], [1, 0, '', 0.9, 0.9]);
await wait(30);
ok(H.hlog.includes('arm 1 false') && !H.hlog.slice(mark).some(l => l.startsWith('in 5')) && H.hlog.slice(mark).includes('in 1,0,,0.9,0.9'), 'mouse-only grant drops keys and keeps the mouse');
H.media.stopScreen();
await wait(40);
ok(H.hlog[H.hlog.length - 1] === 'disarm' && !H.media.control.grant, 'stopping the share ends control');
await H.media.startScreen();
await wait(60);

// Control not allowed yet: the helper asks the owner first, and nothing is armed before that.
{
    const h = H.media.control.helper, tid = A.net.myId;
    let settle;
    h.canControl = false; h.canAllow = true;
    h.allowControl = () => new Promise((yes, no) => { settle = { yes: () => { h.canControl = true; yes(); }, no: () => no(Object.assign(new Error('no'), { status: 403 })) }; });
    const m0 = H.hlog.length;
    A.media.control.ask(hid, true); await wait(40);
    let done = H.media.control.answer(tid, true, true); await wait(30);
    ok(settle && H.hlog.length === m0 && !H.media.control.grant, 'yes in the page alone arms nothing: the helper asks too');
    settle.no(); await done; await wait(30);
    ok(A.media.control.stateFor(hid) === null && !H.media.control.grant && H.hlog.length === m0, 'no in the helper window is a no');
    A.media.control.ask(hid, true); await wait(40);
    done = H.media.control.answer(tid, true, true); await wait(20);
    A.media.control.end(hid); await wait(250);
    settle.yes(); await done; await wait(30);
    ok(!H.media.control.grant && !H.hlog.slice(m0).some(l => l.startsWith('arm')), 'the asker gave up meanwhile: nothing is armed');
    h.canControl = false;
    A.media.control.ask(hid, true); await wait(40);
    done = H.media.control.answer(tid, true, true); await wait(20);
    settle.yes(); await done; await wait(30);
    ok(H.media.control.grant && A.media.control.stateFor(hid) === 'on', 'yes in both: Theo has control');
    H.media.control.stop('host'); await wait(30);
    h.canControl = h.canAllow = false;
    A.media.control.ask(hid, true); await wait(40);
    ok(H.media.control.need === 'Theo' && A.media.control.stateFor(hid) === null, 'no helper: the sharer is told what is missing');
    H.media.control.need = ''; h.canControl = true;
    const was = H.media.mine.surface;
    H.media.mine.surface = 'window';
    A.media.control.ask(hid, true); await wait(40);
    ok(!H.media.control.asks.size, 'a shared window cannot be controlled');
    H.media.mine.surface = '';
    A.media.control.ask(hid, true); await wait(40);
    ok(H.media.control.asks.size === 1, 'a browser that does not say what is shared: the person decides');
    A.media.control.end(hid); await wait(250);
    H.media.mine.surface = was;
}

// Two screens of the same size: the sharer says which one.
H.media.control.helper.screens = async () => [{ index: 0, x: 0, y: 0, w: 1920, h: 1080, primary: true }, { index: 1, x: 1920, y: 0, w: 1920, h: 1080, primary: false }];
A.media.control.ask(hid, false);
await wait(40);
await H.media.control.answer(A.net.myId, true, false);
await wait(20);
ok(H.media.control.asks.get(A.net.myId).choose && !H.media.control.grant, 'two same-size screens: the sharer is asked which one');
await H.media.control.answer(A.net.myId, true, false, 1);
await wait(30);
ok(H.media.control.grant && H.media.control.grant.screen === 1 && H.hlog.includes('arm 1 false'), 'the picked screen is armed');
H.media.control.stop('host');
await wait(30);

// ---- live sound (a friend's Reason) ----
ok(B.media.startLive(fakeStream(false), 'CABLE Output') === true, 'Sam starts sending live sound');
await wait(60);
ok(H.live.get(B.net.myId) === 'Sam' && A.live.get(B.net.myId) === 'Sam', 'host and Theo hear Sam live');
ok(B.media.liveCount() === 2, 'Sam sees two listeners');
B.media.stopLive();
await wait(40);
ok(!H.live.has(B.net.myId) && !A.live.has(B.net.myId), 'stopping ends it for everyone');
B.media.startLive(fakeStream(false), 'CABLE Output');
await wait(60);

// ---- the host leaves: Theo takes over, Sam gets back in without asking ----
const hostId = H.net.myId;
killPeer(hostId);
await wait(4500);
ok(A.net.role === 'host', 'earliest guest becomes host');
await wait(3500);
ok(B.net.role === 'guest' && A.knocks.length === 0, 'Sam reconnects by himself, no knock');
ok(!B.media.tiles.has(hostId), 'old host tile is gone');
await wait(2500);
ok(A.live.get(B.net.myId) === 'Sam', 'live sound carries on to the new host');

// ---- MIDI between members ----
{
    const HM = person('Ida'), G1 = person('Gus'), G2 = person('Pia'), out = person('Outside');
    await HM.net.host('MDMD22');
    for (const g of [G1, G2]) { const j = g.net.join('MDMD22', 0, HM.net.invite.key); await wait(40); HM.net.decide(HM.knocks[0].id, true); await j; }
    out.net.join('MDMD22', 0, HM.net.invite.key); await wait(40);
    const got = () => [HM, G1, G2, out].map(x => x.midi.splice(0).map(m => m[0] + ':' + m[1].n).join()), id = G1.net.myId, hid = HM.net.myId;
    G1.net.sendMidi(G2.net.myId, { n: 1 }); await wait(20); ok(JSON.stringify(got()) === JSON.stringify(['', '', id + ':1', '']), 'MIDI from guest to guest reaches only that one');
    G1.net.sendMidi(hid, { n: 2 }); await wait(20); ok(JSON.stringify(got()) === JSON.stringify([id + ':2', '', '', '']), 'to the host too');
    G1.net.sendMidi('', { n: 3 }); await wait(20); ok(JSON.stringify(got()) === JSON.stringify([id + ':3', '', id + ':3', '']), 'or everybody else, but not who still waits at the door');
    HM.net.sendMidi(G1.net.myId, { n: 4 }); HM.net.sendMidi('', { n: 5 }); await wait(20); ok(JSON.stringify(got()) === JSON.stringify(['', hid + ':4,' + hid + ':5', hid + ':5', '']), 'and from the host');
    for (const m of [{ to: 5, data: {} }, { to: '' }, { to: '', data: 'x' }, { to: '', data: { n: 'x'.repeat(30000) } }]) G1.net.hostConn.send({ type: 'midi', ...m });
    out.net.hostConn.send({ type: 'midi', to: '', data: { n: 6 } });
    await wait(20); ok(got().every(x => !x), 'odd or huge ones, and those from outside, go nowhere');
}

// ---- a shaky line to the broker ----
const H2 = person('Ana'), G = person('Ben');
await H2.net.host('BRKR22');
const key2 = H2.net.invite.key;
FakePeer.fail = ['network'];
let going = G.net.join('BRKR22', 0, key2);
await wait(1200);
ok(H2.knocks.length === 1 && last(G).startsWith('waiting'), 'one failed try at the broker does not end a join');
const line = G.net.peer, id2 = line.id;
line.dropBroker();
await wait(50);
ok(last(G).startsWith('waiting'), 'losing the broker while waiting at the door does not end it');
H2.net.decide(H2.knocks[0].id, true);
ok(await going === true && G.net.role === 'guest', 'and the host can still let them in');
await wait(1700);
ok(line.open && line.id === id2, 'the guest goes back to the broker by itself, under the same id');
H2.net.peer.dropBroker();
await wait(1700);
ok(H2.net.peer.open && H2.net.role === 'host' && H2.users.length === 2, 'so does the host, and nobody is thrown out');
const L = person('Lou');
FakePeer.fail = ['network', 'network', 'network'];
ok(await L.net.join('BRKR22', 0, key2) === false && /0\.peerjs\.com.*network.*ad blocker/.test(last(L)), 'three failed tries: says what could not be reached and why');
FakePeer.fail = ['browser-incompatible'];
ok(await L.net.join('BRKR22', 0, key2) === false && /WebRTC/.test(last(L)), 'a browser without WebRTC is told so at once');
FakePeer.fail = [];
console.log(pass + ' passed');
process.exit(0);
