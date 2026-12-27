// SoupJam's helper.js against the real pluginhost, with a private X server.
// Usage: node integ.mjs <repo root>
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
const repo = process.argv[2];
const PORT = 7795, DISP = ':97', TOKEN = 'a'.repeat(48), BASE = 'http://127.0.0.1:' + PORT;
let pass = 0; const ok = (c, m) => { assert.ok(c, m); pass++; console.log('  ok ' + m); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const xvfb = spawn('Xvfb', [DISP, '-screen', '0', '1920x1080x24', '-nolisten', 'tcp'], { stdio: 'ignore' });
await sleep(800);
const host = spawn(repo + '/pluginhost/pluginhost', ['--allow-control', '--token', TOKEN, '--site', repo, '--port', String(PORT), '--no-open', '--scan', repo + '/pluginhost/test'], { env: { ...process.env, DISPLAY: DISP }, stdio: ['ignore', 'pipe', 'pipe'] });
let out = ''; host.stdout.on('data', d => { out += d; }); host.stderr.on('data', d => { out += d; });
try {
    for (let i = 0; i < 50 && !out.includes('127.0.0.1:' + PORT); i++) await sleep(100);
    const page = await (await fetch(BASE + '/soupjam/')).text();
    ok(page.includes('content="' + TOKEN + '"'), 'the helper writes its token into the SoupJam page');
    ok(!page.includes('upgrade-insecure-requests'), 'the local copy drops upgrade-insecure-requests');
    for (const f of ['/soupjam/main.js', '/soupjam/helper.js', '/soupjam/control.js', '/vendor/peerjs-1.5.4.min.js', '/secure.js', '/lucid.css']) {
        const r = await fetch(BASE + f);
        ok(r.status === 200, 'serves ' + f);
    }
    // helper.js, as the page would run it.
    globalThis.location = { hostname: '127.0.0.1' };
    globalThis.document = { querySelector: () => ({ getAttribute: () => TOKEN }) };
    const realFetch = globalThis.fetch;
    globalThis.fetch = (p, o) => realFetch(BASE + p, o);
    const { Helper } = await import(repo + '/soupjam/helper.js');
    const h = new Helper();
    ok(h.present, 'the page finds the helper');
    await h.health();
    ok(h.canControl, 'the helper says control is on');
    const screens = await h.screens();
    ok(screens.length >= 1 && screens[0].w === 1920 && screens[0].h === 1080, 'one 1920x1080 screen');
    await h.keys();
    ok(h.keyIndex.has('KeyA') && h.keyIndex.has('Enter'), 'key names come from the helper');
    let refused = false;
    try { await h.input([[1, 0, '', 0.5, 0.5]]); } catch (e) { refused = e.status === 409; }
    ok(refused, 'input before arming is refused');
    await h.arm(0, true);
    await h.input([[1, 0, '', 0.5, 0.5]]);
    await sleep(100);
    const loc = execFileSync('xdotool', ['getmouselocation'], { env: { ...process.env, DISPLAY: DISP } }).toString();
    const x = +loc.match(/x:(\d+)/)[1], y = +loc.match(/y:(\d+)/)[1];
    ok(Math.abs(x - 960) <= 1 && Math.abs(y - 540) <= 1, 'a move to the middle lands at ' + x + ',' + y);
    await h.input([[1, 0, '', 0.1, 0.9], [5, 0, 'KeyA', 0, 0], [6, 0, 'KeyA', 0, 0], [5, 0, 'NotAKey', 0, 0]]);
    await sleep(100);
    const loc2 = execFileSync('xdotool', ['getmouselocation'], { env: { ...process.env, DISPLAY: DISP } }).toString();
    ok(+loc2.match(/x:(\d+)/)[1] === 192 && +loc2.match(/y:(\d+)/)[1] === 972, 'a batch with keys and an unknown key still moves the pointer');
    await h.disarm();
    refused = false;
    try { await h.input([[1, 0, '', 0.2, 0.2]]); } catch (e) { refused = e.status === 409; }
    ok(refused, 'input after disarm is refused');
    // A render through the VST3 test plug-in.
    const plugs = await h.plugins();
    const vst = plugs.find(p => p.format === 'vst3');
    ok(!!vst, 'the helper lists the VST3 test plug-in');
    const frames = 4096, inp = new Float32Array(frames);
    for (let i = 0; i < frames; i++) inp[i] = Math.sin(i / 20) * 0.5;
    const r = await h.render({ id: vst.id, rate: 48000, frames, input: [inp, inp], params: [], notes: [] });
    ok(r.channels.length === 2 && r.frames === frames, 'render returns two channels of the same length');
    let err = 0; for (let i = 0; i < frames; i++) err = Math.max(err, Math.abs(r.channels[0][i] - inp[i]));
    ok(err < 1e-6, 'unity gain gives the input back, latency compensated (max error ' + err + ')');
    console.log(pass + ' passed');
} finally {
    host.kill('SIGTERM');
    xvfb.kill('SIGTERM');
}
