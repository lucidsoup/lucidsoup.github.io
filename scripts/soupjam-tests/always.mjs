// "Always let in": who comes in without asking, and who does not. node always.mjs file:///…/soupjam
import assert from 'node:assert/strict';
import { FakePeer, wait } from './fakes.mjs';
const root = process.argv[2];
globalThis.window = { Peer: FakePeer };
globalThis.localStorage ||= { getItem: () => null };
const { Net } = await import(root + '/net.js?v=16');
const { Passes } = await import(root + '/passes.js?v=1');
const S = await import(root + '/state.js?v=7');
let pass = 0; const ok = (c, m) => { assert.ok(c, m); pass++; console.log('  ok ' + m); };
const until = async (f, n = 400) => { for (let i = 0; i < n && !f(); i++) await wait(5); return !!f(); };
const drawer = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) }; };
function person(name, passes = new Passes(drawer())) {
    const st = { name, knocks: [], status: [], came: [], told: [], project: S.newProject(), passes };
    st.net = new Net({ passes, me: () => ({ name }), get project() { return st.project; }, transport: () => ({}), sampleList: () => [], onUsers() {}, onStatus: (s, d) => st.status.push(s + ':' + d),
        onKnocks: l => { st.knocks = l; }, adoptProject() {}, setTransport() {}, onPresence() {}, hostRetime() {}, applyRemote() {}, hostApply: o => o, hostTransport() {}, onChat() {}, onPass: (n, w) => st.came.push(n + '/' + w), onGotPass: n => st.told.push(n) });
    return st;
}
/** Tries to come in with the code alone: 'in', 'waiting', 'password' or why not. */
const walkIn = async (g, code) => { g.status.length = 0; g.net.join(code, 0, null); await until(() => /^(guest|denied|waiting|password|error)/.test(g.status.at(-1) || '')); const s = g.status.at(-1); return s.startsWith('guest') ? 'in' : s; };

const H = person('Mia'), T = person('Theo'), X = person('Sam');
await H.net.host('ABCDEF');
ok(await walkIn(T, 'ABCDEF') === 'denied:nokey', 'without a pass the code alone opens nothing');
const heard = []; const accept = H.net._hostAccept.bind(H.net); H.net.peer._h.connection = [c => { accept(c); c.on('data', m => heard.push(m)); }];
const p = T.net.join('ABCDEF', 0, H.net.invite.key);
ok(await until(() => H.knocks.length === 1) && H.knocks[0].keeps, 'the first time they knock');
ok(await H.net.decide(H.knocks[0].id, true, '', true) && await p && await until(() => T.told[0] === 'Mia'), '"Always let in" gives them a pass');
ok(H.net.isAlways(T.net.myId) && H.passes.given.length === 1 && T.passes.got.length === 1, 'and both sides keep it');

T.net.close(); await wait(30);
ok(await walkIn(T, 'ABCDEF') === 'in' && !H.knocks.length && H.came.at(-1) === 'Theo/Theo', 'they come back with the code alone, nobody is asked, and the host is told');
T.net.close(); H.net.close(); await wait(30);
await H.net.host('GHJKLM', false, { listed: false, password: 'soup' });
ok(await walkIn(T, 'GHJKLM') === 'in', 'also into the next jam, and past its password');
ok(!JSON.stringify(heard).includes(T.passes.got[0].pass), 'the pass never went over the line again');
ok(await walkIn(X, 'GHJKLM') === 'denied:nokey', 'somebody else still does not come in');

const other = person('Dee'); await other.net.host('NPQRST');
const Y = person('Theo', T.passes);
ok(await walkIn(Y, 'NPQRST') === 'denied:nokey', "a pass is for one host's jams only");

{   // a made-up proof, and one that was heard before
    const old = heard.find(m => m.pass)?.pass; assert.ok(old);
    for (const proof of [old, 'a'.repeat(32), H.passes.given[0].pass]) {
        const t = new FakePeer(); await wait(10); const c = t.connect('soupjam-GHJKLM'), got = []; c.on('data', m => got.push(m)); await wait(10);
        c.send({ type: 'hi', n: 'b'.repeat(32) }); await until(() => got.length); c.send({ type: 'hello', name: 'Theo', v: 2, pass: proof }); await until(() => got.length > 1);
        assert.equal(got.at(-1).type, 'denied'); t.destroy();
    }
    ok(true, 'a copied, made-up or bare pass opens nothing');
}
T.net.close(); await until(() => H.net.users.length === 1);
ok(await walkIn(T, 'GHJKLM') === 'in', 'in and out as often as they like');
ok(H.net.always(T.net.myId, false) && !H.passes.given.length, 'the host can end it');
T.net.close(); T.net = person('Theo', T.passes).net; const T2 = person('Theo', T.passes); await wait(30);
ok(await walkIn(T2, 'GHJKLM') === 'denied:nokey', 'and then it is over');

{   // removing somebody ends their pass too
    const q = X.net.join('GHJKLM', 0, H.net.invite.key); X.net.app.onStatus = s => { if (s === 'password') X.net.answerPassword('soup'); };
    await until(() => H.knocks.length); await H.net.decide(H.knocks[0].id, true, '', true); await q; await until(() => X.told.length);
    H.net.remove(X.net.myId); ok(!H.passes.given.length, 'removing somebody ends their pass');
}
{   // the host goes, and somebody hops to another jam while SoupJam still looks for the old one
    const A = person('Ann'), B = person('Ben'), C = person('Cat'), D = person('Dan');
    await A.net.host('STUVWX'); await D.net.host('YZABCD');
    for (const g of [B, C]) { const j = g.net.join('STUVWX', 0, A.net.invite.key); await until(() => A.knocks.length); await A.net.decide(A.knocks[0].id, true); await j; }
    A.net.leave(); await wait(20); A.net.close(); await until(() => C.net.migrating && B.net.migrating);
    for (const g of [B, C]) { const j = g.net.join('YZABCD', 0, D.net.invite.key); await until(() => D.knocks.length); await D.net.decide(D.knocks[0].id, true); await j; }
    await wait(5000);
    ok(D.net.users.length === 3 && [B, C].every(g => g.net.role === 'guest' && g.net.code === 'YZABCD' && !g.net.migrating), 'hopping to another jam is not undone by the search for the old one');
}
console.log('\n' + pass + ' passed'); process.exit(0);
