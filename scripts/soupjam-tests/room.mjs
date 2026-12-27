import assert from 'node:assert/strict';
import { FakePeer, installDom, wait, killPeer } from './fakes.mjs';
const root = process.argv[2];
installDom(['screen-btn', 'stage-btn', 'stage', 'stage-grow', 'stage-close', 'stage-tiles']);
globalThis.window = { Peer: FakePeer };
const { Net, newKey } = await import(root + '/net.js');
const { Media } = await import(root + '/media.js');
let pass = 0; const ok = (c, m) => { assert.ok(c, m); pass++; console.log('  ok ' + m); };

function person(name) {
    const st = { name, status: [], knocks: [], users: [], project: { v: 1, bpm: 120, swing: 0, bars: 2, master: {}, tracks: {}, order: [] } };
    const app = {
        me: () => ({ name, color: '#8A5CF6' }), get project() { return st.project; }, transport: () => ({ playing: false, anchor: 0, step: 0, bpm: 120 }),
        sampleList: () => [], onUsers: l => { st.users = l; if (st.media) st.media.usersChanged(); }, onStatus: (s, d) => st.status.push(s + ':' + d),
        onKnocks: l => { st.knocks = l; }, adoptProject() {}, setTransport() {}, onPresence() {}, onChat() {}, onSample() {}, applyRemote() {},
        hostApply: o => o, hostTransport() {}, hostRetime() {}, onMedia: (f, d) => st.media && st.media.onMedia(f, d),
        onPeer: p => { if (st.media) { st.media.attach(p); p.on('open', () => st.media.reconcile()); } }, onCtl: c => st.media && st.media.onCtl(c),
    };
    const net = new Net(app);
    st.net = net;
    st.media = new Media({ me: () => ({ name, color: '#8A5CF6' }), myId: () => net.myId, users: () => (net.role === 'host' || net.role === 'guest' ? st.users : []), online: () => net.role === 'host' || net.role === 'guest', toast() {}, sendMedia: d => net.sendMedia(d), onLiveIn: (id, stream, n) => { st.live.set(id, n); }, onLiveGone: id => st.live.delete(id) });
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

// ---- screen share ----
await H.media.startScreen();
await wait(60);
ok(H.media.sharing && H.media.mine.calls.size === 2, 'host calls both guests');
ok(A.media.tiles.has(H.net.myId) && B.media.tiles.has(H.net.myId), 'both guests show the host screen');
ok(H.media.tiles.has('me'), 'host sees its own share');
await A.media.startScreen();
await wait(60);
ok(H.media.tiles.has(A.net.myId) && B.media.tiles.has(A.net.myId), 'a guest share reaches host and the other guest directly');
// A stranger's call is dropped.
const fakeCall = { peer: 'pX', metadata: { kind: 'screen' }, closed: false, close() { this.closed = true; }, answer() { throw new Error('answered a stranger'); }, on() {} };
B.media._incoming(fakeCall);
ok(fakeCall.closed, 'a call from outside the room is hung up');
A.media.stopScreen();
await wait(40);
ok(!H.media.tiles.has(A.net.myId) && !B.media.tiles.has(A.net.myId), 'stopping removes the tile everywhere');

// ---- live sound (a friend's Reason) ----
const { fakeStream } = await import('./fakes.mjs');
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
console.log(pass + ' passed');
process.exit(0);
