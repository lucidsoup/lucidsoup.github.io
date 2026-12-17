/* SoupJam: wires the model, audio engine, network and interface together.

   Flow of an edit: the UI calls app.op(op) → applied locally at once (so it feels
   instant) → sent to the host → host validates, applies and broadcasts it in order
   → every browser applies the broadcast (the sender too), which makes everyone
   converge on the host's order.

   Flow of time: the transport is { playing, anchor, step, bpm } in *host* clock
   milliseconds. Each browser maps host time onto its own AudioContext clock via
   the clock offset net.js measures, then schedules steps a little ahead. */

import { newProject, sanitizeProject, applyOp, loopSteps, COLORS, cleanText } from './state.js';
import { Engine, renderWav } from './audio.js';
import { Net, newCode, validCode, checkSample } from './net.js';
import { UI } from './ui.js';

const $ = sel => document.querySelector(sel);
const SAVE_KEY = 'soupjam.song.v1';
const NAME_KEY = 'soupjam.name';
const MAX_SAMPLE_SECONDS = 20;
const SAMPLE_RATE = 32000;

let project = loadSong() || newProject();
let transport = { playing: false, anchor: 0, step: 0, bpm: project.bpm };
let nextStep = null;
let ctx = null, engine = null;
const recs = new Map();        // sid -> { sid, name, sr, pcm }
const buffers = new Map();     // sid -> AudioBuffer
let users = [];
let recorder = null, recordTarget = null, recordTimer = null;
let saveTimer = null;

// ---- app surface used by the UI and the network ---------------------------------------

const app = {
    get project() { return project; },
    recording: false,
    plugins: null,

    me() {
        const u = users.find(x => x.id === net.myId);
        return { name: myName(), color: u ? u.color : COLORS[0] };
    },

    /** Local edit: apply now, then send toward the host. */
    op(o) {
        const clean = applyOp(project, o);
        if (!clean) return;
        afterChange(clean);
        if (net.role === 'guest') net.sendOp(clean);
        else {
            hostEffects(clean);
            if (net.role === 'host') net.sendOp(clean);
        }
    },

    // Network callbacks.
    hostApply(o) {
        const clean = applyOp(project, o);
        if (!clean) return null;
        afterChange(clean);
        hostEffects(clean);
        return clean;
    },
    applyRemote(o) {
        const clean = applyOp(project, o);
        if (clean) afterChange(clean);
    },
    adoptProject(raw) {
        const p = sanitizeProject(raw);
        if (!p) return;
        project = p;
        if (engine) engine.sync(project);
        ui.full();
    },
    transport: () => transport,
    setTransport(t) { setTransport(t); },
    hostTransport(playing) { hostTransport(playing); },
    hostRetime() {
        // We just became host: the old transport was in the old host's clock. Our own clock
        // differs by the offset we measured as a guest, so shift the anchor and re-announce.
        if (transport.playing) transport = { ...transport, anchor: transport.anchor - net.offset };
        nextStep = null;
        net.sendTransport(transport);
        ui.chatLine(null, 'You are now hosting this jam.', true);
    },
    onUsers(list) {
        const before = new Set(users.map(u => u.id));
        const after = new Set(list.map(u => u.id));
        for (const u of list) if (!before.has(u.id) && u.id !== net.myId && before.size) ui.chatLine(null, u.name + ' joined', true);
        for (const u of users) if (!after.has(u.id) && u.id !== net.myId) ui.chatLine(null, u.name + ' left', true);
        users = list;
        ui.renderUsers(list);
    },
    onPresence(id, data) { if (id !== net.myId) ui.setRemote(id, data); },
    onChat(user, text) { ui.chatLine(user, text); },
    onSample(rec) { addSample(rec); },
    sampleList: () => [...recs.values()],
    onStatus(state, detail) { status(state, detail); },

    // UI callbacks.
    togglePlay() {
        app.audio();
        if (net.role === 'guest') net.requestTransport(!transport.playing);
        else hostTransport(!transport.playing);
    },
    audio() { ensureAudio(); },
    audition(track, row, len) {
        if (!engine || ctx.state !== 'running') return;
        engine.trigger(track, row, ctx.currentTime + 0.01, len * engine.stepDur, 0.8);
    },
    presence(data) { if (net.role !== 'offline') net.sendPresence(data); },
    chat(text) {
        const t = cleanText(text, 300);
        if (!t) return;
        ui.chatLine(app.me(), t);
        net.sendChat(t);
    },
    hasSample: sid => buffers.has(sid) || (!ctx && recs.has(sid)),
    share,
    exportWav,
    saveFile,
    loadFile,
    toggleRecord,
    loadSample,
};

const net = new Net(app);
const ui = new UI(app);
window.soupjam = { app, net, get project() { return project; } };   // handy from the console

// ---- edits ------------------------------------------------------------------------------

function afterChange(op) {
    if (engine) engine.sync(project);
    ui.changed(op);
    if (op.t === 'sample') ensureBuffer(op.sid);
    if (op.t === 'set' && op.path === 'bpm' && !transport.playing) transport = { ...transport, bpm: project.bpm };
    saveSoon();
}

/** Host-only consequences of an op: a tempo change while playing re-anchors the transport. */
function hostEffects(op) {
    if (op.t === 'set' && op.path === 'bpm' && transport.playing) {
        const h = net.hostNow();
        setTransport({ playing: true, anchor: h, step: posAt(h), bpm: project.bpm });
        net.sendTransport(transport);
    }
}

// ---- transport & scheduling ------------------------------------------------------------

function posAt(hostMs) { return transport.step + (hostMs - transport.anchor) * transport.bpm / 15000; }

function hostTransport(playing) {
    if (playing) {
        // Start a little in the future so every browser has time to hear about it.
        setTransport({ playing: true, anchor: net.hostNow() + 180, step: 0, bpm: project.bpm });
    } else {
        setTransport({ playing: false, anchor: 0, step: 0, bpm: project.bpm });
    }
    net.sendTransport(transport);
}

function setTransport(t) {
    if (!t || typeof t !== 'object') return;
    const bpm = Number(t.bpm), anchor = Number(t.anchor), step = Number(t.step);
    transport = {
        playing: t.playing === true,
        anchor: Number.isFinite(anchor) ? anchor : 0,
        step: Number.isFinite(step) ? step : 0,
        bpm: bpm >= 50 && bpm <= 200 ? bpm : project.bpm,
    };
    nextStep = null;
    ui.setPlaying(transport.playing);
}

/** Host clock ms → this browser's AudioContext time, compensating for output latency. */
function toCtxTime(hostMs, ts, perfNow) {
    const local = hostMs - (net.role === 'guest' ? net.offset : 0);
    if (ts && ts.performanceTime > 0) return ts.contextTime + (local - ts.performanceTime) / 1000;
    return ctx.currentTime + (local - perfNow) / 1000;
}

function tick() {
    if (!engine || !transport.playing || ctx.state !== 'running') return;
    const now = ctx.currentTime, perfNow = performance.now();
    const ts = ctx.getOutputTimestamp ? ctx.getOutputTimestamp() : null;
    const stepMs = 15000 / transport.bpm;
    const h = net.hostNow();
    if (nextStep === null) nextStep = Math.max(transport.step, Math.ceil(posAt(h) - 1e-6));
    // Woke up late (background tab): skip ahead rather than playing a burst of stale steps.
    if (toCtxTime(transport.anchor + (nextStep - transport.step) * stepMs, ts, perfNow) < now - 0.4) nextStep = Math.ceil(posAt(h));
    for (let guard = 0; guard < 64; guard++) {
        const hs = transport.anchor + (nextStep - transport.step) * stepMs;
        const t = toCtxTime(hs, ts, perfNow) + (nextStep % 2 ? project.swing * stepMs / 1000 : 0);
        if (t > now + 0.12) break;
        if (t >= now - 0.03) engine.playStep(project, nextStep, Math.max(t, now + 0.002));
        nextStep++;
    }
}

function frame() {
    let step = -1;
    if (transport.playing) {
        const lat = ctx && ctx.outputLatency ? ctx.outputLatency * 1000 : 30;
        const p = Math.floor(posAt(net.hostNow() - lat));
        step = p >= 0 ? p % loopSteps(project) : -1;
    }
    ui.frame(step, id => (engine ? engine.level(id) : 0));
    requestAnimationFrame(frame);
}

function ensureAudio() {
    if (!ctx) {
        ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'interactive' });
        engine = new Engine(ctx, buffers);
        engine.sync(project);
        for (const sid of recs.keys()) ensureBuffer(sid);
    }
    if (ctx.state !== 'running') ctx.resume();
}

// A worker keeps the scheduler ticking when the main thread is throttled.
const timer = new Worker('./timer-worker.js');
timer.onmessage = tick;

// ---- samples --------------------------------------------------------------------------

function newSid() {
    const a = new Uint32Array(2);
    crypto.getRandomValues(a);
    return 's' + a[0].toString(36) + a[1].toString(36).slice(0, 4);
}

function addSample(rec) {
    const r = checkSample(rec);
    if (!r) return;
    recs.set(r.sid, r);
    ensureBuffer(r.sid);
    idbPut(r);
    ui.renderInspector();
}

function ensureBuffer(sid) {
    if (!ctx || buffers.has(sid)) return;
    const r = recs.get(sid);
    if (!r) return;
    const pcm = new Int16Array(r.pcm), buf = ctx.createBuffer(1, pcm.length, r.sr), d = buf.getChannelData(0);
    for (let i = 0; i < pcm.length; i++) d[i] = pcm[i] / 32768;
    buffers.set(sid, buf);
}

/** Any decoded audio → mono, at most 20 s, resampled to 32 kHz, normalized, Int16. */
async function encodeSample(audioBuffer, name) {
    const len = Math.min(audioBuffer.length, Math.floor(audioBuffer.sampleRate * MAX_SAMPLE_SECONDS));
    const outLen = Math.max(1, Math.round(len * SAMPLE_RATE / audioBuffer.sampleRate));
    const off = new OfflineAudioContext(1, outLen, SAMPLE_RATE);
    const src = off.createBufferSource();
    src.buffer = audioBuffer;
    src.connect(off.destination);   // a mono destination downmixes every channel
    src.start(0, 0, len / audioBuffer.sampleRate);
    const rendered = (await off.startRendering()).getChannelData(0);
    let peak = 0;
    for (const v of rendered) peak = Math.max(peak, Math.abs(v));
    const g = peak > 1e-4 ? 0.89 / peak : 1;
    const pcm = new Int16Array(rendered.length);
    for (let i = 0; i < rendered.length; i++) pcm[i] = Math.max(-32767, Math.min(32767, Math.round(rendered[i] * g * 32767)));
    return { sid: newSid(), name: cleanText(name, 24).toUpperCase() || 'SAMPLE', sr: SAMPLE_RATE, pcm: pcm.buffer };
}

async function useAudio(trackId, arrayBuffer, name) {
    ensureAudio();
    try {
        const decoded = await ctx.decodeAudioData(arrayBuffer);
        const rec = await encodeSample(decoded, name);
        addSample(rec);
        net.sendSample(rec);
        app.op({ t: 'sample', id: trackId, sid: rec.sid, name: rec.name });
        app.audition(project.tracks[trackId], 12, 4);
        ui.toast(rec.name + ' shared with the room');
    } catch (e) {
        ui.toast('Could not read that audio');
    }
}

async function loadSample(trackId, file) {
    if (file.size > 40 * 1024 * 1024) return ui.toast('That file is too big');
    useAudio(trackId, await file.arrayBuffer(), file.name.replace(/\.[^.]+$/, ''));
}

async function toggleRecord(trackId) {
    if (recorder) { recorder.stop(); return; }
    ensureAudio();
    let stream;
    try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    } catch (e) {
        return ui.toast('Microphone not available');
    }
    const chunks = [];
    recorder = new MediaRecorder(stream);
    recordTarget = trackId;
    recorder.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
    recorder.onstop = async () => {
        clearTimeout(recordTimer);
        stream.getTracks().forEach(t => t.stop());
        recorder = null;
        app.recording = false;
        ui.renderInspector();
        const blob = new Blob(chunks, { type: chunks[0] ? chunks[0].type : 'audio/webm' });
        if (blob.size > 0) useAudio(recordTarget, await blob.arrayBuffer(), 'MIC ' + new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
    };
    recorder.start();
    app.recording = true;
    recordTimer = setTimeout(() => recorder && recorder.stop(), MAX_SAMPLE_SECONDS * 1000);
    ui.renderInspector();
    ui.toast('Recording… tap Stop when done');
}

// ---- files --------------------------------------------------------------------------------

async function exportWav() {
    ui.toast('Rendering…');
    try {
        if (ctx) for (const sid of recs.keys()) ensureBuffer(sid);
        const blob = await renderWav(project, buffers, 2);
        download(blob, 'soupjam-' + new Date().toISOString().slice(0, 10) + '.wav');
        ui.toast('WAV saved (2 loops)');
    } catch (e) {
        ui.toast('Export failed');
    }
}

function b64(buf) {
    let s = '';
    const b = new Uint8Array(buf);
    for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
    return btoa(s);
}

function unb64(s) {
    const bin = atob(s), out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out.buffer;
}

function saveFile() {
    const used = new Set(project.order.map(id => project.tracks[id].sample && project.tracks[id].sample.sid).filter(Boolean));
    const samples = [...recs.values()].filter(r => used.has(r.sid)).map(r => ({ sid: r.sid, name: r.name, sr: r.sr, pcm: b64(r.pcm) }));
    download(new Blob([JSON.stringify({ soupjam: 1, project, samples })], { type: 'application/json' }), 'song.soupjam.json');
}

async function loadFile(file) {
    if (net.role === 'guest') return ui.toast('Only the host can load a song');
    try {
        const data = JSON.parse(await file.text());
        const p = sanitizeProject(data && data.project);
        if (!p) throw new Error('bad file');
        for (const s of Array.isArray(data.samples) ? data.samples : []) {
            const rec = checkSample({ sid: s.sid, name: s.name, sr: s.sr, pcm: typeof s.pcm === 'string' ? unb64(s.pcm) : null });
            if (rec) { addSample(rec); net.sendSample(rec); }
        }
        // Replace the song through ordinary ops so everyone in the room follows.
        for (const id of [...project.order]) app.op({ t: 'del', id });
        for (const k of ['bpm', 'swing', 'bars']) app.op({ t: 'set', path: k, v: p[k] });
        for (const k of Object.keys(p.master)) app.op({ t: 'set', path: 'master.' + k, v: p.master[k] });
        for (const id of p.order) app.op({ t: 'add', track: p.tracks[id] });
        ui.full();
        ui.toast('Song loaded');
    } catch (e) {
        ui.toast('That is not a SoupJam song file');
    }
}

function download(blob, name) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

// ---- persistence (solo / host only: a guest's screen shows someone else's song) ------------

function saveSoon() {
    if (net.role === 'guest') return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
        try { localStorage.setItem(SAVE_KEY, JSON.stringify(project)); } catch (e) { /* storage full */ }
    }, 800);
}

function loadSong() {
    try { return sanitizeProject(JSON.parse(localStorage.getItem(SAVE_KEY) || 'null')); } catch (e) { return null; }
}

let idb = null;
function openIdb() {
    if (idb) return idb;
    idb = new Promise(resolve => {
        const req = indexedDB.open('soupjam', 1);
        req.onupgradeneeded = () => req.result.createObjectStore('samples', { keyPath: 'sid' });
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
    });
    return idb;
}

async function idbPut(rec) {
    const db = await openIdb();
    if (db) try { db.transaction('samples', 'readwrite').objectStore('samples').put(rec); } catch (e) { /* ignore */ }
}

async function idbLoadAll() {
    const db = await openIdb();
    if (!db) return;
    const req = db.transaction('samples').objectStore('samples').getAll();
    req.onsuccess = () => { for (const r of req.result || []) { const c = checkSample(r); if (c) recs.set(c.sid, c); } ui.renderInspector(); };
}

// ---- lobby, sharing, status -----------------------------------------------------------------

function myName() { return cleanText($('#name').value, 20) || 'Guest'; }

function roomLink(code) { return location.origin + location.pathname + '?room=' + code; }

async function share() {
    if (!net.code || net.role === 'offline') {
        ui.toast('Start or join a jam first');
        return;
    }
    const url = roomLink(net.code);
    try {
        if (navigator.share) await navigator.share({ title: 'Join my SoupJam', text: 'Room ' + net.code, url });
        else { await navigator.clipboard.writeText(url); ui.toast('Link copied — send it to a friend'); }
    } catch (e) { /* share sheet dismissed */ }
}

function status(state, detail) {
    document.body.dataset.net = state + (detail ? ':' + detail : '');
    const labels = {
        host: 'Hosting · room ' + detail, guest: 'In room ' + detail, connecting: detail,
        error: detail, taken: 'Room ' + detail + ' is in use', offline: detail || 'Solo',
    };
    ui.status(labels[state] || detail, state);
    $('#room-code').textContent = net.code && (state === 'host' || state === 'guest') ? net.code : '—';
    if (state === 'host' || state === 'guest') {
        history.replaceState(null, '', '?room=' + net.code);
        $('#lobby').hidden = true;
    }
    if (state === 'error' || state === 'taken') {
        const m = $('#lobby-msg');
        if (m && !$('#lobby').hidden) m.textContent = labels[state];
    }
}

function enterSolo() {
    ensureAudio();
    $('#lobby').hidden = true;
    status('offline', 'Solo — start or join a jam to collaborate');
}

function bindLobby() {
    const params = new URLSearchParams(location.search);
    const stored = localStorage.getItem(NAME_KEY);
    $('#name').value = cleanText(params.get('name') || '', 20) || stored || '';
    const code = (params.get('room') || '').toUpperCase();
    if (validCode(code)) {
        $('#code').value = code;
        $('#lobby-msg').textContent = 'You were invited to room ' + code + '.';
        $('#join').classList.add('hot');
    }
    const remember = () => localStorage.setItem(NAME_KEY, myName());
    $('#start').addEventListener('click', async () => {
        remember();
        ensureAudio();
        let ok = false;
        for (let i = 0; i < 3 && !ok; i++) ok = await net.host(newCode());
        if (!ok) $('#lobby-msg').textContent = 'Could not open a room. Check your connection, or play solo.';
    });
    $('#join').addEventListener('click', async () => {
        remember();
        const c = $('#code').value.trim().toUpperCase();
        if (!validCode(c)) { $('#lobby-msg').textContent = 'Room codes are 6 letters/numbers.'; return; }
        ensureAudio();
        if (!(await net.join(c))) $('#lobby-msg').textContent = 'No jam answered on ' + c + '. Check the code.';
    });
    $('#solo').addEventListener('click', () => { remember(); enterSolo(); });
    $('#code').addEventListener('input', e => { e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6); });
    $('#lobby-open').addEventListener('click', () => { $('#lobby').hidden = false; });

    // Automated two-browser test hooks (used by the test script, never by people).
    if (params.get('autotest') === 'host' && validCode(code)) { ensureAudio(); net.host(code); }
    if (params.get('autotest') === 'guest' && validCode(code)) selfTest(code);
}

async function selfTest(code) {
    const out = (k, v) => { document.body.dataset[k] = v; };
    out('test', 'joining');
    ensureAudio();
    if (!(await net.join(code))) { out('test', 'join-failed'); return; }
    out('tracks', String(project.order.length));
    out('users', String(users.length));
    await new Promise(r => setTimeout(r, 2500));
    out('offset', String(Math.round(net.offset)));
    out('rtt', String(Math.round(net.rtt || -1)));
    // An edit must round-trip through the host and come back as an ordered broadcast.
    const before = performance.now();
    app.op({ t: 'set', path: 'bpm', v: 133 });
    const t = project.tracks[project.order[0]];
    app.op({ t: 'note', id: t.id, k: '7:31', v: { l: 1, v: 1 } });
    await new Promise(r => setTimeout(r, 1500));
    out('bpm', String(project.bpm));
    out('note', String('7:31' in t.notes));
    app.chat('hello from the test guest');
    out('elapsed', String(Math.round(performance.now() - before)));
    out('test', 'done');
}

// ---- start ----------------------------------------------------------------------------------

// Surface unexpected failures on the page (and in the test dump) instead of failing silently.
window.addEventListener('error', e => { document.body.dataset.err = String(e.message).slice(0, 200); });
window.addEventListener('unhandledrejection', e => {
    document.body.dataset.err = String(e.reason && (e.reason.message || e.reason)).slice(0, 200);
    status('error', 'Something went wrong: ' + document.body.dataset.err);
});

bindLobby();
ui.full();
ui.showPane('edit');
idbLoadAll();
requestAnimationFrame(frame);
