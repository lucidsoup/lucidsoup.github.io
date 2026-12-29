// Locked tracks: which changes are refused, and from whom. node locks.mjs file:///…/soupjam
import assert from 'node:assert/strict';
const { applyOp, lockedFor, newProject, sanitizeProject, makeTrack } = await import(process.argv[2] + '/state.js?v=5');
let pass = 0; const ok = (c, m) => { assert.ok(c, m); pass++; console.log('  ok ' + m); };
const p = newProject(), id = 'tbass';
applyOp(p, { t: 'lock', id, lock: { id: 'mia', name: 'Mia', evil: 1 } });
ok(JSON.stringify(p.tracks[id].lock) === '{"id":"mia","name":"Mia"}', 'a lock is an id and a name');
const changes = [
    { t: 'set', path: 'tr.tbass.p.cutoff', v: 1 }, { t: 'set', path: 'tr.tbass.mix.vol', v: 0 }, { t: 'set', path: 'tr.tbass.name', v: 'x' }, { t: 'set', path: 'tr.tbass.mute', v: true },
    { t: 'note', id, k: '1:1', v: null }, { t: 'clear', id }, { t: 'del', id }, { t: 'plug', id, slot: 0, pl: null }, { t: 'pv', id, slot: 0, k: 1, v: 1 }, { t: 'sample', id, sid: 's1' }, { t: 'by', id, by: 'theo' }, { t: 'loop', id, loop: null },
];
ok(changes.every(o => lockedFor(p, o, 'theo') === p.tracks[id]), 'every change by somebody else is refused');
ok(changes.every(o => !lockedFor(p, o, 'mia')), 'none by the one who locked it');
ok(!lockedFor(p, { t: 'set', path: 'bpm', v: 100 }, 'theo') && !lockedFor(p, { t: 'clear', id: 'tkeys' }, 'theo'), 'the tempo and other tracks stay free');
p.tracks[id].by = 'theo';
ok(!lockedFor(p, { t: 'loop', id, loop: null }, 'theo'), 'the computer that plays its plug-in still sends the sound');
ok(!lockedFor(p, null, 'x') && !lockedFor(p, { t: 'set', path: 'tr.__proto__.name' }, 'x') && !lockedFor(p, { t: 'del', id: 'constructor' }, 'x'), 'strange ops do no harm');
ok(sanitizeProject(structuredClone(p)).tracks[id].lock.name === 'Mia', 'someone who joins later gets the locks');
const real = structuredClone(p.tracks[id]), q = structuredClone(p);
applyOp(q, { t: 'clear', id }); applyOp(q, { t: 'track', track: real, at: 1 });
ok(Object.keys(q.tracks[id].notes).length === Object.keys(real.notes).length && q.order.join() === p.order.join(), 'a refused change is put right');
applyOp(q, { t: 'del', id }); applyOp(q, { t: 'track', track: real, at: 1 });
ok(q.order.join() === p.order.join(), 'a deleted track comes back in its place');
applyOp(p, { t: 'lock', id, lock: null });
ok(p.tracks[id].lock === null && !lockedFor(p, changes[0], 'theo'), 'unlocked: free again');
ok(makeTrack('drum').lock === null, 'a new track is unlocked');
console.log('\n' + pass + ' passed');
