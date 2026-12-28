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

   Tiles: each person who shares gets one tile on the stage. A tile can grow to
   the whole window, go full screen, change its volume, or be hidden on this
   device only. */

import { cleanText } from './state.js?v=2';
import { Control } from './control.js?v=5';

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

/** Opus defaults to mono speech. Music wants stereo, a high bitrate and no voice tricks. */
export function musicSdp(sdp) {
    return String(sdp).replace(/a=fmtp:(\d+) ([^\r\n]*useinbandfec=1[^\r\n]*)/g, (line, pt, params) => {
        const keep = params.split(';').filter(p => !/^(stereo|sprop-stereo|maxaveragebitrate|cbr|usedtx)=/.test(p.trim()));
        keep.push('stereo=1', 'sprop-stereo=1', 'maxaveragebitrate=256000', 'usedtx=0');
        return 'a=fmtp:' + pt + ' ' + keep.join(';');
    });
}

export { contentRect } from './control.js?v=5';

export class Media {
    /**
     * @param {object} app   me(), toast(msg), myId(), users(), sendMedia(state)
     */
    constructor(app) {
        this.app = app;
        this.peers = new WeakSet();     // PeerJS peers we have hooked
        this.peer = null;
        this.mine = null;               // { stream, calls: Map<peerId, call>, retry: Map }
        this.tiles = new Map();         // peerId -> { call, stream, box, video, name, hidden }
        this.liveOut = null;            // our live sound: { stream, calls, retry, label }
        this.liveIn = new Map();        // peerId -> call carrying their live sound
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

    async startScreen() {
        if (this.mine) return;
        if (!this.canShare) { this.app.toast('This browser cannot share a screen. Try Chrome, Edge or Firefox on a computer.'); return; }
        if (!this.app.online()) { this.app.toast('Start or join a jam first'); return; }
        let stream;
        try {
            stream = await navigator.mediaDevices.getDisplayMedia({
                video: { frameRate: { ideal: 30, max: 30 }, width: { ideal: 1920 }, height: { ideal: 1080 } },
                // Sound from the shared tab or screen, without SoupJam's own sound: everyone
                // already plays the song themselves, and hearing it twice is an echo.
                audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, restrictOwnAudio: true, suppressLocalAudioPlayback: false },
                selfBrowserSurface: 'exclude',
                surfaceSwitching: 'include',
                systemAudio: 'include',
            });
        } catch (e) {
            if (e && e.name !== 'NotAllowedError' && e.name !== 'AbortError') this.app.toast('Could not share the screen: ' + cleanText(e.message || e.name, 80));
            return;
        }
        const v = stream.getVideoTracks()[0];
        if (v) {
            try { v.contentHint = 'detail'; } catch (e) { /* older browsers */ }
            v.addEventListener('ended', () => this.stopScreen());
        }
        this.mine = { stream, calls: new Map(), retry: new Map(), surface: v && v.getSettings ? v.getSettings().displaySurface || '' : '' };
        this._showMine();
        this.reconcile();
        this.app.sendMedia({ screen: true });
        this.render();
    }

    stopScreen() {
        const m = this.mine;
        if (!m) return;
        this.control.need = '';
        this.control.stop('share');
        this.mine = null;
        this._endOut(m);
        m.stream.getTracks().forEach(t => t.stop());
        this._dropTile('me');
        this.app.sendMedia({ screen: false });
        this.render();
    }

    /** Calls everyone in the room who is not getting our shares yet; hangs up on people who left. */
    reconcile() {
        if (!this.peer || this.peer.destroyed || !this.peer.open) return;
        const ids = this.app.users().map(u => u.id).filter(id => id !== this.app.myId());
        for (const [kind, out] of [['screen', this.mine], ['live', this.liveOut]]) {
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
            call = this.peer.call(id, out.stream, { metadata: { kind }, sdpTransform: musicSdp });
        } catch (e) { return; }
        if (!call) return;
        out.calls.set(id, call);
        const pc = call.peerConnection;
        if (pc) {
            pc.addEventListener('connectionstatechange', () => { if (pc.connectionState === 'connected') this._tune(pc); });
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

    liveCount() { return this.liveOut ? this.liveOut.calls.size : 0; }

    _tune(pc) {
        for (const s of pc.getSenders()) {
            if (!s.track || !s.getParameters) continue;
            const p = s.getParameters();
            if (!p.encodings || !p.encodings.length) p.encodings = [{}];
            if (s.track.kind === 'video') {
                p.encodings[0].maxBitrate = VIDEO_BITRATE;
                p.degradationPreference = 'maintain-resolution';
            } else {
                p.encodings[0].maxBitrate = 256000;     // music, not a phone call
            }
            s.setParameters(p).catch(() => { /* the browser keeps its own choice */ });
        }
    }

    // ---- watching someone else ---------------------------------------------------

    _incoming(call) {
        const kind = call.metadata && call.metadata.kind;
        if ((kind !== 'screen' && kind !== 'live') || !this._member(call.peer)) {
            try { call.close(); } catch (e) { /* */ }
            return;
        }
        call.answer(undefined, { sdpTransform: musicSdp });
        if (kind === 'live') {
            const id = call.peer;
            call.on('stream', stream => { if (this.app.onLiveIn) this.app.onLiveIn(id, stream, this._name(id)); });
            const gone = () => { if (this.liveIn.get(id) === call) { this.liveIn.delete(id); if (this.app.onLiveGone) this.app.onLiveGone(id); } };
            const prev = this.liveIn.get(id);
            if (prev && prev !== call) { try { prev.close(); } catch (e) { /* */ } }
            this.liveIn.set(id, call);
            call.on('close', gone);
            call.on('error', gone);
            return;
        }
        call.on('stream', stream => this._showTile(call.peer, call, stream));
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
        if (data.live === false) { const c = this.liveIn.get(from); if (c) { this.liveIn.delete(from); try { c.close(); } catch (e) { /* */ } if (this.app.onLiveGone) this.app.onLiveGone(from); } }
        if (data.live === true && from !== this.app.myId()) this.app.toast(this._name(from) + ' is sending live sound');
        if (data.screen === true && from !== this.app.myId()) this.app.toast(this._name(from) + ' is sharing a screen');
    }

    /** Someone left the room: their tile goes, and so does our call to them. */
    usersChanged() {
        const ids = new Set(this.app.users().map(u => u.id));
        for (const id of [...this.tiles.keys()]) if (id !== 'me' && !ids.has(id)) this._dropTile(id);
        if (this.control.grant && !ids.has(this.control.grant.id)) this.control.stop('left');
        for (const id of [...this.liveIn.keys()]) if (!ids.has(id)) { const c = this.liveIn.get(id); this.liveIn.delete(id); try { c.close(); } catch (e) { /* */ } if (this.app.onLiveGone) this.app.onLiveGone(id); }
        this.reconcile();
        this.render();
    }

    /** We left the room (or it ended): every share and tile goes. */
    offline() {
        this.stopScreen();
        this.stopLive();
        for (const id of [...this.liveIn.keys()]) { const c = this.liveIn.get(id); this.liveIn.delete(id); try { c.close(); } catch (e) { /* */ } if (this.app.onLiveGone) this.app.onLiveGone(id); }
        for (const id of [...this.tiles.keys()]) this._dropTile(id);
        this.render();
    }

    // ---- the stage ------------------------------------------------------------------

    _bindStatic() {
        const share = $('#screen-btn'), stage = $('#stage-btn');
        if (share) share.addEventListener('click', () => (this.mine ? this.stopScreen() : this.startScreen()));
        if (stage) stage.addEventListener('click', () => this.toggleStage());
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
        video.muted = !!mine;            // never play our own share back to ourselves
        video.srcObject = stream;
        const name = mine ? 'Your screen' : this._name(id) + "'s screen";
        const vol = el('input', { type: 'range', min: 0, max: 1, step: 0.01, value: 1, class: 'tile-vol', 'aria-label': 'Volume for ' + name, title: 'Volume of the shared sound' });
        vol.addEventListener('input', () => { video.volume = +vol.value; if (video.muted && +vol.value > 0 && !mine) video.muted = false; });
        const hasAudio = stream.getAudioTracks().length > 0;
        const ctlBtn = mine ? null : el('button', { class: 'small ctl-btn', type: 'button', text: 'Ask to control', title: 'Ask to use their mouse and keyboard. They decide.', onclick: () => this.control.ask(id, true) });
        const tools = el('div', { class: 'tile-tools' }, [
            !mine && hasAudio ? vol : null,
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
        const t = { call, stream, box, video, name, hidden: false, mine: !!mine, note: label.lastChild, ctl: ctlBtn };
        if (!mine) this.control.bindTile(id, t);
        this.tiles.set(id, t);
        const play = video.play();
        if (play && play.catch) play.catch(() => {
            // Autoplay with sound was refused: play silent, and let one tap bring the sound.
            video.muted = true;
            video.play().catch(() => {});
            if (!mine && hasAudio) t.note.textContent = ' · tap the volume to hear it';
        });
        // A share is news: open the stage the first time a new one arrives.
        if (!mine) $('#stage').hidden = false;
        this.render();
    }

    _dropTile(id, quiet) {
        const t = this.tiles.get(id);
        if (!t) return;
        this.tiles.delete(id);
        if (id !== 'me') this.control.end(id);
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
        const others = [...this.tiles.entries()].filter(([id]) => id !== 'me');
        const visible = [...this.tiles.values()].filter(t => !t.hidden);
        for (const [id, t] of this.tiles) {
            t.box.hidden = t.hidden;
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
            mineTile.note.textContent = n ? ' · ' + n + ' watching' : ' · nobody else in the room yet';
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
