// The list of active rooms and room passwords. node rooms.mjs file:///…/soupjam
import assert from 'node:assert/strict';
import { FakePeer, wait } from './fakes.mjs';
const root = process.argv[2];
globalThis.window = { Peer: FakePeer };
globalThis.localStorage ||= { getItem: () => null };
const { Net } = await import(root + '/net.js?v=15');
const { Listing, findRooms, cleanRoom, SLOTS } = await import(root + '/rooms.js?v=6');
let pass = 0; const ok = (c, m) => { assert.ok(c, m); pass++; console.log('  ok ' + m); };
const until = async f => { for (let i = 0; i < 200 && !f(); i++) await wait(25); return !!f(); };

const all = [];
function person(name) {
    const st = { name, status: [], knocks: [], sent: [] };
    st.net = new Net({
        me: () => ({ name }), project: {}, transport: () => ({}), sampleList: () => [], onUsers() {}, onStatus: (s, d) => st.status.push(s + ':' + d),
        onKnocks: l => { st.knocks = l; }, adoptProject() {}, setTransport() {}, onPresence() {}, hostRetime() {},
    });
    st.last = () => st.status.at(-1);
    all.push(st);
    return st;
}
const H = person('Mia');
await H.net.host('ABCDEF', false, { listed: true, password: 'mush room' });
ok(H.net.door.listed && /^[a-f0-9]{32}$/.test(H.net.door.lock), 'a jam starts listed and with a password');
ok(!JSON.stringify(H.net.door).includes('mush'), 'the room keeps a derived lock, not the password');

const A = person('Theo');
const pa = A.net.join('ABCDEF', 0, null);
ok(await until(() => A.last() === 'password:'), 'a listed room asks a visitor without a key for the password');
ok(!H.knocks.length, 'no knock before the password');
await A.net.answerPassword('wrong');
ok(await until(() => A.last() === 'password:again') && !H.knocks.length, 'a wrong password is refused and can be tried again');
await A.net.answerPassword('mush room');
ok(await until(() => A.last() === 'waiting:ABCDEF'), 'the right one leads to the door');
ok(H.knocks[0].via === 'list', 'the host sees they came from the list');
H.net.decide(H.knocks[0].id, true);
ok(await pa && A.net.door.lock === H.net.door.lock, 'let in; the guest can carry the lock on as next host');

const B = person('Sam');
B.net.join('ABCDEF', 0, H.net.invite.key);
ok(await until(() => B.last() === 'password:'), 'an invite link needs the password too');
for (let i = 0; i < 5; i++) { const n = B.status.length; await B.net.answerPassword('no' + i); await until(() => B.status.length > n); }
ok(B.last() === 'denied:badpass', 'five wrong ones end it');

// Skipping the question, or replaying somebody else's answer, gets nobody in.
{
    const p = new FakePeer(); await wait(20);
    const c = p.connect('soupjam-ABCDEF'), got = [];
    c.on('data', m => got.push(m)); await wait(20);
    c.send({ type: 'hello', name: 'X' }); await until(() => got.length);
    c.send({ type: 'op', op: { t: 'set', path: 'bpm', v: 1 } });
    c.send({ type: 'hello', name: 'X' });
    c.send({ type: 'password', proof: H.net.door.lock });
    await until(() => got.length > 1);
    ok(got.every(m => m.type === 'password') && got[1].again && got[1].nonce !== got[0].nonce && !H.knocks.length, 'a made-up answer fails and the question changes');
    c.close();
}
H.net.wrong = Array(20).fill(Date.now());
const L = person('Late'); L.net.join('ABCDEF', 0, null);
ok(await until(() => L.last() === 'denied:locked'), 'many wrong passwords pause the door');
H.net.wrong = [];

await H.net.setDoor({ password: '' });
await wait(20);
ok(H.net.door.lock === null && A.net.door.lock === null && H.net.door.listed, 'password off, for the guests too, and still listed');
const C = person('Cy'); C.net.join('ABCDEF', 0, null);
ok(await until(() => C.last() === 'waiting:ABCDEF'), 'without a password a listed room can be knocked on');
H.net.decide(H.knocks[0].id, false);
await H.net.setDoor({ listed: false });
const D = person('Di'); D.net.join('ABCDEF', 0, null);
ok(await until(() => D.last() === 'denied:nokey'), 'off the list the code alone does not open');

// The list itself.
ok((await findRooms()).length === 0, 'no rooms: an empty list');
const states = [];
const l1 = new Listing(() => ({ code: 'ABCDEF', title: 'Late <b>soup</b>', host: 'Mia', people: 2, locked: true }), s => states.push(s));
const l2 = new Listing(() => ({ code: 'GHJKLM', title: '', host: 'Bo', people: 1, locked: false }));
l1.set(true); l2.set(true); await until(() => l1.peer && l2.peer);
const seen = [], rooms = await findRooms(r => seen.push(r.code));
ok(rooms.length === 2 && seen.length === 2, 'both rooms are found, and shown as they answer');
const r1 = rooms.find(r => r.code === 'ABCDEF');
ok(r1.title === 'Late <b>soup</b>' && r1.locked && r1.people === 2, 'with name, people and password');
l1.set(false);
ok((await findRooms()).map(r => r.code).join() === 'GHJKLM', 'a room that is taken off is gone');
const more = Array.from({ length: SLOTS }, () => { const l = new Listing(() => ({ code: 'NPQRST', host: 'x', people: 1 }), s => { l.state = s; }); l.set(true); return l; });
await until(() => more.some(l => l.state === 'full'));
ok(more.filter(l => l.state === 'on').length === SLOTS - 1 && more.filter(l => l.state === 'full').length === 1, 'when every place is taken the host is told');
for (const l of [...more, l2]) l.set(false);
ok(cleanRoom({ type: 'room', code: 'nope' }) === null && cleanRoom({ type: 'room', code: 'ABCDEF', people: 9e9, title: {}, host: 'a'.repeat(99) }).host.length === 20, 'strange answers are cleaned');
for (const p of all) p.net.close();
console.log('\n' + pass + ' passed');
process.exit(0);
