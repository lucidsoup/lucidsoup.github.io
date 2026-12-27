/* SoupJam networking: a star of WebRTC data channels via PeerJS.

   One browser hosts. Its PeerJS id is PREFIX + room code, so anyone with the
   code can reach it, and nobody needs an account or a server of ours. The host
   is the authority: guests send it ops, it validates and applies them, then
   broadcasts them in order to everyone (the sender included — see state.js for
   why that makes the room converge).

   Time: the host's performance.now() is the room clock. Guests estimate their
   offset from it with ping/pong (keeping the lowest-latency samples), and the
   transport is described in host time, so every browser can place step N on
   its own audio clock.

   If the host leaves, the earliest-joined guest claims the room id and becomes
   the host with its copy of the song; everyone else reconnects to it. */

import { COLORS, cleanText } from './state.js';

const PREFIX = 'soupjam-';
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const MAX_SAMPLE_BYTES = 2 * 1024 * 1024;

// Same STUN/TURN list as DrumSeek, so both pages behave the same on awkward networks.
function iceConfig() {
    const stun = [
        'stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302', 'stun:stun2.l.google.com:19302',
        'stun:stun.cloudflare.com:3478', 'stun:global.stun.twilio.com:3478', 'stun:stun.nextcloud.com:443',
    ].map(urls => ({ urls }));
    let turn = [
        { urls: 'turn:freestun.net:3478', username: 'free', credential: 'free' },
        { urls: 'turn:freestun.net:5350', username: 'free', credential: 'free' },
        { urls: 'turn:stun.evan-brass.net:3478', username: 'guest', credential: 'password' },
        { urls: 'turn:stun.evan-brass.net:3478?transport=tcp', username: 'guest', credential: 'password' },
    ];
    try {
        const own = JSON.parse(localStorage.getItem('soupjam_turn_config') || localStorage.getItem('drumseek_turn_config') || 'null');
        const list = Array.isArray(own) ? own : own ? [own] : [];
        const ok = list.filter(t => t && t.urls && t.username && t.credential);
        if (ok.length) turn = ok;
    } catch (e) { /* ignore a malformed override */ }
    return { iceServers: [...stun, ...turn], iceCandidatePoolSize: 4 };
}

export function newCode() {
    const a = new Uint32Array(6);
    crypto.getRandomValues(a);
    return Array.from(a, x => CODE_CHARS[x % CODE_CHARS.length]).join('');
}

export function validCode(c) { return typeof c === 'string' && /^[A-HJ-NP-Z2-9]{6}$/.test(c); }

export class Net {
    /**
     * @param {object} app  callbacks: me(), project(), applyRemote(op), adoptProject(p),
     *   hostApply(op) -> sanitized op | null, transport() / setTransport(t), onUsers(list),
     *   onPresence(id, data), onChat(user, text), onSample(rec), sampleList() -> recs,
     *   onStatus(state, detail), hostRetime(op)
     */
    constructor(app) {
        this.app = app;
        this.peer = null;
        this.code = null;
        this.role = 'offline';      // offline | connecting | host | guest
        this.conns = new Map();     // host: peerId -> { conn, user }
        this.hostConn = null;       // guest
        this.users = [];            // [{ id, name, color }] in join order; [0] is the host
        this.myId = null;
        this.offset = 0;            // host clock - local clock (ms)
        this.samples = [];          // best ping samples [{ rtt, off }]
        this.pingTimer = null;
        this.migrating = false;
    }

    hostNow() { return performance.now() + (this.role === 'guest' ? this.offset : 0); }

    status(state, detail) { this.app.onStatus(state, detail || ''); }

    // ---- hosting ------------------------------------------------------------

    async host(code, isMigration) {
        const Peer = await loadPeer();
        this.close();
        this.code = code;
        this.role = 'connecting';
        this.status('connecting', isMigration ? 'Taking over as host…' : 'Opening room…');
        return new Promise(resolve => {
            const peer = new Peer(PREFIX + code, { debug: 1, config: iceConfig() });
            this.peer = peer;
            if (this.app.onPeer) this.app.onPeer(peer);
            const timer = setTimeout(() => { if (this.role === 'connecting') { this.status('error', 'Could not reach the PeerJS broker.'); resolve(false); } }, 15000);
            peer.on('open', () => {
                clearTimeout(timer);
                this.role = 'host';
                this.myId = peer.id;
                const me = this.app.me();
                this.users = [{ id: peer.id, name: me.name, color: me.color }];
                this.app.onUsers(this.users);
                this.status('host', code);
                resolve(true);
            });
            peer.on('connection', conn => this._hostAccept(conn));
            peer.on('disconnected', () => { if (this.role === 'host') { try { peer.reconnect(); } catch (e) { /* will retry */ } } });
            peer.on('error', err => {
                clearTimeout(timer);
                if (err.type === 'unavailable-id') { this.status('taken', code); resolve(false); return; }
                if (this.role === 'connecting') { this.status('error', err.message || String(err.type)); resolve(false); }
            });
        });
    }

    _hostAccept(conn) {
        if (this.conns.size >= 15) { conn.on('open', () => conn.close()); return; }
        const entry = { conn, user: null };
        this.conns.set(conn.peer, entry);
        conn.on('data', msg => this._hostMessage(entry, msg));
        conn.on('close', () => this._hostDrop(conn.peer));
        conn.on('error', () => this._hostDrop(conn.peer));
    }

    _hostDrop(peerId) {
        if (!this.conns.delete(peerId)) return;
        this.users = this.users.filter(u => u.id !== peerId);
        this._broadcast({ type: 'users', users: this.users });
        this.app.onUsers(this.users);
        this.app.onPresence(peerId, null);
    }

    _hostMessage(entry, msg) {
        if (!msg || typeof msg !== 'object') return;
        const from = entry.conn.peer;
        if (msg.type !== 'hello' && !entry.user) return;
        switch (msg.type) {
            case 'hello': {
                if (entry.user) return;
                const used = new Set(this.users.map(u => u.color));
                const color = COLORS.find(c => !used.has(c)) || COLORS[this.users.length % COLORS.length];
                entry.user = { id: from, name: cleanText(msg.name, 20) || 'Guest', color };
                this.users.push(entry.user);
                entry.conn.send({
                    type: 'welcome', you: entry.user, users: this.users, project: this.app.project,
                    transport: this.app.transport(), hostNow: performance.now(),
                });
                for (const rec of this.app.sampleList()) entry.conn.send({ type: 'sample', rec });
                this._broadcast({ type: 'users', users: this.users });
                this.app.onUsers(this.users);
                break;
            }
            case 'ping':
                entry.conn.send({ type: 'pong', t0: msg.t0, th: performance.now() });
                break;
            case 'op': {
                const clean = this.app.hostApply(msg.op, from);
                if (clean) this._broadcast({ type: 'op', op: clean, from });
                break;
            }
            case 'transport': {
                this.app.hostTransport(msg.playing === true);
                break;
            }
            case 'presence':
                this.app.onPresence(from, msg.data);
                this._broadcast({ type: 'presence', from, data: msg.data }, from);
                break;
            case 'media': {
                const data = cleanMedia(msg.data);
                if (!data) return;
                this.app.onMedia(from, data);
                this._broadcast({ type: 'media', from, data }, from);
                break;
            }
            case 'chat': {
                const text = cleanText(msg.text, 300);
                if (!text) return;
                this.app.onChat(entry.user, text);
                this._broadcast({ type: 'chat', from, text }, from);
                break;
            }
            case 'sample': {
                const rec = checkSample(msg.rec);
                if (!rec) return;
                this.app.onSample(rec);
                this._broadcast({ type: 'sample', rec }, from);
                break;
            }
            default: break;
        }
    }

    _broadcast(msg, except) {
        for (const [id, e] of this.conns) {
            if (id === except || !e.user || !e.conn.open) continue;
            try { e.conn.send(msg); } catch (err) { /* dropped peer; close handler cleans up */ }
        }
    }

    // ---- joining -------------------------------------------------------------

    async join(code, attempt = 0) {
        const Peer = await loadPeer();
        if (attempt === 0) this.close();
        this.code = code;
        this.role = 'connecting';
        this.status('connecting', attempt ? 'Reconnecting…' : 'Joining ' + code + '…');
        return new Promise(resolve => {
            const peer = this.peer && !this.peer.destroyed ? this.peer : new Peer({ debug: 1, config: iceConfig() });
            this.peer = peer;
            if (this.app.onPeer) this.app.onPeer(peer);
            const go = () => {
                this.myId = peer.id;
                const conn = peer.connect(PREFIX + code, { reliable: true });
                const timer = setTimeout(() => {
                    if (this.role !== 'guest') { try { conn.close(); } catch (e) { /* */ } resolve(false); this.status('error', 'No jam with code ' + code + ' answered.'); }
                }, 12000);
                conn.on('open', () => {
                    this.hostConn = conn;
                    conn.send({ type: 'hello', name: this.app.me().name });
                });
                conn.on('data', msg => {
                    if (msg && msg.type === 'welcome') { clearTimeout(timer); resolve(true); }
                    this._guestMessage(msg);
                });
                conn.on('close', () => { if (this.hostConn === conn) this._hostLost(); });
                conn.on('error', () => { if (this.hostConn === conn) this._hostLost(); });
            };
            if (peer.open) go();
            else peer.on('open', go);
            peer.on('error', err => {
                if (err.type === 'peer-unavailable' && this.role !== 'guest') { resolve(false); this.status('error', 'No jam with code ' + code + '.'); }
            });
        });
    }

    _guestMessage(msg) {
        if (!msg || typeof msg !== 'object') return;
        switch (msg.type) {
            case 'welcome': {
                this.role = 'guest';
                this.migrating = false;
                this.users = Array.isArray(msg.users) ? msg.users.slice(0, 16) : [];
                // Rough offset until the first pong arrives.
                this.offset = (Number(msg.hostNow) || 0) - performance.now();
                this.samples = [];
                this.app.adoptProject(msg.project);
                if (msg.transport) this.app.setTransport(msg.transport);
                this.app.onUsers(this.users);
                this.status('guest', this.code);
                this._startPings();
                break;
            }
            case 'pong': {
                const t1 = performance.now(), rtt = t1 - msg.t0;
                if (!(rtt >= 0 && rtt < 5000)) return;
                this.samples.push({ rtt, off: msg.th - (msg.t0 + t1) / 2 });
                this.samples.sort((a, b) => a.rtt - b.rtt);
                this.samples.length = Math.min(this.samples.length, 8);
                // Lowest-latency samples have the least queueing error.
                const best = this.samples.slice(0, 3);
                this.offset = best.reduce((s, x) => s + x.off, 0) / best.length;
                this.rtt = this.samples[0].rtt;
                break;
            }
            case 'op': this.app.applyRemote(msg.op, msg.from); break;
            case 'transport': this.app.setTransport(msg.t); break;
            case 'users': this.users = Array.isArray(msg.users) ? msg.users.slice(0, 16) : this.users; this.app.onUsers(this.users); break;
            case 'presence': this.app.onPresence(msg.from, msg.data); break;
            case 'media': { const data = cleanMedia(msg.data); if (data && typeof msg.from === 'string') this.app.onMedia(msg.from, data); break; }
            case 'chat': {
                const u = this.users.find(x => x.id === msg.from) || { name: '?', color: '#888' };
                const text = cleanText(msg.text, 300);
                if (text) this.app.onChat(u, text);
                break;
            }
            case 'sample': { const rec = checkSample(msg.rec); if (rec) this.app.onSample(rec); break; }
            default: break;
        }
    }

    _startPings() {
        clearInterval(this.pingTimer);
        let n = 0;
        const ping = () => {
            if (!this.hostConn || !this.hostConn.open) return;
            this.hostConn.send({ type: 'ping', t0: performance.now() });
            if (++n === 6) { clearInterval(this.pingTimer); this.pingTimer = setInterval(ping, 3000); }
        };
        this.pingTimer = setInterval(ping, 250);
        ping();
    }

    /** The host vanished: the earliest-joined remaining guest takes over, the rest reconnect. */
    async _hostLost() {
        if (this.migrating || this.role !== 'guest') return;
        this.migrating = true;
        clearInterval(this.pingTimer);
        this.hostConn = null;
        const remaining = this.users.slice(1);
        const heir = remaining[0];
        this.status('connecting', 'Host left — reconnecting…');
        if (heir && heir.id === this.myId) {
            for (let i = 0; i < 8; i++) {
                await sleep(1500);
                if (await this.host(this.code, true)) {
                    this.migrating = false;
                    this.app.hostRetime();
                    return;
                }
            }
        } else {
            for (let i = 0; i < 12; i++) {
                await sleep(2000 + i * 300);
                if (await this.join(this.code, i + 1)) return;
            }
        }
        this.migrating = false;
        this.role = 'offline';
        this.status('offline', 'The jam ended. Your copy of the song is still here.');
    }

    // ---- sending --------------------------------------------------------------

    sendOp(op) {
        if (this.role === 'guest' && this.hostConn && this.hostConn.open) this.hostConn.send({ type: 'op', op });
        else if (this.role === 'host') this._broadcast({ type: 'op', op, from: this.myId });
    }

    sendTransport(t) { if (this.role === 'host') this._broadcast({ type: 'transport', t }); }

    requestTransport(playing) {
        if (this.role === 'guest' && this.hostConn && this.hostConn.open) this.hostConn.send({ type: 'transport', playing });
    }

    sendPresence(data) {
        if (this.role === 'guest' && this.hostConn && this.hostConn.open) this.hostConn.send({ type: 'presence', data });
        else if (this.role === 'host') this._broadcast({ type: 'presence', from: this.myId, data });
    }

    /** Tells the room that this browser started or stopped a share. */
    sendMedia(data) {
        const clean = cleanMedia(data);
        if (!clean) return;
        if (this.role === 'guest' && this.hostConn && this.hostConn.open) this.hostConn.send({ type: 'media', data: clean });
        else if (this.role === 'host') this._broadcast({ type: 'media', from: this.myId, data: clean });
    }

    sendChat(text) {
        if (this.role === 'guest' && this.hostConn && this.hostConn.open) this.hostConn.send({ type: 'chat', text });
        else if (this.role === 'host') this._broadcast({ type: 'chat', from: this.myId, text });
    }

    sendSample(rec) {
        if (this.role === 'guest' && this.hostConn && this.hostConn.open) this.hostConn.send({ type: 'sample', rec });
        else if (this.role === 'host') this._broadcast({ type: 'sample', rec });
    }

    close() {
        clearInterval(this.pingTimer);
        for (const e of this.conns.values()) { try { e.conn.close(); } catch (err) { /* */ } }
        this.conns.clear();
        if (this.hostConn) { const c = this.hostConn; this.hostConn = null; try { c.close(); } catch (err) { /* */ } }
        if (this.peer) { try { this.peer.destroy(); } catch (err) { /* */ } }
        this.peer = null;
        this.role = 'offline';
    }
}

/** A share announcement carries on/off flags and nothing else. */
export function cleanMedia(d) {
    if (!d || typeof d !== 'object') return null;
    const out = {};
    for (const k of ['screen', 'live']) if (typeof d[k] === 'boolean') out[k] = d[k];
    return Object.keys(out).length ? out : null;
}

/** Validates a shared sample record: { sid, name, sr, pcm: ArrayBuffer of Int16 mono }. */
export function checkSample(rec) {
    if (!rec || typeof rec !== 'object') return null;
    if (typeof rec.sid !== 'string' || !/^s[a-z0-9]{1,20}$/.test(rec.sid)) return null;
    const pcm = rec.pcm instanceof ArrayBuffer ? rec.pcm : (ArrayBuffer.isView(rec.pcm) ? rec.pcm.buffer.slice(rec.pcm.byteOffset, rec.pcm.byteOffset + rec.pcm.byteLength) : null);
    if (!pcm || pcm.byteLength < 64 || pcm.byteLength > MAX_SAMPLE_BYTES || pcm.byteLength % 2) return null;
    const sr = Number(rec.sr);
    if (!(sr >= 8000 && sr <= 48000)) return null;
    return { sid: rec.sid, name: cleanText(rec.name, 24) || 'SAMPLE', sr, pcm };
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

function loadPeer() {
    return new Promise((resolve, reject) => {
        if (window.Peer) return resolve(window.Peer);
        let n = 0;
        const t = setInterval(() => {
            if (window.Peer) { clearInterval(t); resolve(window.Peer); } else if (++n > 50) { clearInterval(t); reject(new Error('PeerJS failed to load')); }
        }, 100);
    });
}
