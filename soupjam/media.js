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

import { cleanText } from './state.js';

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

/** Where the picture really sits inside a <video> drawn with object-fit: contain. */
export function contentRect(boxW, boxH, vidW, vidH) {
    if (!(boxW > 0 && boxH > 0 && vidW > 0 && vidH > 0)) return { x: 0, y: 0, w: boxW || 0, h: boxH || 0 };
    const s = Math.min(boxW / vidW, boxH / vidH);
    const w = vidW * s, h = vidH * s;
    return { x: (boxW - w) / 2, y: (boxH - h) / 2, w, h };
}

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
        this.big = false;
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
        this.mine = null;
        for (const c of m.calls.values()) { try { c.close(); } catch (e) { /* gone */ } }
        for (const t of m.retry.values()) clearTimeout(t);
        m.stream.getTracks().forEach(t => t.stop());
        this._dropTile('me');
        this.app.sendMedia({ screen: false });
        this.render();
    }

    /** Calls everyone in the room who is not watching yet; hangs up on people who left. */
    reconcile() {
        const m = this.mine;
        if (!m || !this.peer || this.peer.destroyed || !this.peer.open) return;
        const ids = this.app.users().map(u => u.id).filter(id => id !== this.app.myId());
        for (const [id, c] of m.calls) if (!ids.includes(id)) { try { c.close(); } catch (e) { /* */ } m.calls.delete(id); }
        for (const id of ids) {
            if (m.calls.has(id) || m.calls.size >= MAX_VIEWERS) continue;
            let call;
            try {
                call = this.peer.call(id, m.stream, { metadata: { kind: 'screen' }, sdpTransform: musicSdp });
            } catch (e) { continue; }
            if (!call) continue;
            m.calls.set(id, call);
            const pc = call.peerConnection;
            if (pc) pc.addEventListener('connectionstatechange', () => { if (pc.connectionState === 'connected') this._tune(pc); });
            const lost = () => {
                if (!this.mine || this.mine.calls.get(id) !== call) return;
                this.mine.calls.delete(id);
                this.render();
                // A dropped viewer who is still in the room gets called again.
                clearTimeout(this.mine.retry.get(id));
                this.mine.retry.set(id, setTimeout(() => this.reconcile(), 1500));
            };
            call.on('close', lost);
            call.on('error', lost);
        }
        this.render();
    }

    _tune(pc) {
        for (const s of pc.getSenders()) {
            if (!s.track || s.track.kind !== 'video' || !s.getParameters) continue;
            const p = s.getParameters();
            if (!p.encodings || !p.encodings.length) p.encodings = [{}];
            p.encodings[0].maxBitrate = VIDEO_BITRATE;
            p.degradationPreference = 'maintain-resolution';
            s.setParameters(p).catch(() => { /* the browser keeps its own choice */ });
        }
    }

    // ---- watching someone else ---------------------------------------------------

    _incoming(call) {
        const kind = call.metadata && call.metadata.kind;
        if (kind !== 'screen' || !this._member(call.peer)) {
            try { call.close(); } catch (e) { /* */ }
            return;
        }
        call.answer(undefined, { sdpTransform: musicSdp });
        call.on('stream', stream => this._showTile(call.peer, call, stream));
        const gone = () => { const t = this.tiles.get(call.peer); if (t && t.call === call) this._dropTile(call.peer); };
        call.on('close', gone);
        call.on('error', gone);
    }

    /** A side channel from someone in the room (screen control). */
    onCtl(conn) {
        if (!this._member(conn.peer)) { conn.on('open', () => conn.close()); return; }
        conn.on('open', () => conn.close());   // control arrives in a later step
    }

    /** A room message: someone started or stopped a share. */
    onMedia(from, data) {
        if (!data || typeof data !== 'object') return;
        if (data.screen === false) this._dropTile(from);
        if (data.screen === true && from !== this.app.myId()) this.app.toast(this._name(from) + ' is sharing a screen');
    }

    /** Someone left the room: their tile goes, and so does our call to them. */
    usersChanged() {
        const ids = new Set(this.app.users().map(u => u.id));
        for (const id of [...this.tiles.keys()]) if (id !== 'me' && !ids.has(id)) this._dropTile(id);
        this.reconcile();
        this.render();
    }

    /** We left the room (or it ended): every share and tile goes. */
    offline() {
        this.stopScreen();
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
        const tools = el('div', { class: 'tile-tools' }, [
            !mine && hasAudio ? vol : null,
            el('button', { class: 'small', text: 'Full screen', type: 'button', onclick: () => { (video.requestFullscreen || video.webkitEnterFullscreen || (() => {})).call(video); } }),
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
        const t = { call, stream, box, video, name, hidden: false, mine: !!mine, note: label.lastChild };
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
        for (const t of this.tiles.values()) t.box.hidden = t.hidden;
        if (stageBtn) {
            stageBtn.hidden = this.tiles.size === 0;
            stageBtn.textContent = 'Screens · ' + this.tiles.size;
        }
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
