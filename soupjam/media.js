/* SoupJam screen sharing.

   The song travels as tiny ops through the host (net.js). Pictures and sound do
   not: they go straight from the person who shares to each person who watches,
   as a WebRTC call. WebRTC encrypts every call end to end (DTLS-SRTP), so the
   PeerJS broker and any TURN relay only ever carry scrambled bytes.

   Rules that keep it private:
     - Only you can start a share of your screen, and only through the browser's
       own picker, where you choose the screen, window or tab.
     - A share goes to the people who are in the room, and to people who join
       while it runs. Your browser shows who is watching. Stop ends it for all.
     - A call is answered only when it comes from someone who is in the room.
       Anything else is dropped without a word.

   Sound of a share: the call always carries one sound track, fed by a small
   mixer here. So the sound can be added, switched off or replaced while people
   watch, with no new call. The one thing it must not carry is SoupJam itself,
   because everyone already plays the song: where the browser cannot leave that
   out, the sound starts off and says why. On the watching side it goes through
   the page's own mix (main.js), next to the live inputs.

   Tiles: each person who shares gets one tile on the stage. A tile can grow to
   the whole window, go full screen, change its volume, or be hidden on this
   device only. */

import { cleanText } from './state.js?v=7';
import { Control } from './control.js?v=6';

const $ = sel => document.querySelector(sel);
const el = (tag, attrs = {}, kids = []) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
        if (k === 'text') e.textContent = v;
        else if (k === 'class') e.className = v;
        else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
        else e.setAttribute(k, v);
    }
    for (const kid of [].concat(kids)) if (kid) e.append(kid);
    return e;
};

const VIDEO_BITRATE = 2500000;   // enough for small text on a DAW screen at 1080p
const MAX_VIEWERS = 8;           // one encode per viewer; past this the sharer's upload gives out

const PICK = () => ({
    video: { frameRate: { ideal: 30, max: 30 }, width: { ideal: 1920 }, height: { ideal: 1080 } },
    // Sound from the shared tab or computer, without SoupJam's own sound: everyone
    // already plays the song themselves, and hearing it twice is an echo.
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: { ideal: 2 }, restrictOwnAudio: true, suppressLocalAudioPlayback: false },
    selfBrowserSurface: 'exclude',
    surfaceSwitching: 'include',
    systemAudio: 'include',
    windowAudio: 'system',       // sharing only the DAW's window brings the sound too
});

/** Would this sound carry SoupJam's own? Another tab never does; the computer's sound does unless the browser leaves us out. */
export function hearsItself(surface, track) {
    if (surface === 'browser') return false;
    const s = track.getSettings ? track.getSettings() : {};
    if (typeof s.restrictOwnAudio === 'boolean') return !s.restrictOwnAudio;
    const can = navigator.mediaDevices.getSupportedConstraints ? navigator.mediaDevices.getSupportedConstraints() : {};
    return !can.restrictOwnAudio;
}

/** Opus defaults to mono speech. Music wants stereo, a high bitrate and no voice tricks. */
export function musicSdp(sdp) {
    return String(sdp).replace(/a=fmtp:(\d+) ([^\r\n]*useinbandfec=1[^\r\n]*)/g, (line, pt, params) => {
        const keep = params.split(';').filter(p => !/^(stereo|sprop-stereo|maxaveragebitrate|cbr|usedtx)=/.test(p.trim()));
        keep.push('stereo=1', 'sprop-stereo=1', 'maxaveragebitrate=256000', 'usedtx=0');
        return 'a=fmtp:' + pt + ' ' + keep.join(';');
    });
}

/** The level at an analyser: o.meter. Keeps its buffer in o._buf. */
export function peak(o) {
    const a = o._buf || (o._buf = new Float32Array(512));
    o.meter.getFloatTimeDomainData(a);
    let pk = 0;
    for (let i = 0; i < a.length; i++) pk = Math.max(pk, Math.abs(a[i]));
    return pk;
}

const MAC = /Macintosh/.test(navigator.userAgent);
const MAC_ALLOW = 'Allow SoupJam (or your browser) in System Settings, Privacy & Security, Screen & System Audio Recording. Then start it again.';
/** macOS said no to the sound: the track is there, but it ended before it began. */
const refused = stream => { const t = stream.getAudioTracks()[0]; return !!t && t.readyState === 'ended'; };

const surfaceOf = stream => { const v = stream.getVideoTracks()[0]; return v && v.getSettings ? v.getSettings().displaySurface || '' : ''; };

export { contentRect } from './control.js?v=6';

/** The computer can have an input muted; the browser then gives silence and says so. '' when all is well. */
export function mutedNote(track) {
    return track && track.muted ? (cleanText(track.label, 60) || 'That input') + ' is muted in the sound settings of this computer. Turn it on there, and it works here at once.' : '';
}

export class Media {
    /**
     * @param {object} app   me(), toast(msg), myId(), users(), sendMedia(state),
     *   audioCtx(), strip(key, name, to) -> { in } and unstrip(key) (mixer strips), onLiveIn(id, stream, name, on), onLiveOn(id, on), onLiveGone(id), setFeedVol(id, v)
     */
    constructor(app) {
        this.app = app;
        this.peers = new WeakSet();     // PeerJS peers we have hooked
        this.peer = null;
        this.mine = null;               // { stream, calls: Map<peerId, call>, retry: Map }
        this.tiles = new Map();         // peerId -> { call, stream, box, video, name, hidden }
        this.liveOut = null;            // our live sound: { stream, calls, retry, label }
        this.liveIn = new Map();        // peerId -> call carrying their live sound
        this.voiceOut = null;           // our microphone: { stream, calls, retry, on }
        this.big = false;
        this.control = new Control(this, app.helper || { present: false, health: async () => null, canControl: false });
        this._bindStatic();
    }

    get canShare() { return !!(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia); }

    get sharing() { return !!this.mine; }

    // ---- wiring ---------------------------------------------------------------

    /** Called by net.js each time it makes a PeerJS peer. */
    attach(peer) {
        this.peer = peer;
        if (this.peers.has(peer)) return;
        this.peers.add(peer);
        peer.on('call', call => this._incoming(call));
    }

    _member(id) { return this.app.users().some(u => u.id === id && id !== this.app.myId()); }

    _name(id) {
        const u = this.app.users().find(x => x.id === id);
        return u ? u.name : 'Someone';
    }

    _color(id) {
        const u = this.app.users().find(x => x.id === id);
        return u ? u.color : '#8A5CF6';
    }

    // ---- sharing my screen -----------------------------------------------------

    /** Shares a picked screen or window; or this picture, when one is given (SoupTV's Spout and NDI). */
    async startScreen(given) {
        if (this.mine) return;
        if (!given && !this.canShare) { this.app.toast('This browser cannot share a screen. Try Chrome, Edge or Firefox on a computer.'); return; }
        if (!this.app.online()) { this.app.toast('Start or join a jam first'); return; }
        let stream;
        try {
            stream = given || await navigator.mediaDevices.getDisplayMedia(PICK());
        } catch (e) {
            if (e && e.name !== 'NotAllowedError' && e.name !== 'AbortError') this.app.toast('Could not share the screen: ' + cleanText(e.message || e.name, 80));
            return;
        }
        const v = stream.getVideoTracks()[0];
        if (v) {
            try { v.contentHint = given ? 'motion' : 'detail'; } catch (e) { /* older browsers */ }
            v.addEventListener('ended', () => this.stopScreen());
        }
        const ctx = this.app.audioCtx();
        const mix = ctx.createMediaStreamDestination(), gain = ctx.createGain(), meter = ctx.createAnalyser();
        meter.fftSize = 512;
        gain.connect(mix);
        gain.connect(meter);
        for (const t of mix.stream.getAudioTracks()) { try { t.contentHint = 'music'; } catch (e) { /* */ } }
        this.mine = {
            stream: new MediaStream([...stream.getVideoTracks(), ...mix.stream.getAudioTracks()]),
            calls: new Map(), retry: new Map(), surface: given ? 'feed' : surfaceOf(stream), given: given || null,
            ctx, gain, meter, src: null, track: null, soundOn: false, own: false,
        };
        if (!this._takeSound(stream, this.mine.surface) && refused(stream)) this._noSound();
        this._showMine();
        this.reconcile();
        this.app.sendMedia({ screen: true, sound: this.mine.soundOn });
        this.render();
        if (this.mine.track && this.mine.own) this.app.toast('Sound is off: this browser would send the jam too, and friends would hear it twice. Share a tab instead, or use the newest Chrome or Edge.');
    }

    /** Puts the sound that came with a pick into the share. False when there was none. */
    _takeSound(stream, surface) {
        const m = this.mine, track = stream.getAudioTracks()[0];
        if (!track || track.readyState === 'ended') return false;
        this._dropSound();
        m.track = track;
        m.src = m.ctx.createMediaStreamSource(new MediaStream([track]));
        const strip = this.app.strip && this.app.strip('share', 'My computer', m.gain);
        m.src.connect(strip ? strip.in : m.gain);
        m.own = hearsItself(surface, track);
        track.addEventListener('ended', () => { if (this.mine === m && m.track === track) { const never = !m.heard; this._dropSound(); this._tellSound(); if (never && MAC) this._noSound(); } });
        this._soundOn(!m.own);
        return true;
    }

    _noSound() { this.app.toast(MAC ? 'macOS kept the sound back; your picture is shared. ' + MAC_ALLOW : 'This computer kept the sound back; your picture is shared.'); }

    _dropSound() {
        const m = this.mine;
        if (!m || !m.track) return;
        try { m.src.disconnect(); } catch (e) { /* gone */ }
        m.track.stop();
        m.track = m.src = null;
        if (this.app.unstrip) this.app.unstrip('share');
        m.soundOn = false;
    }

    _soundOn(on) {
        const m = this.mine;
        m.soundOn = on;
        m.gain.gain.setTargetAtTime(on ? 1 : 0, m.ctx.currentTime, 0.02);   // a short fade, so no click
    }

    _tellSound() {
        this.app.sendMedia({ sound: !!(this.mine && this.mine.soundOn) });
        this.render();
    }

    /** The sound button on our own tile: off, on, or pick some when the share has none. */
    async toggleSound() {
        const m = this.mine;
        if (!m) return;
        if (m.track) {
            this._soundOn(!m.soundOn);
            if (m.soundOn && m.own) this.app.toast('Friends may hear the jam twice now. Turn the sound off again if they do.');
            this._tellSound();
            return;
        }
        let more;
        try { more = await navigator.mediaDevices.getDisplayMedia(PICK()); } catch (e) { return; }
        const got = this.mine === m && this._takeSound(more, surfaceOf(more));
        more.getVideoTracks().forEach(t => t.stop());       // only its sound is wanted; the picture stays
        if (this.mine !== m) { more.getTracks().forEach(t => t.stop()); return; }
        if (!got && refused(more)) this._noSound();
        else if (!got) this.app.toast('No sound came with that. In the window where you choose, turn on the switch that shares the sound too.');
        else if (m.own) this.app.toast('Sound is off: this browser would send the jam too. Share a tab instead, or use the newest Chrome or Edge.');
        this._tellSound();
    }

    /** How loud our shared sound is now, for the meter on our tile. */
    soundLevel() {
        if (!this.mine || !this.mine.soundOn) return 0;
        const v = peak(this.mine);
        if (v > 0.001 && !this.mine.heard) { this.mine.heard = true; this.render(); }
        return v;
    }

    stopScreen() {
        const m = this.mine;
        if (!m) return;
        this.control.need = '';
        this.control.stop('share');
        this._dropSound();
        this.mine = null;
        this._endOut(m);
        m.stream.getTracks().forEach(t => t.stop());
        m.gain.disconnect();
        this._dropTile('me');
        this.app.sendMedia({ screen: false });
        this.render();
    }

    /** Calls everyone in the room who is not getting our shares yet; hangs up on people who left. */
    reconcile() {
        if (!this.peer || this.peer.destroyed || !this.peer.open) return;
        const ids = this.app.users().map(u => u.id).filter(id => id !== this.app.myId());
        for (const [kind, out] of [['screen', this.mine], ['live', this.liveOut], ['voice', this.voiceOut]]) {
            if (!out) continue;
            for (const [id, c] of out.calls) if (!ids.includes(id)) { try { c.close(); } catch (e) { /* */ } out.calls.delete(id); }
            for (const id of ids) {
                if (out.calls.has(id) || out.calls.size >= MAX_VIEWERS) continue;
                this._callOut(kind, out, id);
            }
        }
        this.render();
    }

    _callOut(kind, out, id) {
        let call;
        try {
            call = this.peer.call(id, out.stream, kind === 'voice'
                ? { metadata: { kind } }        // speech: the browser's own voice settings are right
                : { metadata: kind === 'screen' ? { kind, sound: out.soundOn } : { kind }, sdpTransform: musicSdp });
        } catch (e) { return; }
        if (!call) return;
        out.calls.set(id, call);
        const pc = call.peerConnection;
        if (pc) {
            pc.addEventListener('connectionstatechange', () => { if (pc.connectionState === 'connected') this._tune(pc, kind); });
            // A call that was dropped unanswered (it can reach someone a moment before
            // they are in the room) never connects: hang up and try again.
            setTimeout(() => { if (out.calls.get(id) === call && pc.connectionState !== 'connected') { try { call.close(); } catch (e) { /* */ } } }, 12000);
        }
        const lost = () => {
            if (out.calls.get(id) !== call) return;
            out.calls.delete(id);
            this.render();
            if (out.stopped) return;
            // A dropped listener who is still in the room gets called again.
            clearTimeout(out.retry.get(id));
            out.retry.set(id, setTimeout(() => this.reconcile(), 1500));
        };
        call.on('close', lost);
        call.on('error', lost);
    }

    _endOut(out) {
        out.stopped = true;
        for (const c of out.calls.values()) { try { c.close(); } catch (e) { /* gone */ } }
        for (const t of out.retry.values()) clearTimeout(t);
        out.calls.clear();
    }

    // ---- live sound to the room (a friend in Reason, a guitar, a synth) -------------------

    get sendingLive() { return !!this.liveOut; }

    /** Sends a stream (the Audio in input after Gain) to everyone in the room. */
    startLive(stream, label) {
        if (this.liveOut || !stream) return;
        if (!this.app.online()) { this.app.toast('Start or join a jam first'); return false; }
        for (const t of stream.getAudioTracks()) { try { t.contentHint = 'music'; } catch (e) { /* */ } }
        this.liveOut = { stream, label: cleanText(label, 40), calls: new Map(), retry: new Map() };
        this.reconcile();
        this.app.sendMedia({ live: true });
        this.render();
        return true;
    }

    stopLive() {
        const out = this.liveOut;
        if (!out) return;
        this.liveOut = null;
        this._endOut(out);
        this.app.sendMedia({ live: false });
        this.render();
    }

    // ---- voice chat -------------------------------------------------------------------------

    /** The Talk button: opens the microphone, then mutes and unmutes it. */
    async toggleVoice() {
        if (this.voiceOut) {
            const v = this.voiceOut;
            v.on = !v.on;
            for (const t of v.mic.getAudioTracks()) t.enabled = v.on;
            this.render();
            return;
        }
        if (this._micAsked) return;
        if (!this.app.online()) { this.app.toast('Start or join a jam first'); return; }
        this._micAsked = true;
        let stream;
        try {
            // A voice wants what an instrument must not have: the jam that comes out of the
            // speakers is taken out again, and so is the noise of the room.
            stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: { ideal: 1 } } });
        } catch (e) {
            this.app.toast(e && e.name === 'NotAllowedError' ? 'The browser did not allow the microphone. Allow it for this site, then push Talk again.'
                : e && e.name === 'NotFoundError' ? 'No microphone found on this device.' : 'Could not open the microphone: ' + cleanText((e && (e.message || e.name)) || '', 80));
            return;
        } finally { this._micAsked = false; }
        if (!this.app.online()) { stream.getTracks().forEach(t => t.stop()); return; }    // left while the browser asked
        const track = stream.getAudioTracks()[0];
        try { track.contentHint = 'speech'; } catch (e) { /* */ }
        track.addEventListener('ended', () => this.stopVoice());                          // unplugged
        const ctx = this.app.audioCtx(), src = ctx.createMediaStreamSource(stream), meter = ctx.createAnalyser();
        meter.fftSize = 512;
        src.connect(meter);
        // Through the mixer, for the fader, the gate and the comp; one plain channel comes out.
        let sent = stream;
        if (this.app.strip) {
            const out = ctx.createMediaStreamDestination();
            out.channelCount = 1;
            src.connect(this.app.strip('mic', 'My mic', out).in);
            sent = out.stream;
            try { sent.getAudioTracks()[0].contentHint = 'speech'; } catch (e) { /* */ }
        }
        this.voiceOut = { stream: sent, mic: stream, src, meter, on: true, calls: new Map(), retry: new Map() };
        this.reconcile();
        if (mutedNote(track)) this.app.toast(mutedNote(track));
        this.app.sendMedia({ voice: true });
        this.render();
    }

    /** Lets go of the microphone. */
    stopVoice() {
        const v = this.voiceOut;
        if (!v) return;
        this.voiceOut = null;
        this._endOut(v);
        v.src.disconnect();
        v.mic.getTracks().forEach(t => t.stop());
        if (this.app.unstrip) this.app.unstrip('mic');
        this.app.sendMedia({ voice: false });
        this.render();
    }

    /** How loud our own voice is now. */
    voiceLevel() { return this.voiceOut && this.voiceOut.on ? peak(this.voiceOut) : 0; }

    _endIn(key) {
        const c = this.liveIn.get(key);
        if (!c) return;
        this.liveIn.delete(key);
        try { c.close(); } catch (e) { /* */ }
        this.app.onLiveGone(key);
    }

    liveCount() { return this.liveOut ? this.liveOut.calls.size : 0; }

    _tune(pc, kind) {
        for (const s of pc.getSenders()) {
            if (!s.track || !s.getParameters) continue;
            const p = s.getParameters();
            if (!p.encodings || !p.encodings.length) p.encodings = [{}];
            if (s.track.kind === 'video') {
                p.encodings[0].maxBitrate = VIDEO_BITRATE;
                p.degradationPreference = 'maintain-resolution';
            } else {
                p.encodings[0].maxBitrate = kind === 'voice' ? 64000 : 256000;     // music is not a phone call
            }
            s.setParameters(p).catch(() => { /* the browser keeps its own choice */ });
        }
    }

    // ---- watching someone else ---------------------------------------------------

    _incoming(call) {
        const kind = call.metadata && call.metadata.kind;
        if (!['screen', 'live', 'voice'].includes(kind) || !this._member(call.peer)) {
            try { call.close(); } catch (e) { /* */ }
            return;
        }
        call.answer(undefined, kind === 'voice' ? {} : { sdpTransform: musicSdp });
        if (kind !== 'screen') {
            const key = kind === 'live' ? call.peer : 'voice:' + call.peer;
            const prev = this.liveIn.get(key);
            this.liveIn.set(key, call);
            if (prev && prev !== call) { try { prev.close(); } catch (e) { /* */ } }
            call.on('stream', stream => { if (this.liveIn.get(key) === call) this.app.onLiveIn(key, stream, this._name(call.peer), true); });
            const gone = () => { if (this.liveIn.get(key) === call) this._endIn(key); };
            call.on('close', gone);
            call.on('error', gone);
            return;
        }
        const quiet = call.metadata.sound === false;     // an older SoupJam does not say: then it has sound
        call.on('stream', stream => {
            this._showTile(call.peer, call, stream);
            const t = this.tiles.get(call.peer);
            if (!t || t.call !== call || t.heard || !stream.getAudioTracks().length) return;
            t.heard = true;
            if (t.sound === undefined) t.sound = !quiet;
            this.app.onLiveIn('screen:' + call.peer, stream, this._name(call.peer) + "'s screen", t.sound);
            this.render();
        });
        const gone = () => { const t = this.tiles.get(call.peer); if (t && t.call === call) this._dropTile(call.peer); };
        call.on('close', gone);
        call.on('error', gone);
    }

    /** A side channel from someone in the room (screen control). */
    onCtl(conn) {
        if (!this._member(conn.peer)) { conn.on('open', () => conn.close()); return; }
        this.control.incoming(conn);
    }

    /** A room message: someone started or stopped a share. */
    onMedia(from, data) {
        if (!data || typeof data !== 'object') return;
        if (data.screen === false) this._dropTile(from);
        const tile = this.tiles.get(from);
        if (typeof data.sound === 'boolean' && tile && from !== this.app.myId()) {
            tile.sound = data.sound;
            this.app.onLiveOn('screen:' + from, data.sound);
            this.render();
        }
        if (data.live === false) this._endIn(from);
        if (data.voice === false) this._endIn('voice:' + from);
        if (data.live === true && from !== this.app.myId()) this.app.toast(this._name(from) + ' is sending live sound');
        if (data.screen === true && from !== this.app.myId()) this.app.toast(this._name(from) + ' is sharing a screen');
    }

    /** Someone left the room: their tile goes, and so does our call to them. */
    usersChanged() {
        const ids = new Set(this.app.users().map(u => u.id));
        for (const id of [...this.tiles.keys()]) if (id !== 'me' && !ids.has(id)) this._dropTile(id);
        if (this.control.grant && !ids.has(this.control.grant.id)) this.control.stop('left');
        for (const [key, c] of [...this.liveIn]) if (!ids.has(c.peer)) this._endIn(key);
        this.reconcile();
        this.render();
    }

    /** We left the room (or it ended): every share and tile goes. */
    offline() {
        this.stopScreen();
        this.stopLive();
        this.stopVoice();
        for (const key of [...this.liveIn.keys()]) this._endIn(key);
        for (const id of [...this.tiles.keys()]) this._dropTile(id);
        this.render();
    }

    // ---- the stage ------------------------------------------------------------------

    _bindStatic() {
        const share = $('#screen-btn'), stage = $('#stage-btn');
        if (share) share.addEventListener('click', () => (this.mine ? this.stopScreen() : this.startScreen()));
        if (stage) stage.addEventListener('click', () => this.toggleStage());
        const talk = $('#voice-btn');
        if (talk) talk.addEventListener('click', () => this.toggleVoice());
        const grow = $('#stage-grow'), close = $('#stage-close');
        if (grow) grow.addEventListener('click', () => { this.big = !this.big; this.render(); });
        if (close) close.addEventListener('click', () => this.toggleStage(false));
        document.addEventListener('keydown', e => { if (e.key === 'Escape' && this.big) { this.big = false; this.render(); } });
    }

    toggleStage(open) {
        const s = $('#stage');
        if (!s) return;
        s.hidden = open === undefined ? !s.hidden : !open;
        this.render();
    }

    _showMine() {
        const m = this.mine;
        this._showTile('me', null, m.stream, true);
    }

    _showTile(id, call, stream, mine) {
        // PeerJS says "stream" once per track (picture, then sound): one tile per call.
        const had = this.tiles.get(id);
        if (had && call && had.call === call) {
            if (had.video.srcObject !== stream) had.video.srcObject = stream;
            return;
        }
        this._dropTile(id, true);
        const video = el('video', { autoplay: '', playsinline: '' });
        video.muted = true;              // our own is never played back; the others go through the mix
        video.srcObject = stream;
        const name = mine ? 'Your screen' : this._name(id) + "'s screen";
        const vol = el('input', { type: 'range', min: 0, max: 1, step: 0.01, value: 0.9, class: 'tile-vol', 'data-feed': 'screen:' + id, 'aria-label': 'Volume for ' + name, title: 'Volume of the shared sound' });
        vol.addEventListener('input', () => this.app.setFeedVol('screen:' + id, +vol.value));
        const snd = mine ? el('button', { class: 'small', type: 'button', onclick: () => this.toggleSound() }) : null;
        const lvl = mine ? el('span', { class: 'meter', 'data-track': 'my-sound', title: 'The sound your friends get' }, [el('i')]) : null;
        const ctlBtn = mine ? null : el('button', { class: 'small ctl-btn', type: 'button', text: 'Ask to control', title: 'Ask to use their mouse and keyboard. They decide.', onclick: () => this.control.ask(id, true) });
        const tools = el('div', { class: 'tile-tools' }, [
            mine ? lvl : vol,
            snd,
            el('button', { class: 'small', text: 'Full screen', type: 'button', onclick: () => { (video.requestFullscreen || video.webkitEnterFullscreen || (() => {})).call(video); } }),
            ctlBtn,
            mine
                ? el('button', { class: 'small danger', text: 'Stop sharing', type: 'button', onclick: () => this.stopScreen() })
                : el('button', { class: 'small', text: 'Hide', type: 'button', title: 'Hide it on this device only', onclick: () => { const t = this.tiles.get(id); if (t) { t.hidden = true; this.render(); } } }),
        ]);
        const label = el('div', { class: 'tile-label' }, [
            el('span', { class: 'dot', style: 'background:' + (mine ? this.app.me().color : this._color(id)) }),
            el('span', { text: name }),
            el('span', { class: 'tile-note' }),
        ]);
        const box = el('figure', { class: 'tile' + (mine ? ' mine' : '') }, [video, el('figcaption', {}, [label, tools])]);
        $('#stage-tiles').append(box);
        const t = { call, stream, box, video, name, hidden: false, mine: !!mine, note: label.lastChild, ctl: ctlBtn, vol, snd, lvl };
        if (!mine) this.control.bindTile(id, t);
        this.tiles.set(id, t);
        const play = video.play();
        if (play && play.catch) play.catch(() => { /* it starts with the next click */ });
        // A share is news: open the stage the first time a new one arrives.
        if (!mine) $('#stage').hidden = false;
        this.render();
    }

    _dropTile(id, quiet) {
        const t = this.tiles.get(id);
        if (!t) return;
        this.tiles.delete(id);
        if (id !== 'me') { this.control.end(id); this.app.onLiveGone('screen:' + id); }
        try { t.video.srcObject = null; } catch (e) { /* */ }
        t.box.remove();
        if (t.call) { try { t.call.close(); } catch (e) { /* */ } }
        if (!quiet) this.render();
    }

    /** Brings buttons, counts and the stage size in line with what is live. */
    render() {
        const share = $('#screen-btn'), stageBtn = $('#stage-btn'), stage = $('#stage');
        if (share) {
            share.hidden = !this.canShare;
            share.textContent = this.mine ? '■ Stop sharing' : 'Share screen';
            share.classList.toggle('live', !!this.mine);
            share.setAttribute('aria-pressed', String(!!this.mine));
        }
        const talk = $('#voice-btn');
        if (talk) {
            const v = this.voiceOut;
            talk.hidden = !this.app.online() || !(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
            talk.textContent = !v ? 'Talk' : v.on ? 'Mic: on' : 'Mic: muted';
            talk.title = !v ? 'Voice chat: talk to everyone in the room' : v.on ? 'Mute your microphone' : 'Unmute your microphone';
            talk.classList.toggle('live', !!v && v.on);
            talk.setAttribute('aria-pressed', String(!!v && v.on));
        }
        const others = [...this.tiles.entries()].filter(([id]) => id !== 'me');
        const visible = [...this.tiles.values()].filter(t => !t.hidden);
        for (const [id, t] of this.tiles) {
            t.box.hidden = t.hidden;
            t.vol.hidden = !t.sound;
            if (!t.ctl) continue;
            const st = this.control.stateFor(id);
            t.ctl.textContent = st === 'on' ? '■ Stop control' : st === 'asking' ? 'Asking… (cancel)' : 'Ask to control';
            t.box.classList.toggle('controlling', st === 'on');
        }
        if (stageBtn) {
            stageBtn.hidden = this.tiles.size === 0;
            stageBtn.textContent = 'Screens · ' + this.tiles.size;
        }
        if (this.app.onLiveCount) this.app.onLiveCount(this.liveCount());
        const mineTile = this.tiles.get('me');
        if (mineTile && this.mine) {
            const n = this.mine.calls.size;
            const m = this.mine;
            mineTile.snd.textContent = !m.track ? 'Add sound' : m.soundOn ? 'Sound: on' : 'Sound: off';
            mineTile.snd.classList.toggle('go', m.soundOn);
            mineTile.snd.title = m.track ? 'Your friends hear what your computer or the shared tab plays, without the jam itself' : 'This share has no sound. Choose where the sound comes from; the picture stays.';
            mineTile.lvl.hidden = !m.soundOn;
            const quiet = m.soundOn && !m.heard;
            mineTile.note.textContent = (n ? ' · ' + n + ' watching' : ' · nobody else in the room yet') + (quiet ? ' · no sound from this computer yet' : '');
            mineTile.note.title = quiet ? MAC ? 'Play something. Still nothing? ' + MAC_ALLOW : 'Play something. Nothing from your music program? It uses ASIO, which no other program can hear: choose Windows audio (shared) in its audio settings. Your own speakers stay as they are.' : '';
        }
        if (stage) {
            stage.classList.toggle('big', this.big);
            const grow = $('#stage-grow');
            if (grow) grow.textContent = this.big ? 'Smaller' : 'Bigger';
            if (!this.tiles.size) stage.hidden = true;
            stage.dataset.count = String(visible.length);
        }
        // Hidden tiles come back from the Screens button.
        if (stageBtn && others.some(([, t]) => t.hidden)) {
            stageBtn.onclick = () => { for (const t of this.tiles.values()) t.hidden = false; this.toggleStage(true); };
        } else if (stageBtn) {
            stageBtn.onclick = null;
        }
    }
}
