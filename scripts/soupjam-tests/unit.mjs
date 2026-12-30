// Unit checks for SoupJam's screen-share helpers and the room relay. No browser.
import assert from 'node:assert/strict';
const root = process.argv[2];
globalThis.document = { querySelector: () => null, addEventListener() {} };
globalThis.localStorage = { getItem: () => null, setItem() {} };
const { musicSdp, contentRect } = await import(root + '/media.js');
const net = await import(root + '/net.js');
let pass = 0; const ok = (c, m) => { assert.ok(c, m); pass++; };

const sdp = 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=fmtp:111 minptime=10;useinbandfec=1\r\nm=video 9 UDP 96\r\na=fmtp:96 level-asymmetry-allowed=1\r\n';
const out = musicSdp(sdp);
ok(/a=fmtp:111 minptime=10;useinbandfec=1;stereo=1;sprop-stereo=1;maxaveragebitrate=256000;usedtx=0/.test(out), 'opus gets stereo music params');
ok(out.includes('a=fmtp:96 level-asymmetry-allowed=1'), 'video fmtp untouched');
ok(musicSdp(out) === out, 'idempotent');
const r = contentRect(1600, 900, 1920, 1200);
ok(Math.abs(r.h - 900) < 1e-9 && Math.abs(r.w - 1440) < 1e-9 && Math.abs(r.x - 80) < 1e-9 && r.y === 0, 'letterbox rect');

ok(JSON.stringify(net.cleanMedia({ screen: true, evil: 'x' })) === '{"screen":true}', 'media keeps flags only');
ok(net.cleanMedia({ screen: 'yes' }) === null, 'non-boolean refused');
ok(net.cleanMedia(null) === null, 'null refused');

// Host relay: a 'media' message from an admitted guest reaches the app and the others, not the sender.
const got = [], sent = { a: [], b: [] };
const app = { onMedia: (f, d) => got.push([f, d]), me: () => ({ name: 'H' }), project: {}, transport: () => ({}), sampleList: () => [], onUsers() {}, onStatus() {} };
const n = new net.Net(app);
n.role = 'host';
const conn = id => ({ peer: id, open: true, send: m => sent[id].push(m) });
n.conns.set('a', { conn: conn('a'), user: { id: 'a' }, may: () => true });
n.conns.set('b', { conn: conn('b'), user: { id: 'b' }, may: () => true });
n._hostMessage(n.conns.get('a'), { type: 'media', data: { screen: true, x: 1 } });
ok(got.length === 1 && got[0][0] === 'a' && got[0][1].screen === true && !('x' in got[0][1]), 'host app told, cleaned');
ok(sent.b.length === 1 && sent.b[0].from === 'a' && sent.a.length === 0, 'relayed to others only');
n._hostMessage({ conn: conn('a'), user: null }, { type: 'media', data: { screen: true } });
ok(got.length === 1, 'unadmitted peer ignored');
console.log(pass + ' passed');
