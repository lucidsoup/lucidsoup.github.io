/* SoupJam: wires the model, audio engine, network and interface together.

   Flow of an edit: the UI calls app.op(op) → applied locally at once (so it feels
   instant) → sent to the host → host validates, applies and broadcasts it in order
   → every browser applies the broadcast (the sender too), which makes everyone
   converge on the host's order.

   Flow of time: the transport is { playing, anchor, step, bpm } in *host* clock
   milliseconds. Each browser maps host time onto its own AudioContext clock via
   the clock offset net.js measures, then schedules steps a little ahead. */

import { newProject, sanitizeProject, applyOp, lockedFor, loopSteps, makeTrack, COLORS, cleanText, MAX_TRACKS } from './state.js?v=7';
import { Engine, renderWav, zip } from './audio.js?v=11';
import { Net, newCode, validCode, validKey, cleanInvite, cleanDoor, checkSample, INVITE_TTLS } from './net.js?v=16';
import { Listing, findRooms } from './rooms.js?v=7';
import { UI } from './ui.js?v=21';
import { Passes } from './passes.js?v=1';
import { Gear } from './gear.js?v=1';
import { AudioIn } from './input.js?v=5';
import { Media, mutedNote } from './media.js?v=14';
import { Helper } from './helper.js?v=7';
import { Plugins } from './plugins.js?v=12';
import { Stems } from './stems.js?v=5';
import { Controller } from './apc.js?v=6';
import { bindTv } from './tv.js?v=2';
import { Desk, bindDesk, isCable, dbToSlider, sliderToDb } from './desk.js?v=1';
import { Midi, bindPanel, isDigitakt } from './midi.js?v=9';

const $ = sel => document.querySelector(sel);
const SAVE_KEY = 'soupjam.song.v1';
const NAME_KEY = 'soupjam.name';
const REC_KEY = 'soupjam.recLength';
const REC_LENGTHS = ['free', '1', '2', '4', 'loop'];
const MAX_SAMPLE_SECONDS = 20;
const SAMPLE_RATE = 32000;

let project = loadSong() || newProject();
let transport = { playing: false, anchor: 0, step: 0, bpm: project.bpm };
let nextStep = null;
let ctx = null, engine = null;
const recs = new Map();        // sid -> { sid, name, sr, pcm }
const buffers = new Map();     // sid -> AudioBuffer
let users = [];
const audioIn = new AudioIn(), audioIn2 = new AudioIn('soupjam.input2.v1');
const inputs = [{ key: 'in1', name: 'Audio in 1', inp: audioIn }, { key: 'in2', name: 'Audio in 2', inp: audioIn2 }];
const desk = new Desk({ toast: t => ui.toast(t), changed: (key, k) => deskChanged(key, k) });
let deskPanel = null;
/** Where the sound of device tracks comes in, and sending it live. See gear.js. */
const gear = new Gear({
    desk, inputs,
    make(key) {
        const isNew = !localStorage.getItem(key), inp = new AudioIn(key);
        if (isNew) inp.settings.offset = audioIn.settings.offset;      // the trim that was found for this computer
        return inp;
    },
    open: (dev, e) => openInput(dev, e),
    port: id => ((midi.set.routes[id] || [])[0] || {}).port || '',
    name: id => (project.tracks[id] && project.tracks[id].type === 'midi' ? project.tracks[id].name : ''),
    devices: () => audioIn.devices().catch(() => []),
    allow: async () => { try { (await navigator.mediaDevices.getUserMedia({ audio: true })).getTracks().forEach(t => t.stop()); } catch (e) { /* openInput says why */ } },
    start: label => media.sendingLive || !!media.startLive(desk.stream, label),
    stop: () => { if (media.sendingLive && !inputs.some(x => desk.strips.get(x.key)?.set.b)) media.stopLive(); renderLive(); },
    toast: m => ui.toast(m),
    changed: () => { renderLive(); ui.renderInspector(); if (deskPanel) deskPanel.refill(); },
});
let recTimer = null;
// A bar-synced take remembers the tempo it was cut for, so a change can cancel it.
let recSync = null;            // { bpm } while a synced take is armed or recording
let recFrom = null;            // the input that a take is recorded from
let recOpenedInput = false;    // Rec opened the input itself, so it closes it again
let recOpening = false;        // Rec is waiting for the input to open: ignore more presses
let saveTimer = null;
let keepOwnSong = false;       // this is a friend's song: do not save it over the person's own
let plugins = null;            // VST3 hosting, when the local helper serves this page

// ---- app surface used by the UI and the network ---------------------------------------

const app = {
    get project() { return project; },
    recState: 'idle',          // 'idle' | 'armed' (waiting for the bar) | 'rec'
    recLength: REC_LENGTHS.includes(localStorage.getItem(REC_KEY)) ? localStorage.getItem(REC_KEY) : 'loop',
    setRecLength(v) { if (REC_LENGTHS.includes(v)) { app.recLength = v; localStorage.setItem(REC_KEY, v); } },
    plugins: null,

    me() {
        const u = users.find(x => x.id === net.myId);
        return { name: myName(), color: u ? u.color : COLORS[0] };
    },

    inRoom: () => net.role === 'host' || net.role === 'guest',
    /** null when free; else { name, mine, here, canUnlock }. Locks only count in a room. */
    lockOf(t) {
        if (!t || !t.lock || net.role === 'offline') return null;
        const mine = t.lock.id === net.myId, u = users.find(x => x.id === t.lock.id);
        return { name: u ? u.name : t.lock.name, mine, here: !!u, canUnlock: mine || net.role === 'host' };
    },
    /** Says so when somebody else locked the track. */
    canEdit(id) {
        const t = project.tracks[id], l = app.lockOf(t);
        if (!l || l.mine) return true;
        ui.toast(t.name + ' is locked by ' + l.name);
        return false;
    },
    lock(id, on) {
        const t = project.tracks[id];
        if (!t || !app.inRoom()) return;
        // Who has it is the host's to say, so a guest asks and hears the answer like everyone.
        if (net.role === 'guest') { net.sendOp({ t: 'lock', id, on }); return; }
        if (on && t.lock) return;
        const l = app.lockOf(t);
        if (!on && l && !l.mine && !confirm(l.name + ' locked ' + t.name + '. Unlock it for everyone?')) return;
        const clean = applyOp(project, { t: 'lock', id, lock: on ? { id: net.myId, name: myName() } : null });
        afterChange(clean);
        net.sendOp(clean);
    },

    /** Local edit: apply now, then send toward the host. */
    op(o, force) {
        if (net.role !== 'offline' && !force) { const t = lockedFor(project, o, net.myId); if (t) { app.canEdit(t.id); return; } }
        if (o && o.t === 'add' && o.track) o = { ...o, track: { ...o.track, lock: null } };
        if (o && (o.t === 'by' || (o.t === 'plug' && o.by !== undefined)) && o.by !== (net.role === 'host' || net.role === 'guest' ? net.myId : 'solo')) return;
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
    hostApply(o, from) {
        if (!o || typeof o !== 'object' || o.t === 'track') return null;
        if (o.t === 'lock') {
            const t = project.tracks[o.id], u = users.find(x => x.id === from);
            if (!t || !u || (o.on === true ? t.lock : !t.lock || t.lock.id !== from)) return null;
            o = { t: 'lock', id: o.id, lock: o.on === true ? { id: from, name: u.name } : null };
        }
        const no = lockedFor(project, o, from);
        if (no) { net.correct(from, { t: 'track', track: no, at: project.order.indexOf(no.id) }); return null; }
        if (o.t === 'add' && o.track) o = { ...o, track: { ...o.track, lock: null } };
        // Only you can make your own computer render a track: a 'by' must name its sender.
        if (o && (o.t === 'by' || (o.t === 'plug' && o.by !== undefined)) && o.by !== from) return null;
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
        try { if (!keepOwnSong) { flushSave(); keepOwnSong = !!localStorage.getItem(SAVE_KEY); } } catch (e) { /* no storage */ }
        project = p;
        if (engine) engine.sync(project);
        gear.tidy();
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
        midi.moved();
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
        media.usersChanged();
        midi.usersChanged();
    },
    onPresence(id, data) { if (id !== net.myId) ui.setRemote(id, data); },
    onPeer(peer) { media.attach(peer); peer.on('open', () => media.reconcile()); },
    onMedia(from, data) { if (from !== net.myId) media.onMedia(from, data); },
    onMidi(from, data) { midi.fromRoom(from, data); },
    onKnocks(list) { ui.renderKnocks(list, async (id, yes, always) => { if (await net.decide(id, yes, '', always)) ui.toast('From now on they come in without asking. You can end it under Invite.'); }); },
    passes: new Passes(),
    onPass(name, was) { ui.chatLine(null, name + ' came in' + (was && was !== name ? ' (you know them as ' + was + ')' : '') + '. You always let them in.', true); },
    onGotPass(name) { ui.toast(name + ' always lets you in now: no link or question any more.'); },
    onCtl(conn) { media.onCtl(conn); },
    onUnproven() { ui.chatLine(null, 'The host could not prove that this is the jam you were invited to. Most likely their SoupJam is an older version: ask them to update. If something looks odd, leave.', true); },
    canRemove: () => net.role === 'host',
    removePerson(u) {
        if (!confirm('Remove ' + u.name + ' from the jam? The invite link stops working too. The others stay; for new people, send the new link.')) return;
        if (net.remove(u.id)) ui.chatLine(null, u.name + ' was removed. There is a new invite link.', true);
    },
    onChat(user, text) { ui.chatLine(user, text); },
    // What is here already stays as it is: nobody swaps the sound under somebody's track.
    onSample(rec) { if (!recs.has(rec.sid)) { addSample(rec); fromRoom.add(rec.sid); roomForMore(); } },
    // Only samples the song uses go to someone joining. Everything else in this
    // browser (old takes, files from other songs) stays on this device.
    sampleList: () => usedSamples(),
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
        if (track.type === 'midi') { midi.tap(track, row, len * 15000 / project.bpm); return; }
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
    openStems: () => stems.open(),
    pickDevice, device, setDevice, recordDevice, sendDevice,
    deviceInput: id => gear.choice(id), setDeviceInput: (id, dev) => gear.choose(id, dev).then(() => ui.renderInspector()),
    connectMidi: async () => { if (await midi.start()) ui.renderInspector(); else ui.toast(midi.say()); },
    inputs: async () => (await audioIn.devices().catch(() => [])).map((d, i) => [d.deviceId, d.label || 'Input ' + (i + 1)]),
    layOutSlices,
    get inputLive() { return audioIn.live; },
    roomId: () => (net.role === 'host' || net.role === 'guest' ? net.myId : null),
};

const net = new Net(app);
app.toHelper = () => toHelper($('#code').value, sessionStorage.getItem(KEY_STORE + $('#code').value));
const ui = new UI(app);
const helper = new Helper();
/** The helper is there: this computer's plug-ins join the jam that is open. */
async function usePlugins() {
    const mine = plugins = new Plugins({
        get project() { return project; },
        op: o => app.op(o),
        myId: () => (net.role === 'host' || net.role === 'guest' ? net.myId : null),
        users: () => users,
        toast: m => ui.toast(m),
        shareLoop: rec => { addSample(rec); net.sendSample(rec); },
        get buffers() { ensureAudio(); return buffers; },
        ui,
    }, helper);
    app.plugins = plugins;
    await helper.health();
    await mine.scan();
    if (plugins !== mine) return;
    ui.full();
    mine.renderAllMine();
}
function dropPlugins() {
    plugins = app.plugins = null;
    helperUI();
    ui.full();
}
helper.onlost = () => { dropPlugins(); ui.toast('The helper is disconnected.'); };

const inApp = helper.own && /SoupJamApp/.test(navigator.userAgent);   // the desktop app (app/)
let connecting = null;             // AbortController while "Connect my helper" is busy
let useLinks = !helper.canConnect; // Safari and the like: open the helper's own page instead

async function connectHelper() {
    ui.getHelper();
    if (connecting || helper.present) return;
    const stop = connecting = new AbortController();
    helperUI();
    $('#gh-connect-box').scrollIntoView({ block: 'center' });
    const state = $('#gh-state');
    try {
        const ok = await helper.connect(s => {
            if (stop.signal.aborted) return;
            state.textContent = {
                look: 'Looking for the helper… If your browser asks, allow it.',
                start: 'The helper is not running yet. Open Start SoupJam on this computer, in its newest version. This connects as soon as it runs.',
                ask: 'Say Yes in the window that the helper opened.',
            }[s];
        }, stop.signal);
        if (ok) {
            state.textContent = '';
            await usePlugins();
            const n = plugins && plugins.list ? plugins.list.length : 0;
            ui.toast('Helper connected: ' + n + ' plug-in' + (n === 1 ? '' : 's') + ' ready');
            $('#get-helper').hidden = true;
        }
    } catch (e) {
        state.textContent = String(e.message || e);
        if (e.blocked) useLinks = true;
    }
    if (connecting === stop) connecting = null;
    helperUI();
}
function closeHelper() {
    $('#get-helper').hidden = true;
    if (connecting) { connecting.abort(); connecting = null; $('#gh-state').textContent = ''; }
    helperUI();
}

/** Every place that shows whether the helper is connected. */
function helperUI() {
    const on = helper.present && !helper.own;
    $('#lobby-connect').hidden = $('#gh-connect-box').hidden = $('#plug-helper').hidden = !helper.canConnect;
    $('#lobby-connect-go').textContent = on ? '✓ Helper connected' : 'Connect my helper';
    $('#gh-connect').hidden = on;
    $('#gh-connect').disabled = !!connecting;
    $('#gh-disconnect').hidden = !on;
    if (on && !connecting) $('#gh-state').textContent = 'Connected. Your VST3 plug-ins are ready in this jam.';
    else if (!on && /^Connected/.test($('#gh-state').textContent)) $('#gh-state').textContent = '';
    $('#gh-step3').textContent = helper.canConnect
        ? 'Push Connect my helper above, then say Yes in the window that the helper opens.'
        : 'SoupJam opens in your browser with your plug-ins. Start or join the jam there.';
    $('#lobby-own').hidden = !helper.own || inApp;
    app.toHelper();
}

if (helper.own) {
    usePlugins();
    // The helper carries its own copy of this page: say when the public one has moved on.
    const mine = +(/[?&]v=(\d+)/.exec(import.meta.url) || [])[1];
    fetch('https://www.lucidsoup.com/soupjam/index.html', { cache: 'no-store', credentials: 'omit' }).then(r => r.text()).then(t => {
        const now = +(/main\.js\?v=(\d+)/.exec(t) || [])[1];
        if (now > mine) ui.chatLine(null, inApp ? 'A newer SoupJam app is out. Get it at lucidsoup.com/soupjam (Get the app).' : 'A newer SoupJam helper is out. Download it at lucidsoup.com/soupjam (Get the app).', true);
    }).catch(() => { /* offline is fine */ });
}
const media = new Media({
    getHelper: () => ui.getHelper(),
    helper,
    me: () => app.me(),
    myId: () => net.myId,
    users: () => (net.role === 'host' || net.role === 'guest' ? users : []),
    online: () => net.role === 'host' || net.role === 'guest',
    toast: msg => ui.toast(msg),
    sendMedia: d => net.sendMedia(d),
    audioCtx: () => { ensureAudio(); return ctx; },
    strip: (key, name, to) => desk.strip(key, { name, kind: key, to }),
    unstrip: key => desk.drop(key),
    onLiveIn: (id, stream, name, on) => liveIn(id, stream, name, on),
    onLiveOn: (id, on) => { const f = feeds.get(id); if (f) { f.on = f.strip.live = on; renderLive(); } },
    setFeedVol: (id, v) => setFeedVol(id, v),
    onLiveGone: id => liveGone(id),
    onLiveCount: () => renderLive(),
});

// ---- live sound from other people (a friend's Reason, a guitar) ------------------------

const feeds = new Map();   // peerId -> { name, strip, src, el, on }

/** Ids: a person's id for their live input, 'screen:' + id for the sound of
 *  their screen, 'voice:' + id for their microphone. Each has a strip in the mixer. */
function liveIn(id, stream, name, on = true) {
    ensureAudio();
    liveGone(id, true);
    // Chrome only lets a WebRTC stream into Web Audio while a media element holds it,
    // so a silent <audio> keeps it flowing. What you hear goes through the mixer.
    const el = new Audio();
    el.muted = true;
    el.srcObject = stream;
    el.play().catch(() => { /* muted autoplay is allowed; if not, Web Audio still gets it in Firefox */ });
    const src = ctx.createMediaStreamSource(stream), kind = /^(voice|screen):/.exec(id)?.[1] || 'live';
    // Remembered by name: a friend has another id every time.
    const strip = desk.strip(id, { name, kind: 'friend', save: kind + ':' + name });
    strip.sub = { voice: '🎤 voice', screen: 'their computer', live: 'live input' }[kind];
    strip.live = on;
    src.connect(strip.in);
    feeds.set(id, { name, strip, src, el, on });
    showFeedVol(id);
    renderLive();
    if (on && kind !== 'voice') ui.toast('Live sound from ' + name);
}

/** One volume, shown on the strip, in the Mix pane and on the screen's tile. */
function setFeedVol(id, v) { desk.set(id, 'vol', sliderToDb(v)); }

function showFeedVol(id) {
    const f = feeds.get(id);
    if (!f) return;
    const v = dbToSlider(f.strip.set.vol);
    for (const s of document.querySelectorAll('input[data-feed]')) if (s.dataset.feed === id && Math.abs(s.value - v) > 0.006) s.value = v;
}

function liveGone(id, quiet) {
    const f = feeds.get(id);
    if (!f) return;
    feeds.delete(id);
    try { f.src.disconnect(); } catch (e) { /* gone */ }
    desk.drop(id);
    f.el.srcObject = null;
    if (!quiet) renderLive();
}

function feedLevel(id) { return feeds.has(id) ? desk.level(id) : 0; }

/** Something moved in the mixer: the rest of the page follows. */
function deskChanged(key, k) {
    if (feeds.has(key)) { if (k === 'vol') showFeedVol(key); if (k === 'mute') renderLive(); }
    if (key === 'in1') renderLive();
    if (k === 'b' && key.startsWith('gear:')) ui.renderInspector();
}

/** B on an input: the room hears it live. One stream carries both inputs. */
async function sendInput(i, on) {
    ensureAudio();
    if (on && !i.inp.live && !(await openInput(undefined, i))) return;
    if (on && !media.sendingLive && !media.startLive(desk.stream, i.inp.label)) return;
    desk.set(i.key, 'b', on);
    if (on) ui.toast(isCable(i.inp.label) && media.sharing && media.mine.soundOn ? 'Your shared screen carries your computer\'s sound already, so friends may hear this twice.' : 'Everyone in the room now hears this input live');
    else if (media.sendingLive && !inputs.some(x => desk.strips.get(x.key).set.b)) media.stopLive();
    renderLive();
}

/** The send button under Audio in, and one strip per incoming live feed. */
function renderLive() {
    // Left the room, or the last input went off: the B buttons say so.
    if (!media.sendingLive) {
        for (const i of [...inputs]) if (desk.strips.get(i.key)?.set.b) desk.set(i.key, 'b', false);
        gear.tidy(true);
    }
    const btn = $('#in-send'), hear = $('#in-hear'), in1 = desk.strips.get('in1');
    if (hear) {
        const on = !!in1 && in1.set.a1;
        hear.textContent = on ? 'I hear it: on' : 'I hear it: off';
        hear.setAttribute('aria-pressed', String(on));
        hear.classList.toggle('go', on);
        hear.disabled = !audioIn.live;
    }
    if (btn) {
        const on = media.sendingLive && !!in1 && in1.set.b, n = media.liveCount();
        btn.textContent = on ? '■ Stop live sound' + (n ? ' (' + n + ' hearing)' : '') : 'Send live to the room';
        btn.classList.toggle('live', on);
        btn.setAttribute('aria-pressed', String(on));
        btn.disabled = !audioIn.live && !on;
        btn.title = audioIn.live ? 'Everyone in the room hears this input live' : 'Pick an input first';
    }
    const dl = $('#dev-live');
    if (dl && dl.classList.contains('live')) dl.textContent = '■ Stop live' + (media.liveCount() ? ' (' + media.liveCount() + ' hearing)' : '');
    const box = $('#live-in');
    if (!box) return;
    // Rows are rebuilt only when the set of feeds changes, so a slider being dragged stays.
    const shown = [...feeds.entries()].filter(([, f]) => f.on);   // a silent screen has no strip
    const sig = shown.map(([id, f]) => id + ':' + f.strip.set.mute).join('|');
    if (box.dataset.sig === sig) return;
    box.dataset.sig = sig;
    box.textContent = '';
    box.hidden = !shown.length;
    const h = document.createElement('h2');
    h.textContent = 'Live in';
    box.append(h);
    for (const [id, f] of shown) {
        const vol = document.createElement('input');
        Object.assign(vol, { type: 'range', min: 0, max: 1, step: 0.01, value: dbToSlider(f.strip.set.vol) });
        vol.setAttribute('aria-label', 'Volume of ' + f.name + "'s live sound");
        vol.dataset.feed = id;
        vol.addEventListener('input', () => setFeedVol(id, +vol.value));
        const mute = document.createElement('button');
        mute.type = 'button';
        mute.className = 'tog' + (f.strip.set.mute ? ' on' : '');
        mute.textContent = 'M';
        mute.setAttribute('aria-label', 'Mute ' + f.name);
        mute.addEventListener('click', () => desk.set(id, 'mute', !f.strip.set.mute));
        const meter = document.createElement('span');
        meter.className = 'meter';
        meter.dataset.track = 'feed:' + id;
        meter.append(document.createElement('i'));
        const name = document.createElement('span');
        name.className = 'feed-name';
        name.textContent = (id.startsWith('voice:') ? '🎤 ' : '● ') + f.name;
        const row = document.createElement('div');
        row.className = 'feed';
        row.append(name, vol, mute, meter);
        box.append(row);
    }
}

const stems = new Stems({
    audio: () => { ensureAudio(); return { ctx, out: engine.out }; },
    get project() { return project; },
    op: o => app.op(o),
    addRec: rec => { addSample(rec); net.sendSample(rec); },
    newSid,
    toast: m => ui.toast(m),
    select: id => ui.select(id),
});

window.soupjam = { desk, updateReady, updateSay, leaveForUpdate, app, get midi() { return midi; }, gear, stems, net, media, helper, toast: t => ui.toast(String(t).slice(0, 200)), get project() { return project; } };   // handy from the console

for (const i of inputs) i.pick = v => pickInput(i, v);
deskPanel = bindDesk({
    desk, ui, wake: ensureAudio,
    project: () => project,
    lockOf: t => app.lockOf(t),
    op: o => app.op(o),
    level: id => (engine ? engine.level(id) : 0),
    inputs,
    // The mic and the shared computer sound have a switch already: B is that same switch.
    route: s => (s.kind === 'mic' ? !!media.voiceOut && media.voiceOut.on : s.kind === 'share' ? !!media.mine && media.mine.soundOn : s.set.b),
    toggleB: s => { if (s.kind === 'mic') media.toggleVoice(); else if (s.kind === 'share') media.toggleSound(); else sendInput(inputs.find(i => i.key === s.key), !s.set.b); },
    // A browser names the outputs only to someone who allowed the microphone once.
    askNames: async () => { try { (await navigator.mediaDevices.getUserMedia({ audio: true })).getTracks().forEach(t => t.stop()); } catch (e) { ui.toast('Without that permission the browser does not say which outputs you have'); } },
});

// ---- edits ------------------------------------------------------------------------------

function afterChange(op) {
    if (engine) engine.sync(project);
    ui.changed(op);
    if (op.t === 'sample') ensureBuffer(op.sid);
    if (op.t === 'loop') { if (op.loop) ensureBuffer(op.loop.sid); dropStaleLoops(); }
    if (op.t === 'track') { if (op.track.sample) ensureBuffer(op.track.sample.sid); if (op.track.loop) ensureBuffer(op.track.loop.sid); }
    if (op.t === 'lock') { const t = project.tracks[op.id]; ui.chatLine(null, op.lock ? op.lock.name + ' locked ' + t.name : t.name + ' is unlocked', true); }
    if (op.t !== 'lock') deviceChanged(op);
    if (op.t === 'del') gear.tidy();
    if (op.t !== 'lock' && plugins) plugins.changed(op.t === 'track' ? { t: 'add', track: op.track } : op);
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
    midi.byHand();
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
    const was = transport, h = net.hostNow(), pos = was.playing ? posAt(h) : null;
    transport = {
        playing: t.playing === true,
        anchor: Number.isFinite(anchor) ? anchor : 0,
        step: Number.isFinite(step) ? step : 0,
        bpm: bpm >= 50 && bpm <= 200 ? bpm : project.bpm,
    };
    // Following another machine's clock moves the song by a hair, again and again: what is
    // scheduled stays, and nothing that sounds is cut.
    const same = pos !== null && transport.playing && Math.abs(posAt(h) - pos) < 0.5;
    if (!same) { nextStep = null; midi.moved(); }
    if (same && Math.abs(was.bpm - transport.bpm) < 0.6) return;
    ui.setPlaying(transport.playing);
    if (engine) engine.stopLoops();   // they restart in place on the next step if still playing
    if (recSync && app.recState !== 'idle') {
        if (!transport.playing) {
            // A take waiting for its bar has nothing to line up with once the music stops;
            // one already recording ends here and keeps what it has.
            if (app.recState === 'armed') { deviceStop = true; recFrom?.cancel(); ui.toast('Music stopped, so the take was cancelled'); }
            else { recFrom?.stop(); ui.toast('Music stopped, so the take ended here'); }
        } else if (transport.bpm !== recSync.bpm) {
            // The bar lines it was cut for have moved: a take at the old tempo would not loop.
            recFrom?.cancel();
            ui.toast('The tempo changed, so the take was cancelled. Press Rec again.');
        }
    }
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
    // Handling a plug-in render can hold this thread up: schedule further ahead meanwhile.
    const ahead = plugins && plugins.busy.size ? 0.4 : 0.12;
    for (let guard = 0; guard < 64; guard++) {
        const hs = transport.anchor + (nextStep - transport.step) * stepMs;
        const t = toCtxTime(hs, ts, perfNow) + (nextStep % 2 ? project.swing * stepMs / 1000 : 0);
        if (t > now + ahead) break;
        if (t >= now - 0.03) engine.playStep(project, nextStep, Math.max(t, now + 0.002));
        nextStep++;
    }
}

/** The step being heard now, or -1. */
function stepNow() {
    if (!transport.playing) return -1;
    const lat = ctx && ctx.outputLatency ? ctx.outputLatency * 1000 : 30;
    const p = Math.floor(posAt(net.hostNow() - lat));
    return p >= 0 ? p % loopSteps(project) : -1;
}

function frame() {
    const step = stepNow();
    ui.talking(id => (id === net.myId ? media.voiceLevel() : feedLevel('voice:' + id)));
    ui.frame(step, id => (id === 'input' ? audioIn.level() : id && id.startsWith('gear:') ? gear.level(id.slice(5)) : id === 'my-sound' ? media.soundLevel() : id && id.startsWith('feed:') ? feedLevel(id.slice(5)) : engine ? engine.level(id) : 0));
    if (deskPanel) deskPanel.frame();
    requestAnimationFrame(frame);
}

function ensureAudio() {
    if (!ctx) {
        ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'interactive' });
        desk.start(ctx);
        for (const i of inputs) desk.strip(i.key, { name: i.name, kind: 'in' });
        engine = new Engine(ctx, buffers, { to: desk.strip('jam', { name: 'The jam', kind: 'jam' }).in });
        engine.sync(project);
        for (const sid of recs.keys()) ensureBuffer(sid);
    }
    if (ctx.state !== 'running') ctx.resume();
}

// A worker keeps the scheduler ticking when the main thread is throttled.
const timer = new Worker('./timer-worker.js');
let beat = 0;
timer.onmessage = () => { tick(); midi.tick(); if (++beat % 2 === 0) apc.tick(); if (beat % 8 === 0) { midiPanel(); tv.refresh(); } };

// ---- the APC40 -------------------------------------------------------------------------

const APC_KEY = 'soupjam-apc';
const APC_NOTE = {
    on1: 'APC40 connected.', on2: 'APC40 mkII connected.', off: 'APC40 disconnected.',
    none: 'No APC40 found. Plug it in and it connects by itself.',
    busy: 'Another program is using the APC40. Turn it off there (SoupGrid 40, Resolume or Ableton Live), then connect again.',
    blocked: 'The browser did not allow MIDI. Allow MIDI devices for this site, then connect again.',
    nomidi: 'This browser cannot use MIDI controllers. Open SoupJam in Chrome, Edge or Firefox.',
};
const apc = new Controller({
    get project() { return project; },
    get recState() { return app.recState; },
    ui,
    op: o => app.op(o),
    playing: () => transport.playing,
    step: stepNow,
    togglePlay: () => app.togglePlay(),
    audio: () => app.audio(),
    audition: (t, row, len) => app.audition(t, row, len),
    toggleRecord: id => toggleRecord(id),
    toast: m => ui.toast(m),
    status(kind) {
        $('#apc-note').textContent = APC_NOTE[kind];
        // While waiting for one to be plugged in, the button turns it off too.
        const on = kind === 'none' || kind.startsWith('on');
        $('#apc-btn').textContent = on ? 'Disconnect APC40' : 'Connect APC40';
        $('#apc-btn').setAttribute('aria-pressed', String(on));
    },
});

function bindController() {
    const btn = $('#apc-btn');
    btn.addEventListener('click', async () => {
        if (btn.getAttribute('aria-pressed') === 'true') { localStorage.removeItem(APC_KEY); apc.stop(); return; }
        btn.disabled = true;
        await apc.start();
        btn.disabled = false;
        if (btn.getAttribute('aria-pressed') === 'true') localStorage.setItem(APC_KEY, '1');
    });
    // It was on last time and the browser still allows it: connect without asking.
    if (localStorage.getItem(APC_KEY) && navigator.permissions) {
        navigator.permissions.query({ name: 'midi', sysex: true }).then(s => { if (s.state === 'granted') apc.start(); }).catch(() => { /* unknown permission */ });
    }
}

// ---- MIDI keyboards, synths, drum machines and clock --------------------------------------

/** Puts the transport where another machine's clock says it is. Host (or solo) only. */
function leadTransport(step, at, bpm) {
    setTransport({ playing: true, anchor: net.hostNow() + at - performance.now(), step, bpm });
    net.sendTransport(transport);
}

const midi = new Midi({
    get project() { return project; },
    transport: () => transport,
    toHost: ms => ms + net.hostNow() - performance.now(),
    selected: () => project.tracks[ui.sel] || null,
    canLead: () => net.role !== 'guest',
    canEdit: id => app.canEdit(id),
    addNote: (id, k, v) => { if (project.tracks[id]) app.op({ t: 'note', id, k, v }); },
    play: (track, row, vel) => (engine && ctx.state === 'running' ? engine.hold(track, row, vel) : null),
    start(step, at, bpm) {
        ensureAudio();
        if (transport.playing) setTransport({ ...transport, playing: false });
        leadTransport(step, at, bpm);
        nextStep = Math.ceil(step - 1e-6);          // its first step is due this very moment
    },
    stop() { if (transport.playing) hostTransport(false); },
    sync(step, at, bpm) {
        const off = posAt(net.hostNow() + at - performance.now()) - step;
        if (Math.abs(off) * 15000 / bpm > 4 || Math.abs(bpm - transport.bpm) > 0.1) leadTransport(step, at, bpm);
    },
    tempo: bpm => app.op({ t: 'set', path: 'bpm', v: bpm }),
    op: o => app.op(o),
    toast: s => ui.toast(s),
    changed: () => { midiPanel(); devicesChanged(); },
    room: midiRoom,
    recorded: id => !!(engine && project.tracks[id] && engine.loopFor(project.tracks[id], project)),
});
let midiPanel = () => {};
let tv = { refresh() {} };

/** The room as midi.js sees it, or null outside one. */
function midiRoom() { return app.inRoom() ? { me: net.myId, host: users[0] && users[0].id, users, send: (to, data) => net.sendMidi(to, data) } : null; }

function bindMidi() {
    tv = bindTv({ toast: t => ui.toast(t), shares: () => [...media.tiles].filter(([id]) => id !== 'me' || !media.mine || !media.mine.given).map(([id, t]) => ({ id, name: t.name, stream: t.stream })),
        helper, inRoom: () => app.inRoom(), onAir: () => !!(media.mine && media.mine.given),
        air: stream => { if (media.mine && media.mine.given) media.stopScreen(); if (stream) { if (media.mine) ui.toast('Stop sharing your screen first.'); else media.startScreen(new MediaStream(stream.getVideoTracks().map(t => t.clone()))); } } });
    midiPanel = bindPanel(midi, { room: midiRoom, project: () => project, selected: () => project.tracks[ui.sel] || null });
    // It was on last time and the browser still allows it: connect without asking.
    if (midi.set.auto && navigator.permissions) {
        navigator.permissions.query({ name: 'midi' }).then(s => { if (s.state === 'granted') midi.start(); }).catch(() => { /* unknown permission */ });
    }
}

// ---- MIDI devices as tracks -----------------------------------------------------------------

/** Asks which connected device becomes a track. */
async function pickDevice() {
    if (project.order.length >= MAX_TRACKS) return ui.toast('Track limit reached (' + MAX_TRACKS + ')');
    $('#dev-say').textContent = 'Asking for your MIDI devices…';
    $('#dev-list').textContent = '';
    $('#dev-picker').hidden = false;
    $('#dev-close').focus();
    if (!midi.on) await midi.start();
    devicesChanged();
}

let ports = '';                 // what the lists on the page were drawn from
function devicesChanged() {
    if (!$('#dev-picker').hidden) {
        const all = midi.devices(), box = $('#dev-list');
        $('#dev-say').textContent = all.length ? 'Which one?' : midi.say();
        box.textContent = '';
        for (const d of all) {
            const b = document.createElement('button'), name = document.createElement('b'), what = document.createElement('span');
            b.type = 'button'; b.className = 'plug-choice';
            name.textContent = d.name;
            what.className = 'hint';
            what.textContent = midi.busy.has(d.name) ? 'in use by another program' : d.plays ? 'the track’s notes play on it' : 'a synth track that it plays';
            b.append(name, what);
            b.addEventListener('click', () => addDevice(d));
            box.append(b);
        }
    }
    const now = JSON.stringify([midi.on, midi.on && midi.names('outputs'), midi.set.routes]), t = project.tracks[ui.sel];
    if (now !== ports && t && t.type === 'midi') ui.renderInspector();
    ports = now;
}

function addDevice(d) {
    $('#dev-picker').hidden = true;
    if (project.order.length >= MAX_TRACKS) return ui.toast('Track limit reached (' + MAX_TRACKS + ')');
    const t = makeTrack(d.plays ? 'midi' : 'synth', cleanText(d.name, 20), null, project.order.length);
    if (d.plays && isDigitakt(d.name)) t.p.grid = 'tracks';
    const ch = midi.freeChannel(d.name);
    app.op({ t: 'add', track: t });
    if (d.plays) midi.route(t.id, d.name, ch); else midi.playedFrom(t.id, d.name, 0);
    ui.select(t.id);
    ui.toast(d.plays ? d.name + ' is a track now. Draw notes and press Play. Send live lets everyone hear it.' : d.name + ' plays its own synth track now.');
}

/** What the track's box shows about this computer. */
function device(t) {
    const r = (midi.set.routes[t.id] || [])[0], names = midi.on ? midi.names('outputs') : [];
    return { on: midi.on, port: midi.on && r ? r.port : '', ch: String((r && +r.ch) || 1), ports: r && midi.on && !names.includes(r.port) ? [...names, r.port] : names, live: gear.isLive(t.id), hearing: media.liveCount() };
}
function setDevice(id, port, ch) {
    if (port !== device(project.tracks[id]).port) gear.leave(id);      // another device, another sound
    midi.route(id, port, ch || midi.freeChannel(port));
    ui.renderInspector();
}

/** A device track live for everyone, or no longer. */
async function sendDevice(id, on) {
    ensureAudio();
    const t = project.tracks[id];
    if (!t || !(await gear.live(id, on))) return;
    // With a recording in its place the device is silent: it has to play again.
    if (t.loop && app.canEdit(id)) app.op({ t: 'loop', id, loop: null });
    ui.toast('Everyone hears ' + t.name + ' live now');
}

let deviceStop = false;         // Cancel was pressed while waiting for the loop

/** One round of the loop from the device, as the track's sound for everyone. */
async function recordDevice(id) {
    if (app.recState !== 'idle') { deviceStop = true; recFrom?.cancel(); return; }
    if (recOpening || !app.canEdit(id)) return;
    const len = loopSteps(project), secs = len * 15 / project.bpm;
    if (secs > MAX_SAMPLE_SECONDS) return ui.toast('The loop is longer than ' + MAX_SAMPLE_SECONDS + ' seconds. Choose fewer bars.');
    if (!audible(project).includes(id)) return ui.toast('This track is muted. Turn that off first.');
    recOpening = true;
    let from = null, letGo = () => {};
    try {
        ensureAudio();
        from = await gear.open(id, (await gear.choice(id)) ?? audioIn.settings.device);
        if (!from) return;
        letGo = gear.hold(from);
        recFrom = from.inp;
        if (ctx.state !== 'running') await ctx.resume();
        if (project.tracks[id] && project.tracks[id].loop) app.op({ t: 'loop', id, loop: null });     // the device plays again
        if (!transport.playing) app.togglePlay();
        for (let i = 0; i < 40 && !transport.playing; i++) await wait(50);
    } catch (e) { letGo(); throw e; } finally { recOpening = false; }
    if (!transport.playing || !project.tracks[id]) return letGo();

    // From the second round on: by then the end of the loop rings into its start.
    const stepMs = 15000 / transport.bpm, exact = len * stepMs / 1000;
    const at = Math.max(len, Math.ceil((posAt(net.hostNow()) + 400 / stepMs) / len) * len);
    const made = { bpm: project.bpm, bars: project.bars, swing: project.swing };
    const sync = recSync = { bpm: transport.bpm };
    deviceStop = false;
    setRecState('armed');
    // The audio clock can slip when an input opens, so where the loop starts in it is
    // worked out as late as possible.
    const left = () => (at - posAt(net.hostNow())) * 15000 / transport.bpm, off = () => deviceStop || !transport.playing || transport.bpm !== sync.bpm || !project.tracks[id];
    while (!off() && left() > 250) await wait(Math.min(100, left() - 200));
    if (off()) { recSync = null; letGo(); setRecState('idle'); return; }
    const ts = ctx.getOutputTimestamp ? ctx.getOutputTimestamp() : null, start = toCtxTime(transport.anchor + (at - transport.step) * stepMs, ts, performance.now());
    clearTimeout(recTimer);
    recTimer = setTimeout(() => { if (app.recState === 'armed' && from.inp.capturing) setRecState('rec'); }, Math.max(0, (start - ctx.currentTime) * 1000));
    const take = await from.inp.capture(start, start + exact);
    clearTimeout(recTimer);
    recSync = null;
    letGo();
    setRecState('idle');
    if (take === 'silent') return ui.toast('Nothing came in. Check which input its sound comes in on.');
    if (!take || !project.tracks[id]) return;
    if (take.duration < exact - 0.01) return ui.toast('The music stopped before the loop was full. Record it again.');
    if (made.bpm !== project.bpm || made.bars !== project.bars || made.swing !== project.swing) return ui.toast('The song changed meanwhile. Record it again.');
    try {
        const rec = await encodeLoop(take, exact);
        addSample(rec);
        net.sendSample(rec);
        app.op({ t: 'loop', id, loop: { sid: rec.sid, ...made } });
        ui.toast(project.tracks[id].name + ' is recorded. Everyone hears it now.');
    } catch (e) { ui.toast('Could not use that recording'); }
}

/** A take as a loop: exactly as long as the bars, at its own level, without a click at the seam. */
async function encodeLoop(take, secs) {
    const n = Math.round(secs * SAMPLE_RATE), off = new OfflineAudioContext(1, n, SAMPLE_RATE), src = off.createBufferSource();
    src.buffer = take;
    src.connect(off.destination);
    src.start();
    const d = (await off.startRendering()).getChannelData(0), pcm = new Int16Array(n), f = Math.round(SAMPLE_RATE * 0.002);
    for (let i = 0; i < n; i++) pcm[i] = Math.max(-32767, Math.min(32767, Math.round(d[i] * Math.min(1, i / f, (n - 1 - i) / f) * 32767)));
    return { sid: newSid(), name: 'DEVICE', sr: SAMPLE_RATE, pcm: pcm.buffer };
}

/** The notes of a device track changed: its recording is old, so its owner's device plays again. */
function deviceChanged(op) {
    const id = op.t === 'note' || op.t === 'clear' ? op.id : op.t === 'set' && /^tr\.[^.]+\.p\./.test(op.path) ? op.path.split('.')[1] : null;
    const t = id && project.tracks[id];
    if (!t || t.type !== 'midi' || !t.loop || !midi.on || !midi.set.routes[id]) return;
    const sid = t.loop.sid;
    setTimeout(() => {
        const now = project.tracks[id];
        if (!now || !now.loop || now.loop.sid !== sid) return;
        app.op({ t: 'loop', id, loop: null }, true);
        ui.toast(now.name + ' plays from the device again. Record it when it is ready.');
    }, 0);
}

// ---- samples --------------------------------------------------------------------------

function newSid() {
    const a = new Uint32Array(2);
    crypto.getRandomValues(a);
    return 's' + a[0].toString(36) + a[1].toString(36).slice(0, 4);
}

/** The sample records the current song points at, and no others. */
function usedSamples() {
    const used = new Set();
    for (const id of project.order) {
        const t = project.tracks[id];
        if (t && t.sample) used.add(t.sample.sid);
        if (t && t.loop) used.add(t.loop.sid);
    }
    return [...used].map(sid => recs.get(sid)).filter(Boolean);
}

const fromRoom = new Set();                  // sids that others sent, oldest first
const MAX_ROOM_BYTES = 384 * 1024 * 1024;

/** Sounds from the room that no track uses do not pile up for ever. */
function roomForMore() {
    let sum = 0;
    for (const sid of fromRoom) { const r = recs.get(sid); if (r) sum += r.pcm.byteLength; else fromRoom.delete(sid); }
    if (sum <= MAX_ROOM_BYTES) return;
    const used = new Set(usedSamples().map(r => r.sid));
    for (const sid of fromRoom) {
        if (sum <= MAX_ROOM_BYTES) break;
        if (used.has(sid)) continue;
        sum -= recs.get(sid).pcm.byteLength;
        fromRoom.delete(sid); recs.delete(sid); buffers.delete(sid);
        idbDrop(sid);
    }
}

function addSample(rec) {
    const r = checkSample(rec);
    if (!r) return;
    recs.set(r.sid, r);
    ensureBuffer(r.sid);
    // Rendered loops change with every knob turn: they live in memory only.
    if (!r.loop) idbPut(r);
    // A loop is not a track's sample: the inspector (and a knob in someone's hand) stays.
    if (!r.loop) ui.renderInspector();
}

/** Forgets rendered loops that no track points at any more (they can be megabytes each). */
function dropStaleLoops() {
    const used = new Set(usedSamples().map(r => r.sid));
    for (const [sid, r] of recs) if (r.loop && !used.has(sid)) { recs.delete(sid); buffers.delete(sid); }
}

function ensureBuffer(sid) {
    if (!ctx || buffers.has(sid)) return;
    const r = recs.get(sid);
    if (!r) return;
    const pcm = new Int16Array(r.pcm), ch = r.ch === 2 ? 2 : 1, n = pcm.length / ch;
    const buf = ctx.createBuffer(ch, n, r.sr);
    for (let c = 0; c < ch; c++) {
        const d = buf.getChannelData(c), at = c * n;
        for (let i = 0; i < n; i++) d[i] = pcm[at + i] / 32768;
    }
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

/** A decoded take or file → shared sample on the track. */
async function useBuffer(trackId, audioBuffer, name) {
    const rec = await encodeSample(audioBuffer, name);
    addSample(rec);
    net.sendSample(rec);
    app.op({ t: 'sample', id: trackId, sid: rec.sid, name: rec.name });
    return rec;
}

async function useAudio(trackId, arrayBuffer, name) {
    ensureAudio();
    try {
        const rec = await useBuffer(trackId, await ctx.decodeAudioData(arrayBuffer), name);
        app.audition(project.tracks[trackId], 12, 4);
        ui.toast(rec.name + ' shared with the room');
    } catch (e) {
        ui.toast('Could not read that audio');
    }
}

/** A chopped sample as it was: every slice on its own row, one after the other. */
function layOutSlices(id) {
    const t = project.tracks[id], rec = t && t.sample && recs.get(t.sample.sid), cuts = t ? +t.p.chop || 0 : 0;
    if (!rec || !cuts || !app.canEdit(id)) return;
    const steps = rec.pcm.byteLength / 2 / rec.sr / (15 / project.bpm), each = Math.max(1, Math.round(steps / cuts)), loop = loopSteps(project);
    app.op({ t: 'clear', id });
    for (let s = 0, i = 0; s < loop; s += each, i++) app.op({ t: 'note', id, k: (i % cuts) + ':' + s, v: { l: Math.min(64, each), v: 1 } });
}

async function loadSample(trackId, file) {
    if (!app.canEdit(trackId)) return;
    if (file.size > 40 * 1024 * 1024) return ui.toast('That file is too big');
    useAudio(trackId, await file.arrayBuffer(), file.name.replace(/\.[^.]+$/, ''));
}

// ---- external audio input -------------------------------------------------------------

/** Opens the saved input if it is not open yet. Returns false (and says why) if it can't. */
async function openInput(device, i = inputs[0]) {
    ensureAudio();
    try {
        await i.inp.open(ctx, desk.strips.get(i.key).in, device);
        await desk.opened(i.key, i.inp.label, i.inp.wasHeard);
        return true;
    } catch (e) {
        const why = e && e.name === 'NotAllowedError' ? 'Audio input was blocked — allow the microphone for this site'
            : e && (e.name === 'NotFoundError' || e.name === 'OverconstrainedError') ? 'That input is not connected'
            : 'Audio input not available' + (e && e.message ? ': ' + e.message : '');
        ui.toast(why);
        i.inp.onChange();
        return false;
    }
}

function setRecState(s) {
    app.recState = s;
    ui.renderInspector();
}

/**
 * Sampler record button. With the music playing and a bar length chosen, the take
 * arms, starts exactly on the next bar line and stops after that many bars, then lands
 * on the track as a sample (with a note placed where it was played, if the track is
 * empty) so it loops in time for everyone. Otherwise it records until Stop.
 */
async function toggleRecord(trackId) {
    if (app.recState === 'armed') { deviceStop = true; recFrom?.cancel(); return; }
    if (app.recState === 'rec') { recFrom?.stop(); return; }
    if (recOpening || !app.canEdit(trackId)) return;
    recOpening = true;
    try {
        const openedHere = !audioIn.live;
        if (openedHere && !(await openInput())) return;
        if (openedHere) recOpenedInput = true;
        recFrom = audioIn;
        if (ctx.state !== 'running') await ctx.resume();
    } finally {
        recOpening = false;
    }

    let from, to, at = null, bars = 0;
    if (app.recLength !== 'free' && transport.playing) {
        bars = Math.min(app.recLength === 'loop' ? project.bars : +app.recLength, project.bars);
        const stepMs = 15000 / transport.bpm, perfNow = performance.now();
        const ts = ctx.getOutputTimestamp ? ctx.getOutputTimestamp() : null;
        // Next bar line at least 60 ms out, so the tap is listening before it arrives.
        const bar = Math.max(transport.step, Math.ceil((posAt(net.hostNow()) + 60 / stepMs) / 16) * 16);
        from = toCtxTime(transport.anchor + (bar - transport.step) * stepMs, ts, perfNow);
        to = from + bars * 16 * stepMs / 1000;
        at = bar % loopSteps(project);
        if (to - from > MAX_SAMPLE_SECONDS) ui.toast('Takes are capped at ' + MAX_SAMPLE_SECONDS + ' s at this tempo');
        recSync = { bpm: transport.bpm };
        setRecState('armed');
        ui.toast('Armed — recording starts on the next bar');
        clearTimeout(recTimer);
        recTimer = setTimeout(() => { if (app.recState === 'armed' && audioIn.capturing) setRecState('rec'); }, Math.max(0, (from - ctx.currentTime) * 1000));
    } else {
        from = ctx.currentTime;
        to = Infinity;
        setRecState('rec');
        ui.toast(app.recLength === 'free' ? 'Recording… tap Stop when done' : 'Recording… (press Play first to record in time)');
    }

    const take = await audioIn.capture(from, to);
    clearTimeout(recTimer);
    recSync = null;
    setRecState('idle');
    // Rec opened the input only for this take: close it, so the browser's
    // microphone light goes off. An input picked under Audio in stays open.
    if (recOpenedInput) { recOpenedInput = false; if (audioIn.live && !media.sendingLive) { audioIn.close(); audioIn.onChange(); } }
    if (take === 'silent') return ui.toast('Nothing came in — check the input and its gain');
    if (!take) return;
    const tr = project.tracks[trackId];
    if (!tr) return;
    const name = 'IN ' + new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    try {
        const rec = await useBuffer(trackId, take, name);
        if (at !== null && project.tracks[trackId] && !Object.keys(project.tracks[trackId].notes).length) {
            app.op({ t: 'note', id: trackId, k: '12:' + at, v: { l: Math.min(64, bars * 16, loopSteps(project) - at), v: 1 } });
            ui.toast(rec.name + ' recorded in time and shared');
        } else ui.toast(rec.name + ' shared with the room');
    } catch (e) {
        ui.toast('Could not use that recording');
    }
}

/** An input chosen in the Mix pane or on its strip: '' is off, '*' the computer's own choice. */
async function pickInput(i, value) {
    ensureAudio();
    // A choice made here is the person's own: Rec must not close it afterwards.
    if (i.inp === audioIn) recOpenedInput = false;
    if (!value) { i.inp.close(); i.inp.onChange(); return; }
    if (await openInput(value === '*' ? '' : value, i)) ui.toast(mutedNote(i.inp.stream && i.inp.stream.getAudioTracks()[0]) || 'Input on' + (i.inp.label ? ': ' + i.inp.label : ''));
}

/** The "Audio in" box in the Mix pane: device, gain, hearing it, latency trim. */
function bindInputPanel() {
    const sel = $('#in-dev'), knobs = $('#in-knobs');
    const specs = [
        ['gain', 'Gain', 0, 2, 1],
        ['offset', 'Rec trim', -100, 250, 0, 1],
    ];
    for (const s of specs) {
        const r = ui._knob(s, audioIn.settings[s[0]], v => audioIn.set(s[0], v));
        if (s[0] === 'offset') r.title = 'Milliseconds to shift bar-synced takes later (+) or earlier (−) if they land off the beat';
        knobs.append(r);
    }
    const fill = async () => {
        const devs = await audioIn.devices().catch(() => []);
        const cur = audioIn.live ? audioIn.settings.device || '*' : '';
        sel.textContent = '';
        const opt = (value, text) => { const o = document.createElement('option'); o.value = value; o.textContent = text; sel.append(o); };
        opt('', 'Off');
        opt('*', 'Default input');
        devs.forEach((d, i) => opt(d.deviceId, d.label || 'Input ' + (i + 1)));
        if (cur && ![...sel.options].some(o => o.value === cur)) opt(cur, audioIn.label || 'Selected input');
        sel.value = cur;
        $('#audio-in').classList.toggle('live', audioIn.live);
    };
    audioIn.onChange = () => {
        if (!audioIn.live) desk.set('in1', 'b', false);      // with the input off there is nothing to send
        fill(); ui.renderInspector(); renderLive();
        if (deskPanel) deskPanel.refill();
    };
    audioIn2.onChange = () => { if (!audioIn2.live) desk.set('in2', 'b', false); if (deskPanel) deskPanel.refill(); };
    $('#in-send').addEventListener('click', () => sendInput(inputs[0], !desk.strips.get('in1')?.set.b));
    $('#in-hear').addEventListener('click', () => { ensureAudio(); desk.set('in1', 'a1', !desk.strips.get('in1').set.a1); });
    sel.addEventListener('change', () => pickInput(inputs[0], sel.value));
    if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) navigator.mediaDevices.addEventListener('devicechange', fill);
    fill();
}

// ---- files --------------------------------------------------------------------------------

let exporting = null;           // { stop } while a file is being made

/** The Export box: how long, and one file or one per track too. */
function exportWav() {
    if (!exporting) $('#ex-say').textContent = '';
    exportUI();
    $('#export-dlg').hidden = false;
}
const audible = p => { const solo = p.order.some(id => p.tracks[id].solo); return p.order.filter(id => !p.tracks[id].mute && (!solo || p.tracks[id].solo)); };
const exportSecs = () => +$('#ex-loops').value * loopSteps(project) * 15 / project.bpm;

function exportUI() {
    const s = exportSecs(), long = s > 600 || ($('#ex-tracks').checked && s * audible(project).length > 1500);
    $('#ex-time').textContent = Math.floor(s / 60) + ':' + String(Math.round(s % 60)).padStart(2, '0');
    $('#ex-go').disabled = !exporting && long;
    $('#ex-go').textContent = exporting ? 'Cancel' : 'Export';
    $('#ex-loops').disabled = $('#ex-tracks').disabled = !!exporting;
    if (long && !exporting) $('#ex-say').textContent = 'That is too long for one export. Choose fewer loops.';
    else if (/too long/.test($('#ex-say').textContent)) $('#ex-say').textContent = '';
}

async function runExport() {
    if (exporting) { exporting.stop = true; return; }
    const job = exporting = { stop: false }, say = t => { $('#ex-say').textContent = t; };
    const p = structuredClone(project), loops = +$('#ex-loops').value, each = $('#ex-tracks').checked, on = audible(p);
    const full = new Map(), notes = [], stopped = () => { if (job.stop) throw new Error('stop'); };
    exportUI();
    try {
        ensureAudio();
        for (const sid of recs.keys()) ensureBuffer(sid);
        const sounds = new Map(buffers);      // the room may move on meanwhile
        for (const id of on) {
            const t = p.tracks[id];
            if (t.type === 'midi' && !(t.loop && t.loop.bpm === p.bpm && t.loop.bars === p.bars && sounds.has(t.loop.sid))) notes.push(t.name + ': left out, because its sound is not recorded yet');
            if (!t.pl && !t.fx.length) continue;
            say('Playing ' + t.name + ' through its plug-ins…');
            if (plugins && plugins.canRender(t)) {
                try { const b = await plugins.whole(p, id, loops); if (b) full.set(id, b); stopped(); continue; } catch (e) { stopped(); notes.push(t.name + ': the plug-in failed (' + String(e.message || e).slice(0, 80) + ')'); }
            }
            // Somebody else's plug-in: this computer only has the loop they sent.
            const l = t.loop, have = l && l.bpm === p.bpm && l.bars === p.bars && sounds.has(l.sid);
            notes.push(t.name + (have ? ': used its loop from the jam, because its plug-ins are on another computer' : ': left out or without its plug-ins, because they are on another computer'));
            stopped();
        }
        say('Mixing…');
        const name = 'soupjam-' + new Date().toISOString().slice(0, 10), mix = await renderWav(p, sounds, loops, full);
        stopped();
        if (each) {
            const files = [[name + '/mix.wav', mix]];
            for (const [i, id] of on.entries()) {
                say('Track ' + (i + 1) + ' of ' + on.length + '…');
                files.push([name + '/' + String(i + 1).padStart(2, '0') + ' ' + (p.tracks[id].name.replace(/[<>:"/\\|?*]/g, '_') || 'Track') + '.wav', await renderWav(p, sounds, loops, full, id)]);
                stopped();
            }
            download(await zip(files), name + '.zip');
        } else download(mix, name + '.wav');
        say('Saved to your downloads.' + (notes.length ? ' ' + notes.join('. ') + '.' : ''));
    } catch (e) {
        say(job.stop ? 'Cancelled.' : 'Export failed: ' + String(e && e.message || e).slice(0, 120));
    }
    exporting = null;
    exportUI();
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
    const used = new Set(project.order.flatMap(id => { const t = project.tracks[id]; return [t.sample && t.sample.sid, t.type === 'midi' && t.loop && t.loop.sid]; }).filter(Boolean));
    const samples = [...recs.values()].filter(r => used.has(r.sid)).map(r => ({ sid: r.sid, name: r.name, sr: r.sr, pcm: b64(r.pcm) }));
    download(new Blob([JSON.stringify({ soupjam: 1, project, samples })], { type: 'application/json' }), 'song.soupjam.json');
}

async function loadFile(file) {
    if (net.role === 'guest') return ui.toast('Only the host can load a song');
    if (!project.order.every(id => app.canEdit(id))) return;      // it would replace a locked track
    try {
        const data = JSON.parse(await file.text());
        const p = sanitizeProject(data && data.project);
        if (!p) throw new Error('bad file');
        for (const s of Array.isArray(data.samples) ? data.samples : []) {
            const rec = checkSample({ sid: s.sid, name: s.name, sr: s.sr, pcm: typeof s.pcm === 'string' ? unb64(s.pcm) : null });
            if (rec) { addSample(rec); net.sendSample(rec); }
        }
        keepOwnSong = false;        // a song the person picked is theirs to save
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
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

// ---- persistence (solo / host only: a guest's screen shows someone else's song) ------------

function saveSoon() {
    if (net.role === 'guest' || keepOwnSong) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(writeSong, 800);
}

function writeSong() {
    saveTimer = null;
    try { localStorage.setItem(SAVE_KEY, JSON.stringify(project)); } catch (e) { /* storage full */ }
}

/** Writes a waiting save now, before another song takes this one's place. */
function flushSave() {
    if (saveTimer === null) return;
    clearTimeout(saveTimer);
    writeSong();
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

async function idbDrop(sid) {
    const db = await openIdb();
    if (db) try { db.transaction('samples', 'readwrite').objectStore('samples').delete(sid); } catch (e) { /* ignore */ }
}

async function idbLoadAll() {
    const db = await openIdb();
    if (!db) return;
    const req = db.transaction('samples').objectStore('samples').getAll();
    req.onsuccess = () => { for (const r of req.result || []) { const c = checkSample(r); if (c) recs.set(c.sid, c); } ui.renderInspector(); };
}

// ---- lobby, sharing, status -----------------------------------------------------------------

function myName() { return cleanText($('#name').value, 20) || 'Guest'; }

/** The invite link. The key sits after the #, which a browser never sends to a server. */
// A page served by the local helper lives at 127.0.0.1, which only this computer
// can open. Its invite links point at the public SoupJam, where a friend joins
// with nothing but a browser.
const PUBLIC_PAGE = 'https://www.lucidsoup.com/soupjam/';

function roomLink(code) {
    const k = net.invite && net.invite.key;
    const page = helper.own ? PUBLIC_PAGE : location.origin + location.pathname;
    return page + '?room=' + code + (k ? '#k=' + k : '');
}

const HELPER_PAGE = 'http://127.0.0.1:7777/soupjam/';

/**
 * Points the "in my helper" links at this same jam on the helper's own page,
 * where VST3 plug-ins work. The key travels after the #, so it is never sent to
 * a server, not even the helper. Only for browsers that cannot connect to the
 * helper from here; the text next to the link says to start it first.
 */
function toHelper(code, key) {
    if (net.code && net.role !== 'offline') { code = net.code; key = net.invite && net.invite.key; }
    const have = useLinks && !helper.present && validCode(code) && validKey(key) && !/Android|iPhone|iPad/.test(navigator.userAgent);
    for (const a of document.querySelectorAll('[data-to-helper]')) {
        a.href = have ? HELPER_PAGE + '?room=' + code + '#k=' + key : HELPER_PAGE;
        // The host's page holds the jam: it has to stay open until the new one is in.
        a.target = net.role === 'host' ? '_blank' : '';
        a.rel = 'noopener';
    }
    // The app takes the same invite through its own kind of link.
    const known = !helper.own && validCode(code) && validKey(key);
    for (const a of document.querySelectorAll('[data-to-app]')) { if (known) a.href = 'soupjam://join?room=' + code + '#k=' + key; a.hidden = !known; }
    $('#gh-app').hidden = !known;
    $('#lobby-app').hidden = helper.own || /Android|iPhone|iPad/.test(navigator.userAgent);
    $('#lobby-helper').hidden = !have;
    $('#gh-jam').hidden = !have;
    $('#gh-jam-note').textContent = net.role === 'host'
        ? 'Start the helper first. A new tab opens: let yourself in here, then close this tab. The jam goes on there.'
        : 'Start the helper first. The host lets you in again.';
}

/** Reads a room code and key from a pasted invite link, or a bare code. */
function parseInvite(text) {
    const s = String(text || '').trim();
    const m = s.match(/[?&]room=([A-Za-z0-9]{6})/), k = s.match(/(?:[#&]|%23)k=([a-f0-9]{32})/);   // some chat apps write # as %23
    if (m) return { code: m[1].toUpperCase(), key: k ? k[1] : null };
    const bare = s.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
    return { code: bare, key: null };
}

const KEY_STORE = 'soupjam.key.';   // per tab: a reload can knock again without the link

async function share() {
    if (!net.code || net.role === 'offline') {
        ui.toast('Start or join a jam first');
        return;
    }
    if (net.role === 'guest') {
        ui.toast('Only the host sends invite links. Ask them for one for your friend.');
        return;
    }
    ui.renderInvite(invitePanel());
    $('#invite-panel').hidden = false;
}

/** What the invite panel shows and does (host only). */
function invitePanel() {
    return {
        link: roomLink(net.code),
        expires: net.invite ? net.invite.expires : 0,
        ttl: net.invite ? net.invite.ttl : '2h',
        ttls: Object.keys(INVITE_TTLS),
        listed: net.door.listed, title: net.door.title, titleHint: jamTitle(), listState,
        locked: !!net.door.lock, password: net.door.lock ? roomPassword : '',
        always: [
            ...net.users.filter(u => net.canAlways(u.id)).map(u => ({ name: u.name, on: net.isAlways(u.id), set: on => { net.always(u.id, on); ui.renderInvite(invitePanel()); } })),
            ...app.passes.given.filter(p => !net.passInUse(p.pass)).map(p => ({ name: p.name + ' (not here now)', on: true, set: () => { app.passes.end(p.pass); ui.renderInvite(invitePanel()); } })),
        ],
        async door(change) {
            await net.setDoor(change);
            if (change.password !== undefined) {
                roomPassword = change.password;
                ui.toast(change.password ? 'Password set. New people need it.' : 'Password removed.');
            }
            listing.set(net.role === 'host' && net.door.listed);
            ui.renderInvite(invitePanel());
        },
        async copy() {
            const url = roomLink(net.code);
            try {
                if (navigator.share && matchMedia('(pointer: coarse)').matches) await navigator.share({ title: 'Join my SoupJam', text: 'Room ' + net.code, url });
                else { await navigator.clipboard.writeText(url); ui.toast('Link copied. Send it only to the people you want in.'); }
            } catch (e) { /* share sheet dismissed */ }
        },
        renew(ttl) {
            net.newInvite(ttl);
            ui.renderInvite(invitePanel());
            ui.toast('New link made. The old link no longer works.');
        },
    };
}

// ---- the list of active rooms, and passwords ----

let roomPassword = '';      // the host's own, to show it again; it never leaves this page
let listState = 'off';
const jamTitle = () => (net.door.title || myName() + '’s jam');
const listing = new Listing(
    () => ({ code: net.code, title: jamTitle(), host: myName(), people: net.users.length, locked: !!net.door.lock }),
    s => { listState = s; if (!$('#invite-panel').hidden && net.role === 'host' && !$('#invite-panel').contains(document.activeElement)) ui.renderInvite(invitePanel()); },
);

let looking = null;
async function lookForRooms() {
    if (looking) return;
    const rooms = [];
    const show = (more) => ui.renderRooms({ rooms, ...more }, r => { if (looking) looking.stop(); joinRoom(r.code); });
    show({ looking: true });
    looking = findRooms(r => { if (r.code !== net.code || net.role === 'offline') { rooms.push(r); show({ looking: true }); } });
    let error = false;
    try { await looking; } catch (e) { error = !rooms.length; }
    looking = null;
    show({ error });
}

async function joinRoom(c) {
    localStorage.setItem(NAME_KEY, myName());
    // Without a key only a listed room opens; the host's answer says so.
    const key = sessionStorage.getItem(KEY_STORE + c);
    ensureAudio();
    const ok = await net.join(c, 0, key);
    if (!ok && !/^(denied|error)/.test(document.body.dataset.net || '')) $('#lobby-msg').textContent = 'No jam answered on ' + c + '. The host may have closed it.';
}

/** The password box: open while the host waits for a password, closed in any other state. */
function passwordBox(state, detail) {
    const dlg = $('#pass-dlg'), open = state === 'password';
    if (open) {
        $('#pass-say').textContent = detail === 'again' ? 'That is not the password. Try again.' : 'Room ' + net.code + ' has a password. Ask the host for it.';
        $('#pass-go').disabled = false;
        $('#pass-in').value = '';
    }
    dlg.hidden = !open;
    if (open) $('#pass-in').focus();
}

const DENIED = {
    removed: 'The host took you out of this jam.',
    badpass: 'That was not the password. Ask the host for it.',
    locked: 'Too many wrong passwords. Try again in a few minutes.',
    cancelled: 'You did not join.',
    old: 'This invite link no longer works. Ask the host for a new one.',
    nokey: 'The code alone does not open the door. Copy the whole invite link from your friend, then paste it here.',
    expired: 'This invite link has expired. Ask the host for a new one.',
    busy: 'The host has too many people waiting. Try again in a minute.',
    full: 'This jam is full.',
    declined: 'The host did not let you in.',
    timeout: 'The host did not answer in time. Try again.',
};

function status(state, detail) {
    document.body.dataset.net = state + (detail ? ':' + detail : '');
    const labels = {
        host: 'Hosting · room ' + detail, guest: 'In room ' + detail, connecting: detail,
        error: detail, taken: 'Room ' + detail + ' is in use', offline: detail || 'Solo',
        password: 'This room has a password',
        waiting: 'Waiting for the host to let you in…', denied: DENIED[detail] || DENIED.declined,
    };
    ui.status(labels[state] || detail, state);
    passwordBox(state, detail);
    if (state === 'guest') roomPassword = '';
    listing.set(net.role === 'host' && net.door.listed);
    if (state === 'offline' || state === 'error' || state === 'denied') media.offline();
    media.render();
    if (state === 'host' || state === 'guest' || state === 'offline') midi.usersChanged();
    $('#room-code').textContent = net.code && (state === 'host' || state === 'guest') ? net.code : '—';
    if (state === 'host' || state === 'guest') {
        history.replaceState(null, '', '?room=' + net.code);
        $('#lobby').hidden = true;
        // Plug-in tracks this browser rendered on its own are still its own in the room.
        if (state === 'host' && net.myId) {
            // A new jam starts unlocked. When the host left, the room id is now ours: the
            // locks we had come with us, and the old host's stay the old host's.
            for (const id of project.order) {
                const t = project.tracks[id];
                if (!t.lock) continue;
                if (!net.prevId) t.lock = null;
                else if (t.lock.id === net.prevId) t.lock.id = net.myId;
                else if (t.lock.id === net.myId) t.lock.id = 'gone';
            }
            for (const id of project.order) {
                const t = project.tracks[id];
                if (t.by && (t.by === 'solo' || (net.prevId && t.by === net.prevId))) app.op({ t: 'by', id, by: net.myId }, true);
            }
        }
    }
    if (state === 'host' || state === 'guest' || state === 'offline') { ui.renderTracks(); ui.renderInspector(); }
    if (state === 'error' || state === 'taken' || state === 'waiting' || state === 'denied') {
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
    // The key comes from the # of the invite link. It is moved out of the address
    // bar at once (into this tab's own storage), so it is not left in the history.
    const hashKey = (location.hash.match(/k=([a-f0-9]{32})/) || [])[1];
    if (validCode(code) && validKey(hashKey)) sessionStorage.setItem(KEY_STORE + code, hashKey);
    let inviteKey = validCode(code) ? sessionStorage.getItem(KEY_STORE + code) : null;
    if (location.hash) history.replaceState(null, '', location.pathname + location.search);
    if (validCode(code)) {
        $('#code').value = code;
        $('#lobby-msg').textContent = validKey(inviteKey)
            ? 'You were invited to room ' + code + '. The host lets you in.'
            : 'Room ' + code + ': paste the whole invite link the host sent you.';
        $('#join').classList.add('hot');
        toHelper(code, inviteKey);
    }
    // On the helper's page nobody arrives through a link, so pasting is one push.
    $('#paste').hidden = !(helper.own && navigator.clipboard && navigator.clipboard.readText);
    $('#paste').addEventListener('click', async () => {
        let text = '';
        try { text = await navigator.clipboard.readText(); } catch (e) { $('#code').focus(); $('#lobby-msg').textContent = 'Push Ctrl+V to paste the invite link.'; return; }
        const inv = parseInvite(text);
        if (!inv.key || !validCode(inv.code)) { $('#lobby-msg').textContent = 'There is no SoupJam invite link on the clipboard. Copy the whole link first.'; return; }
        $('#code').value = text;
        $('#code').dispatchEvent(new Event('input'));
        $('#lobby-msg').textContent = 'Room ' + inv.code + '. Push Join; the host lets you in.';
    });
    $('#lobby-get').addEventListener('click', () => { ui.getHelper(); });
    $('#lobby-app-get').addEventListener('click', () => { ui.getHelper(); });
    $('#lobby-connect-go').addEventListener('click', connectHelper);
    $('#gh-connect').addEventListener('click', connectHelper);
    $('#gh-disconnect').addEventListener('click', async () => {
        try { await helper.disconnect(); } catch (e) { ui.toast('Disconnected here. ' + String(e.message || e)); }
        dropPlugins();
    });
    $('#plug-helper').addEventListener('click', () => { $('#plug-picker').hidden = true; ui.getHelper(); });
    helperUI();
    helper.reconnect().then(ok => { if (ok && !plugins) { helperUI(); return usePlugins(); } });
    const remember = () => localStorage.setItem(NAME_KEY, myName());
    $('#start').addEventListener('click', async () => {
        remember();
        ensureAudio();
        let ok = false;
        for (let i = 0; i < 3 && !ok; i++) ok = await net.host(newCode(), false, { listed: $('#start-listed').checked, password: $('#start-pass').value });
        roomPassword = ok ? $('#start-pass').value : '';
        if (!ok) $('#lobby-msg').textContent = 'Could not open a room. Check your connection, or play solo.';
    });
    $('#join').addEventListener('click', async () => {
        const c = $('#code').value.trim().toUpperCase();
        if (!validCode(c)) { $('#lobby-msg').textContent = 'Paste the invite link the host sent you.'; return; }
        await joinRoom(c);
    });
    $('#rooms-find').addEventListener('click', lookForRooms);
    $('#pass-form').addEventListener('submit', e => {
        e.preventDefault();
        const text = $('#pass-in').value;
        if (!text) return;
        $('#pass-go').disabled = true;
        $('#pass-say').textContent = 'Checking…';
        net.answerPassword(text);
    });
    $('#pass-no').addEventListener('click', () => { net.close(); status('denied', 'cancelled'); });
    $('#solo').addEventListener('click', () => { remember(); enterSolo(); });
    $('#code').addEventListener('input', e => {
        // A pasted invite link fills in the code and keeps its key for this tab.
        const inv = parseInvite(e.target.value);
        if (inv.key && validCode(inv.code)) { sessionStorage.setItem(KEY_STORE + inv.code, inv.key); inviteKey = inv.key; }
        e.target.value = inv.code;
        toHelper(inv.code, sessionStorage.getItem(KEY_STORE + inv.code));
    });
    $('#lobby-open').addEventListener('click', () => { $('#lobby').hidden = false; });
    $('#invite-close').addEventListener('click', () => { $('#invite-panel').hidden = true; });
    $('#gh-close').addEventListener('click', closeHelper);
    $('#get-helper').addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); closeHelper(); } });
    $('#plug-close').addEventListener('click', () => { $('#plug-picker').hidden = true; });
}

// ---- updating: one push, and back into the same jam --------------------------------------------

const BACK_KEY = 'soupjam.back', BACK_MS = 10 * 60e3;
const wait = ms => new Promise(r => setTimeout(r, ms));

/** What the button says while the app is busy (nothing: it can be pushed again). */
function updateSay(text) {
    const b = $('#update-btn');
    b.textContent = text || 'Update';
    b.disabled = !!text;
}

function updateReady() {
    const b = $('#update-btn');
    b.hidden = false;
    b.classList.add('hot');
    b.title = 'A new version of SoupJam is ready. You come back to the same jam.';
}

/** Keeps what it takes to come back, and leaves the room. → why not, or ''. */
async function leaveForUpdate() {
    if (app.recState !== 'idle') return 'Stop the recording first, then push Update.';
    flushSave();
    localStorage.setItem(NAME_KEY, myName());
    const inRoom = app.inRoom(), mine = inRoom ? project.order.filter(id => project.tracks[id].lock && project.tracks[id].lock.id === net.myId) : [];
    if (inRoom || $('#lobby').hidden) {
        const back = { at: Date.now(), room: inRoom ? net.code : '', key: net.invite ? net.invite.key : net.joinKey, invite: net.invite, door: net.door,
            id: net.myId, host: net.role === 'host', alone: users.length < 2, locks: mine, keep: keepOwnSong, project, midi: midi.share };
        try { localStorage.setItem(BACK_KEY, JSON.stringify(back)); } catch (e) { return 'There is no room left to keep your song. Save it to a file first.'; }
    }
    if (inRoom) {
        // Our room id changes, so our locks would shut us out too. They are set again later.
        for (const id of mine) app.lock(id, false);
        await wait(150);
        net.leave();
        await wait(150);
    }
    return '';
}

/** After an update: the same song and, if there was one, the same room. */
async function comeBack() {
    let b = null;
    try { b = JSON.parse(localStorage.getItem(BACK_KEY) || 'null'); localStorage.removeItem(BACK_KEY); } catch (e) { return; }
    if (!b || !(Date.now() - b.at < BACK_MS)) return;
    app.adoptProject(b.project);
    keepOwnSong = b.keep === true;
    ensureAudio();
    if (ctx.state !== 'running') document.addEventListener('pointerdown', ensureAudio, { once: true });
    if (!validCode(b.room)) { enterSolo(); return; }

    const say = t => { $('#lobby-msg').textContent = t; };
    const door = cleanDoor(b.door), invite = cleanInvite(b.invite);
    say('Coming back to room ' + b.room + '…');
    let ok = false;
    if (!b.alone) {
        // Whoever is still there has the room now, or is just taking it over.
        for (let i = 0; i < (b.host ? 5 : 10) && !ok; i++) {
            if (i) { await wait(2000); if (net.role !== 'offline') return; }     // the person did something else meanwhile
            net.code = b.room;
            if (door) net.door = door;                              // the password, so nobody has to type it again
            ok = await net.join(b.room, 0, b.key);
            if (!ok && /^denied/.test(document.body.dataset.net || '')) return;     // the lobby says why
        }
    }
    if (!ok && (b.alone || b.host)) {
        for (let i = 0; i < 8 && !ok; i++) {
            if (i) { await wait(2000); if (net.role !== 'offline' && net.role !== 'connecting') return; }
            net.invite = invite;                                    // the link you gave out goes on working
            if (door) net.door = door;
            ok = await net.host(b.room, true);
        }
        if (ok && !net.inviteValid()) net.newInvite();
    }
    if (!ok) { enterSolo(); ui.toast('Room ' + b.room + ' did not answer. Your copy of the song is here.'); return; }
    for (const id of project.order) if (b.id && project.tracks[id].by === b.id) app.op({ t: 'by', id, by: net.myId }, true);
    for (const id of Array.isArray(b.locks) ? b.locks : []) app.lock(id, true);
    if (b.midi === true) midi.sharing(true);
}

/** The app has the button all the time. In a browser it comes when the site has a newer page. */
function bindUpdate() {
    const btn = $('#update-btn');
    updateSay('');
    if (inApp) {
        btn.hidden = false;
        // The very first apps know nothing of this button. A script brings those up to date.
        let old = false;
        fetch('/version.json').then(r => r.json()).then(v => { old = v.script === true; }).catch(() => { /* a newer app */ });
        btn.addEventListener('click', () => { if (old) ui.toast('Close SoupJam and run “Update SoupJam” again.'); else window.open('/soupjam-app/update'); });
        return;
    }
    if (helper.own) return;
    btn.addEventListener('click', async () => {
        updateSay('Updating…');
        const no = await leaveForUpdate();
        if (no) { ui.toast(no); updateSay(''); return; }
        location.reload();
    });
    const own = Number(new URL(import.meta.url).searchParams.get('v'));
    const look = async () => {
        if (!btn.hidden) return;
        try {
            const page = await (await fetch(location.pathname, { cache: 'no-store' })).text();
            if (own && Number((/main\.js\?v=(\d+)/.exec(page) || [])[1]) > own) updateReady();
        } catch (e) { /* no connection: the next look */ }
    };
    setInterval(look, 3 * 60e3);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) look(); });
}

// ---- start ----------------------------------------------------------------------------------

// Surface unexpected failures on the page (and in the test dump) instead of failing silently.
window.addEventListener('error', e => { document.body.dataset.err = String(e.message).slice(0, 200); });
window.addEventListener('unhandledrejection', e => {
    document.body.dataset.err = String(e.reason && (e.reason.message || e.reason)).slice(0, 200);
    status('error', 'Something went wrong: ' + document.body.dataset.err);
});

bindLobby();
bindInputPanel();
bindUpdate();
$('#ex-go').addEventListener('click', runExport);
$('#ex-loops').addEventListener('change', exportUI);
$('#ex-tracks').addEventListener('change', exportUI);
$('#dev-close').addEventListener('click', () => { $('#dev-picker').hidden = true; });
$('#ex-close').addEventListener('click', () => { $('#export-dlg').hidden = true; });
bindController();
bindMidi();
window.addEventListener('pagehide', () => { net.leave(); listing.stop(); if (apc.on) apc.stop(); midi.quiet(); });
ui.full();
ui.showPane('edit');
idbLoadAll();
comeBack();
requestAnimationFrame(frame);
