// Attacks on a room, and what becomes of them. node safe.mjs file:///…/soupjam [file:///…/an older soupjam]
import assert from 'node:assert/strict';
import { FakePeer, wait } from './fakes.mjs';
const root = process.argv[2], older = process.argv[3];
globalThis.window = { Peer: FakePeer };
globalThis.localStorage ||= { getItem: () => null };
const { Net, allowance, ownName, cleanPresence } = await import(root + '/net.js?v=16');
const S = await import(root + '/state.js?v=7');
const Old = older && (await import(older + '/net.js')).Net;
let pass = 0; const ok = (c, m) => { assert.ok(c, m); pass++; console.log('  ok ' + m); };
const until = async (f, n = 400) => { for (let i = 0; i < n && !f(); i++) await wait(5); return !!f(); };
function person(name, N = Net) {
    const st = { name, status: [], knocks: [], ops: [], odd: 0, users: [], project: S.newProject() };
    st.net = new N({
        me: () => ({ name }), get project() { return st.project; }, transport: () => ({}), sampleList: () => [], onUsers: l => { st.users = l; }, onStatus: (s, d) => st.status.push(s + ':' + d),
        onKnocks: l => { st.knocks = l; }, adoptProject: p => { st.project = p; }, setTransport() {}, onPresence() {}, hostRetime() {}, applyRemote: o => st.ops.push(o),
        hostApply: o => S.applyOp(st.project, o), hostTransport() {}, onChat() {}, onUnproven: () => { st.odd++; },
    });
    st.last = () => st.status.at(-1);
    return st;
}
const enter = async (host, guest, code) => { const p = guest.net.join(code, 0, host.net.invite.key); assert.ok(await until(() => host.knocks.length || guest.net.role === 'guest', 1600), 'knock'); if (host.knocks.length) host.net.decide(host.knocks[0].id, true); return p; };

{   // ops that reach for the page's own insides
    const p = S.newProject();
    for (const id of ['__proto__', 'constructor', 'toString', 'hasOwnProperty']) {
        for (const k of ['mute', 'name', 'color', 'mix.vol']) S.applyOp(p, { t: 'set', path: 'tr.' + id + '.' + k, v: k === 'mute' ? true : 'x' });
        for (const t of ['note', 'clear', 'lock', 'by', 'loop', 'del', 'plug', 'pv', 'sample', 'move']) S.applyOp(p, { t, id, k: '1:1', v: { l: 1, v: 1 }, lock: { id: 'x' }, by: 'x', loop: null, slot: 0, to: 0 });
    }
    S.sanitizeProject(JSON.parse('{"order":["__proto__"],"tracks":{"__proto__":{"type":"drum","id":"__proto__"}},"master":{"__proto__":1}}'));
    ok(!Object.keys(Object.prototype).length && ({}).mute === undefined && p.order.length === 3, 'no message changes what every object is made of');
    ok(S.applyOp(p, { t: 'set', path: 'tr.' + p.order[0] + '.mute', v: true }) && S.applyOp(p, { t: 'set', path: 'bpm', v: 99 }) && p.bpm === 99, 'and ordinary changes still work');
    ok(S.cleanText('Th\u202eeo\u200b\u2066', 20) === 'Theo', 'names cannot turn text around or hide marks');
}
const H = person('Mia'), A = person('Theo'), B = person('theo'), C = person('Sam');
await H.net.host('ABCDEF');
const heard = []; const accept = H.net._hostAccept.bind(H.net); H.net.peer._h.connection = [c => { accept(c); c.on('data', m => heard.push(m)); }];
ok(await enter(H, A, 'ABCDEF') && await enter(H, B, 'ABCDEF') && await enter(H, C, 'ABCDEF'), 'three friends come in');
ok(!JSON.stringify(heard).includes(H.net.invite.key), 'the invite key never went over the line');
ok(A.net.proven && !A.odd, 'the host proved it is the one who made the link');
ok(H.users.map(u => u.name).join() === 'Mia,Theo,theo 2,Sam' && ownName('Mia ', [{ name: 'mia' }]) === 'Mia  2'.replace('  ', ' '), 'nobody carries the name of somebody else: ' + H.users.map(u => u.name));

{   // somebody saw Sam's id and takes it when Sam is gone
    const id = C.net.myId; C.net.close(); await wait(30);
    const thief = new FakePeer(id); await wait(10);
    const c = thief.connect('soupjam-ABCDEF'), got = []; c.on('data', m => got.push(m)); await wait(10);
    c.send({ type: 'hello', name: 'Sam', v: 2, ticket: 'a'.repeat(32) }); await wait(30);
    ok(got.at(-1)?.type === 'denied' && !H.users.some(u => u.id === id), "someone's id without their ticket opens nothing");
    thief.destroy();
}
{   // a flood
    const n = H.net.app.hostApply; let took = 0; H.net.app.hostApply = (...a) => { took++; return n(...a); };
    for (let i = 0; i < 4000; i++) A.net.sendOp({ t: 'set', path: 'swing', v: 0.1 });
    await wait(60);
    ok(took >= 1500 && took < 2500, 'a flood is cut off: ' + took + ' of 4000');
    A.ops.length = 0; ok(await until(() => A.ops.some(o => o.t === 'track'), 700), 'and the sender then gets the song as it is');
    H.net.app.hostApply = n;
    let t = 0; const may = allowance({ op: [10, 5], other: [1, 1] }, () => t), q = k => Array.from({ length: k }, () => may('op')).filter(Boolean).length;
    ok(q(9) === 5 && (t += 300, q(9)) === 3 && may('__proto__') && !may('constructor'), 'the rate fills up again with time; unknown kinds share one small one');
    ok(JSON.stringify(cleanPresence({ track: 'x'.repeat(5000), r: '7', s: {}, on: 1, more: 'z' })) === JSON.stringify({ track: 'x'.repeat(20), r: 7, s: 0, on: false }), 'a pointer is a pointer and nothing more');
}
{   // out
    const link = H.net.invite.key, theo = H.users.find(u => u.name === 'theo 2');
    ok(!A.net.remove?.(theo.id) && H.net.remove(theo.id), 'the host, and only the host, can remove someone');
    ok(await until(() => B.last() === 'denied:removed') && H.users.length === 2 && A.users.length === 2, 'who is removed is told, and gone for everyone');
    ok(H.net.invite.key !== link && await until(() => A.net.invite.key === H.net.invite.key), 'the link they had is dead; the others have the new one');
    B.net.join('ABCDEF', 0, link); ok(await until(() => B.last() === 'denied:old'), 'and they do not get back in with it');
}
{   // the host leaves, and a stranger who knows the code is quicker than the heir
    const D = person('Dee'); await enter(H, D, 'ABCDEF'); await until(() => A.users.length === 3);
    H.net.close();
    const fake = new FakePeer('soupjam-ABCDEF'); await wait(10);
    let asked = 0, key = false;
    fake.on('connection', c => c.on('data', m => {
        asked++; if (JSON.stringify(m).includes(A.net.invite.key)) key = true;
        if (m.type === 'hi') c.send({ type: 'hi', n: 'b'.repeat(32), p: 'c'.repeat(32) });
        c.send({ type: 'welcome', you: {}, users: [{ id: 'soupjam-ABCDEF', name: 'Mia' }], project: { hacked: true }, hostNow: 0 });
    }));
    ok(await until(() => asked > 1, 900) && D.net.role !== 'guest' && !D.project.hacked && !key, 'a stranger in the host\'s place is not followed, and learns no key');
    fake.destroy();
    ok(await until(() => A.net.role === 'host' && D.net.role === 'guest', 2500) && D.net.proven, 'once they are gone, the real next host takes over and everyone is back by themselves');
    ok(A.users.map(u => u.name).join() === 'Theo,Dee' && !A.knocks.length, 'with their own ticket, so nobody has to ask again');
    A.net.close(); D.net.close();
}
if (Old) {
    const oh = person('OldHost', Old), n1 = person('New'); await oh.net.host('GHJKLM');
    ok(await enter(oh, n1, 'GHJKLM') && await until(() => n1.odd === 1), 'a new SoupJam still joins an older host, and says what it could not check');
    n1.net.close(); oh.net.close(); await wait(20);
    const nh = person('NewHost'), og = person('OldGuest', Old); await nh.net.host('NPQRST');
    ok(await enter(nh, og, 'NPQRST') && nh.users.length === 2 && nh.users[1].th === undefined, 'an older SoupJam still joins a new host');
    og.net.sendOp({ t: 'set', path: 'bpm', v: 77 }); ok(await until(() => nh.project.bpm === 77), 'and plays along');
    ok(nh.net.remove(og.net.myId) && await until(() => nh.users.length === 1), 'and can be removed');
    og.net.close(); nh.net.close();
}
console.log('\n' + pass + ' passed');
process.exit(0);
