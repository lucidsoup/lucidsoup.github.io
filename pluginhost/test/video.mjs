// Live pictures for SoupTV: a real Spout sender and, where the NDI runtime is
// installed, a real NDI one. Windows only; needs wintest/videosend.exe.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url)), send = path.join(here, '../wintest/videosend.exe');
if (process.platform !== 'win32') { console.log('skipped: Windows only'); process.exit(0); }
const [cmd, ...args] = (process.env.PLUGINHOST_CMD || path.join(here, '../pluginhost.exe') + ' --only-scan').split(' ');
const PORT = 7941, TOKEN = 'test-token-0123456789abcdef0123456789', base = 'http://127.0.0.1:' + PORT, H = { 'x-pluginhost-token': TOKEN };
const sleep = ms => new Promise(r => setTimeout(r, ms));
let pass = 0, bad = 0;
const ok = (c, m) => { if (c) pass++; else bad++; console.log((c ? '  ok ' : '  FAIL ') + m); };
const kids = [];
const run = (c, a) => { const k = spawn(c, a, { stdio: ['ignore', 'pipe', 'inherit'] }); kids.push(k); return k; };
const host = run(cmd, [...args, '--port', String(PORT), '--token', TOKEN, '--no-open']);
host.stdout.resume();
const get = (p, o = {}) => fetch(base + p, { headers: H, ...o });
for (let i = 0; i < 100; i++) { try { await get('/api/health'); break; } catch (e) { await sleep(200); } }
const list = async () => (await (await get('/api/video')).json());

/** Starts a sender: true once it sends, false when this computer cannot. */
const sender = async (...a) => {
    const k = run(send, a.map(String));
    const r = await Promise.race([new Promise(r => k.stdout.once('data', () => r(true))), new Promise(r => k.once('exit', () => r(false))), sleep(15000)]);
    return r === true ? k : null;
};
/** Reads pictures for ms: [{ w, h, px }] (only the last one keeps its pixels). */
async function watch(id, ms, w = 1280) {
    const stop = new AbortController(), out = [], res = await get('/api/video/stream?w=' + w + '&id=' + encodeURIComponent(id), { signal: stop.signal });
    if (!res.ok) return { status: res.status, out };
    let buf = Buffer.alloc(0), ended = false;
    const t = setTimeout(() => stop.abort(), ms);
    try {
        for await (const part of res.body) {
            buf = Buffer.concat([buf, part]);
            while (buf.length >= 16) {
                if (buf.readUInt32LE(0) !== 0x31465653) throw new Error('out of step');
                const fw = buf.readUInt32LE(4), fh = buf.readUInt32LE(8), n = 16 + fw * fh * 4;
                if (buf.length < n) break;
                if (fw) { if (out.length) out.at(-1).px = null; out.push({ w: fw, h: fh, first: buf[16], px: Buffer.from(buf.subarray(16, n)) }); }
                buf = buf.subarray(n);
            }
        }
        ended = true;
    } catch (e) { if (e.name !== 'AbortError') throw e; }
    clearTimeout(t);
    return { status: 200, out, ended };
}
const at = (f, x, y) => [...f.px.subarray((Math.floor(y * f.h) * f.w + Math.floor(x * f.w)) * 4).subarray(0, 4)];
const near = (a, b) => a.every((v, i) => Math.abs(v - b[i]) < 12);
const right = f => near(at(f, 0.3, 0.4), [255, 0, 0, 255]) && near(at(f, 0.8, 0.4), [0, 0, 255, 255]) && near(at(f, 0.5, 0.9), [0, 255, 0, 255]);

try {
    ok((await fetch(base + '/api/video')).status === 401 && (await fetch(base + '/api/video/stream?id=spout:x')).status === 401, 'nothing without the token');
    ok((await get('/api/video/stream?id=spout:Nobody')).status === 404 && (await get('/api/video/stream?id=x')).status === 404 && (await get('/api/video/stream?id=spout:x&w=9999')).status === 400, 'no such picture, and odd questions');
    const l0 = await list(); ok(l0.spout === true && Array.isArray(l0.sources), 'Spout works here; NDI: ' + (l0.ndi ? 'yes' : 'no runtime'));

    for (const kind of ['spout', 'ndi']) {
        const k = await sender(kind, 'Soup test', 1920, 1080, 14);
        if (!k) { console.log('  -- ' + kind + ' cannot send on this computer: skipped'); continue; }
        let s = null;
        for (let i = 0; i < 40 && !s; i++) { s = (await list()).sources.find(x => x.kind === kind && x.name.includes('Soup test')); if (!s) await sleep(250); }
        ok(!!s, kind + ': it is in the list' + (s ? ' as ' + s.name : ''));
        if (!s) continue;
        const { out } = await watch(s.id, 3000), f = out.at(-1);
        ok(out.length > 45, kind + ': ' + Math.round(out.length / 3) + ' pictures a second');
        ok(f && f.w === 1280 && f.h === 720 && right(f), kind + ': 1920x1080 arrives as ' + (f && f.w + 'x' + f.h) + ', the right way up, in the right colours');
        ok(new Set(out.map(x => x.first)).size > 10, kind + ': and it moves');
        const small = (await watch(s.id, 1200, 320)).out.at(-1); ok(small && small.w === 320 && right(small), kind + ': smaller when asked');
        const two = await Promise.all([watch(s.id, 1200), watch(s.id, 1200)]); ok(two.every(x => x.out.length > 5), kind + ': two can watch');
        const end = watch(s.id, 25000); await sleep(400); k.kill();
        const e = await end; ok(e.ended, kind + ': the sender stops, and so does the picture');
    }
    ok((await get('/api/health')).ok, 'the helper is still well');
} finally { for (const k of kids) k.kill(); }
console.log(`\n${pass} passed, ${bad} failed`);
process.exit(bad ? 1 : 0);
