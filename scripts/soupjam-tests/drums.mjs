// Every drum has its own channel: what it accepts, and older songs. node drums.mjs file:///…/soupjam
import assert from 'node:assert/strict';
const { applyOp, newProject, sanitizeProject, makeTrack, lockedFor } = await import(process.argv[2] + '/state.js?v=7');
let pass = 0; const ok = (c, m) => { assert.ok(c, m); pass++; console.log('  ok ' + m); };
const p = newProject(), rows = p.tracks.tdrums.rows, set = (path, v) => applyOp(p, { t: 'set', path: 'tr.tdrums.row.' + path, v });
ok(rows.length === 8 && rows.every(r => r.vol === 0.8 && !r.pan && !r.hi && !r.mid && !r.lo && !r.mute), 'eight flat channels to start with');
set('0.pan', -1); set('0.hi', 99); set('1.lo', -3.4); set('1.mute', true); set('2.vol', 0);
ok(rows[0].pan === -1 && rows[0].hi === 12 && rows[1].lo === -3 && rows[1].mute === true && rows[2].vol === 0 && !rows[0].mute, 'each drum is set on its own, within its limits');
ok([['8.vol', 1], ['0.x', 1], ['0.__proto__', 1], ['x.vol', 1], ['0.vol', 'a'], ['0.vol', NaN]].every(([k, v]) => set(k, v) === null) && set('0.mute', 1).v === false, 'nonsense is refused');
ok(applyOp(p, { t: 'set', path: 'tr.tbass.row.0.vol', v: 1 }) === null && !p.tracks.tbass.rows, 'only drums have them');
const q = sanitizeProject(JSON.parse(JSON.stringify(p)));
ok(JSON.stringify(q.tracks.tdrums.rows) === JSON.stringify(rows), 'saved, loaded and sent to others as it is');
const old = JSON.parse(JSON.stringify(p)); delete old.tracks.tdrums.rows;
ok(sanitizeProject(old).tracks.tdrums.rows[0].pan === 0, 'an older song gets flat channels');
applyOp(p, { t: 'lock', id: 'tdrums', lock: { id: 'mia', name: 'Mia' } });
ok(lockedFor(p, { t: 'set', path: 'tr.tdrums.row.0.vol', v: 1 }, 'theo'), 'a locked track keeps them locked');
ok(makeTrack('drum').rows !== makeTrack('drum').rows, 'two drum tracks do not share them');
console.log('\n' + pass + ' passed');
