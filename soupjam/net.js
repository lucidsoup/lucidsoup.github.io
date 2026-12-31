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
   the host with its copy of the song; everyone else reconnects to it.

   Who gets in: a room code alone is not enough. An invite link carries a secret
   key after the # (the part of a link a browser never sends to any server), and
   the key stops working when it expires or when the host makes a new link. Even
   with a good key, the host sees each person's name and lets them in or not.
   People who were already in the room are let back in by themselves when they
   reconnect, so a dropped connection does not mean asking again.

   The host can open the door wider or make it tighter. A listed room (rooms.js)
   can be knocked on without a key. With a password set, everyone needs it, invite
   link or not. The password itself is never sent: the host sends a random number,
   the visitor answers with an HMAC of it, and that only works for this room and
   this visitor's connection.

   Who is the host: the room code is no secret, so having the room's id on the broker
   proves nothing. Before a guest says anything else, both sides show that they hold
   the invite key, without sending it: an HMAC over two fresh numbers and over the
   fingerprints of this very WebRTC connection, so an answer cannot be passed on by
   somebody in the middle. When the host leaves, the others only follow a next host
   that can do this. (A SoupJam from before this has no answer: the first time, that
   is said in the chat; see _greet.)

   Somebody the host chose to "always let in" has a pass (passes.js). It replaces the link,
   the password and the question, in that host's rooms only, and is proven like the key is.

   Being let back in takes a ticket that only that person got. Everything a member can
   send has a rate; what is over it is dropped. */

import { COLORS, cleanText } from './state.js?v=7';

const PREFIX = 'soupjam-';
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const MAX_SAMPLE_BYTES = 2 * 1024 * 1024;
const MAX_LOOP_BYTES = 7 * 1024 * 1024;   // a rendered plug-in loop: stereo, up to about 40 s
const KEY_RE = /^[a-f0-9]{32}$/;
export const INVITE_TTLS = { '30m': 30 * 60e3, '2h': 2 * 3600e3, '12h': 12 * 3600e3, '1d': 24 * 3600e3 };
const MAX_KNOCKS = 5;
const KNOCK_WAIT_MS = 3 * 60e3;
const MAX_PEOPLE = 16;
const MAX_AT_DOOR = 10;            // connections that are not in yet
const HELLO_WAIT_MS = 20e3;
const PASS_TRIES = 5;              // per connection
const MAX_WRONG = 20;              // in WRONG_MS, from everybody together
const WRONG_MS = 5 * 60e3;
const PROOF_WAIT_MS = 2500;        // an older host does not answer the greeting at all
/** What one member may send: [each second, at once]. Far above what playing takes. */
const RATES = { op: [400, 1500], midi: [1500, 3000], presence: [80, 200], ping: [20, 60], chat: [3, 15], media: [8, 40], transport: [8, 30], sample: [8, 80], other: [20, 60] };

/** → may(type): is this message within the rate? */
export function allowance(rates = RATES, clock = () => performance.now()) {
    const left = new Map();
    return type => {
        const k = Object.hasOwn(rates, type) ? type : 'other', [rate, most] = rates[k], t = clock(), s = left.get(k) || { n: most, t };
        s.n = Math.min(most, s.n + (t - s.t) * rate / 1000);
        s.t = t;
        left.set(k, s);
        if (s.n < 1) return false;
        s.n--;
        return true;
    };
}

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

/** Looking through the room list opens many short connections: fewer servers each. */
export function listIce() {
    const all = iceConfig().iceServers;
    return { iceServers: [...all.slice(0, 1), ...all.slice(3, 4), ...all.slice(6, 8)] };
}

export function newCode() {
    const a = new Uint32Array(6);
    crypto.getRandomValues(a);
    return Array.from(a, x => CODE_CHARS[x % CODE_CHARS.length]).join('');
}

export function newKey() {
    const a = new Uint8Array(16);
    crypto.getRandomValues(a);
    return Array.from(a, x => x.toString(16).padStart(2, '0')).join('');
}

export function validKey(k) { return typeof k === 'string' && KEY_RE.test(k); }

/** Compares two keys without stopping at the first differing character. */
function sameKey(a, b) {
    if (!validKey(a) || !validKey(b)) return false;
    let d = 0;
    for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return d === 0;
}

/** An invite as the host keeps it: { key, expires (wall-clock ms), ttl }. */
export function cleanInvite(v) {
    if (!v || typeof v !== 'object' || !validKey(v.key)) return null;
    const expires = Number(v.expires);
    if (!Number.isFinite(expires)) return null;
    const ttl = Object.keys(INVITE_TTLS).includes(v.ttl) ? v.ttl : '2h';
    return { key: v.key, expires, ttl };
}

const hex = buf => Array.from(new Uint8Array(buf), x => x.toString(16).padStart(2, '0')).join('');
const bytes = h => Uint8Array.from(h.match(/../g), x => parseInt(x, 16));

/** What the room keeps in place of the password. Slow on purpose, and different per room. */
export async function lockFor(password, code) {
    const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(String(password).normalize('NFKC')), 'PBKDF2', false, ['deriveBits']);
    return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: new TextEncoder().encode('soupjam:' + code), iterations: 300000 }, k, 128));
}

async function mac(key, text) {
    const k = await crypto.subtle.importKey('raw', bytes(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    return hex(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(text))).slice(0, 32);
}
const prove = (lock, nonce, visitor) => mac(lock, nonce + ':' + visitor);
const digest = async text => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))).slice(0, 32);

/** The fingerprints of the two ends of a connection, ours first. DTLS makes sure they are real. */
function prints(conn) {
    const pc = conn.peerConnection, of = d => { const m = /a=fingerprint:\S+ (\S+)/i.exec((d && d.sdp) || ''); return m ? m[1].toUpperCase() : ''; };
    return pc ? [of(pc.localDescription), of(pc.remoteDescription)] : ['', ''];
}

/** Proof of holding the invite key. role: whose proof; a and b: the host's and the guest's number and print. */
const vouch = (key, role, hostNo, guestNo, hostPrint, guestPrint) => mac(key, ['soupjam', role, hostNo, guestNo, hostPrint, guestPrint].join('|'));

/** Two people never carry the same name: "Theo asks to control your screen" has to mean one Theo. */
export function ownName(name, users) {
    const plain = s => s.normalize('NFKC').replace(/[\u200c\u200d\s]/g, '').toLowerCase(), taken = new Set(users.map(u => plain(u.name)));
    let out = name;
    for (let i = 2; taken.has(plain(out)); i++) out = name.slice(0, 17).trimEnd() + ' ' + i;
    return out;
}

/** Where someone's pointer is, and nothing else. */
export function cleanPresence(d) {
    if (!d || typeof d !== 'object') return null;
    return { track: typeof d.track === 'string' ? d.track.slice(0, 20) : null, r: d.r | 0, s: d.s | 0, on: d.on === true };
}

/** Who can find the room and what they need: { listed, title, lock }. */
export function cleanDoor(d) {
    if (!d || typeof d !== 'object') return null;
    return { listed: d.listed === true, title: cleanText(d.title, 40), lock: validKey(d.lock) ? d.lock : null };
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
        this.invite = null;         // { key, expires, ttl } — the host's, and a copy on each guest
        this.joinKey = null;        // the key from the link this browser was invited with
        this.door = { listed: false, title: '', lock: null };   // the host's, and a copy on each guest
        this.wrong = [];            // host: when wrong passwords came in
        this.known = new Set();     // peer ids already let in: they get back in by themselves
        this.knocks = new Map();    // host: peerId -> { entry, name, timer }
        this.tickets = new Map();   // host: peerId -> digest of the ticket that lets them back in
        this.ticket = null;         // guest: ours
        this.mustProve = false;     // guest: the next host is new enough to show it holds the key
    }

    /** Host: a fresh invite key. The old link stops working at once. */
    newInvite(ttl = '2h') {
        const t = Object.keys(INVITE_TTLS).includes(ttl) ? ttl : '2h';
        this.invite = { key: newKey(), expires: Date.now() + INVITE_TTLS[t], ttl: t };
        if (this.role === 'host') this._broadcast({ type: 'invite', invite: this.invite });
        return this.invite;
    }

    /** Host: change any of { listed, title, password }. An empty password takes it off. */
    async setDoor(v) {
        const next = { ...this.door }, code = this.code;
        if (v.listed !== undefined) next.listed = v.listed === true;
        if (v.title !== undefined) next.title = cleanText(v.title, 40);
        if (v.password !== undefined) next.lock = v.password ? await lockFor(v.password, code) : null;
        if (this.role !== 'host' || this.code !== code) return;
        // Only what was asked for: another change may have come in meanwhile.
        for (const [k, from] of [['listed', 'listed'], ['title', 'title'], ['lock', 'password']]) if (v[from] !== undefined) this.door = { ...this.door, [k]: next[k] };
        this._broadcast({ type: 'door', door: this.door });
    }

    inviteValid() { return !!(this.invite && this.invite.expires > Date.now()); }

    hostNow() { return performance.now() + (this.role === 'guest' ? this.offset : 0); }

    status(state, detail) { this.app.onStatus(state, detail || ''); }

    // ---- hosting ------------------------------------------------------------

    async host(code, isMigration, door = {}) {
        if (!isMigration) this._stopLooking();
        const Peer = await loadPeer();
        const fresh = isMigration ? null : { listed: door.listed === true, title: cleanText(door.title, 40), lock: door.password ? await lockFor(door.password, code) : null };
        const keep = { invite: this.invite, known: new Set([...this.known, ...this.users.map(u => u.id)]), tickets: new Map(this.users.filter(u => u.th).map(u => [u.id, u.th])) };
        // Taking over as host changes this browser's room id; main.js moves its renders across.
        this.prevId = isMigration ? this.myId : null;
        this._close();
        if (isMigration) {
            // The new host carries on with the old host's invite and lets back in
            // everyone who was already here.
            this.invite = keep.invite;
            this.known = keep.known;
            this.tickets = keep.tickets;
        } else {
            this.known = new Set();
            this.tickets = new Map();
            this.door = fresh;
            this.newInvite('2h');
        }
        this.code = code;
        this.role = 'connecting';
        this.status('connecting', isMigration ? 'Taking over as host…' : 'Opening room…');
        return new Promise(resolve => {
            const peer = new Peer(PREFIX + code, { debug: 1, config: iceConfig() });
            this.peer = peer;
            if (this.app.onPeer) this.app.onPeer(peer);
            const timer = setTimeout(() => { if (this.role === 'connecting') { this.status('error', brokerTrouble('timeout')); resolve(false); } }, 15000);
            peer.on('open', () => {
                clearTimeout(timer);
                if (this.role === 'host') return;   // back after a drop: the room goes on as it was
                this.role = 'host';
                this.myId = peer.id;
                const me = this.app.me();
                this.users = [{ id: peer.id, name: me.name, color: me.color }];
                this.app.onUsers(this.users);
                this.status('host', code);
                resolve(true);
            });
            peer.on('connection', conn => this._hostAccept(conn));
            this._keepBroker(peer);
            peer.on('error', err => {
                clearTimeout(timer);
                if (err.type === 'unavailable-id') { this.status('taken', code); resolve(false); return; }
                if (this.role === 'connecting') { this.status('error', brokerTrouble(err.type)); resolve(false); }
            });
        });
    }

    _hostAccept(conn) {
        // Side channels (screen control) are opened by media.js, not by people joining.
        if (conn.metadata && conn.metadata.kind === 'ctl') { if (this.app.onCtl) this.app.onCtl(conn); else conn.close(); return; }
        const inside = Math.max(0, this.users.length - 1);
        if (inside >= MAX_PEOPLE - 1 || this.conns.size - inside >= MAX_AT_DOOR) {
            const why = inside >= MAX_PEOPLE - 1 ? 'full' : 'busy';
            conn.on('open', () => { try { conn.send({ type: 'denied', why }); } catch (e) { /* */ } setTimeout(() => conn.close(), 400); });
            return;
        }
        const entry = { conn, user: null, may: allowance() };
        this.conns.set(conn.peer, entry);
        this._doorTimer(entry, HELLO_WAIT_MS);
        conn.on('data', msg => this._hostMessage(entry, msg));
        // Only this connection's own end counts: the same person may be back on a new one.
        const gone = () => { if (this.conns.get(conn.peer) === entry) this._hostDrop(conn.peer); };
        conn.on('close', gone);
        conn.on('error', gone);
        watchLink(conn, () => { gone(); try { conn.close(); } catch (e) { /* */ } });
    }

    /** Nobody stands at the door for ever without saying what they want. */
    _doorTimer(entry, ms) {
        clearTimeout(entry.timer);
        entry.timer = setTimeout(() => this._deny(entry, 'timeout'), ms);
    }

    _hostDrop(peerId) {
        const e = this.conns.get(peerId);
        if (e) clearTimeout(e.timer);
        const k = this.knocks.get(peerId);
        if (k) { clearTimeout(k.timer); this.knocks.delete(peerId); this.app.onKnocks(this.knockList()); }
        if (!this.conns.delete(peerId)) return;
        this.users = this.users.filter(u => u.id !== peerId);
        this._broadcast({ type: 'users', users: this.users });
        this.app.onUsers(this.users);
        this.app.onPresence(peerId, null);
    }

    _hostMessage(entry, msg) {
        if (!msg || typeof msg !== 'object') return;
        const from = entry.conn.peer;
        if (msg.type === 'bye') { this._hostDrop(from); setTimeout(() => { try { entry.conn.close(); } catch (e) { /* */ } }, 100); return; }
        if (!['hi', 'hello', 'password'].includes(msg.type) && !entry.user) return;
        if (!entry.may(msg.type)) { if (msg.type === 'op') this._setRight(entry); return; }
        switch (msg.type) {
            case 'hi': if (!entry.greeted && validKey(msg.n)) { entry.greeted = msg.n; this._hostGreet(entry); } break;
            case 'hello': if (!entry.user && !entry.asking && !this.knocks.has(from)) { entry.asking = true; this._hostHello(entry, msg, from).finally(() => { entry.asking = false; }); } break;
            case 'password': this._checkPassword(entry, msg.proof); break;
            default: this._hostRoom(entry, msg, from); break;
        }
    }

    /** The host's half of the greeting: a number of our own, and proof that we hold the invite key. */
    async _hostGreet(entry) {
        const [me, them] = prints(entry.conn), key = this.invite && this.invite.key;
        entry.no = newKey();
        entry.expect = key ? await vouch(key, 'guest', entry.no, entry.greeted, me, them) : null;
        const p = key ? await vouch(key, 'host', entry.no, entry.greeted, me, them) : '';
        // Known only to those who have a pass from us: to anybody else it is a different number each time.
        const home = this.app.passes && this.app.passes.given.length ? await digest(this.app.passes.home + ':' + entry.greeted) : '';
        try { entry.conn.send({ type: 'hi', n: entry.no, p, home }); } catch (e) { /* gone */ }
    }

    async _hostHello(entry, msg, from) {
        const name = cleanText(msg.name, 20) || 'Guest';
        entry.v = msg.v === 2 ? 2 : 1;
        entry.keeps = msg.keeps === true;       // new enough to keep a pass
        const p = validKey(msg.pass) ? await this._passOf(entry, msg.pass) : null;
        if (this.role !== 'host' || this.conns.get(from) !== entry || entry.user) return;
        if (p) entry.pass = p.pass;
        if (this.known.has(from)) {
            // Everyone in the room can see who was here. Only they themselves have the ticket.
            const th = this.tickets.get(from), good = !th || (validKey(msg.ticket) && sameKey(await digest(msg.ticket), th));
            if (this.role !== 'host' || this.conns.get(from) !== entry || entry.user) return;
            if (good) { await this._admit(entry, name); return; }
        }
        if (p) {
            await this._admit(entry, name);
            if (entry.user && this.app.onPass) this.app.onPass(entry.user.name, p.name);
            return;
        }
        if (entry.nonce) return;                // already asked for the password
        // An invite made while they stood there counts from the next try.
        const good = this.invite && (sameKey(msg.key, this.invite.key) || (entry.expect && sameKey(msg.proof, entry.expect)));
        if (!this.door.listed) {
            if (!good) { this._deny(entry, msg.key || msg.proof ? 'old' : 'nokey'); return; }
            if (!this.inviteValid()) { this._deny(entry, 'expired'); return; }
        }
        entry.name = name;
        entry.via = good && this.inviteValid() ? 'link' : 'list';
        if (this.door.lock) this._askPassword(entry, false); else this._knock(entry);
    }

    /** Host: the pass that this proof was made with, or null. */
    async _passOf(entry, proof) {
        const [me, them] = prints(entry.conn);
        if (!this.app.passes || !entry.greeted || !entry.no || (entry.conn.peerConnection && !(me && them))) return null;
        let found = null;
        for (const p of this.app.passes.given) if (sameKey(proof, await vouch(p.pass, 'pass', entry.no, entry.greeted, me, them))) found = p;
        return found;
    }

    /** Host: does this person always come in? */
    isAlways(id) { const e = this.conns.get(id); return !!(e && e.pass && this.app.passes.given.some(p => p.pass === e.pass)); }
    passInUse(pass) { return [...this.conns.values()].some(e => e.user && e.pass === pass); }
    canAlways(id) { const e = this.conns.get(id); return !!(e && e.user && e.keeps && this.app.passes); }

    /** Host: from now on this person comes in without asking, or no longer does. → did it work? */
    always(id, on) {
        const e = this.conns.get(id);
        if (this.role !== 'host' || !this.canAlways(id)) return false;
        if (e.pass) { this.app.passes.end(e.pass); e.pass = ''; }
        if (!on) return true;
        e.pass = this.app.passes.give(e.user.name);
        if (e.pass) e.conn.send({ type: 'pass', home: this.app.passes.home, pass: e.pass });
        return !!e.pass;
    }

    /** Someone sent more than we take in. Part of it was dropped, so they get the song as it is. */
    _setRight(entry) {
        if (entry.fixing) return;
        entry.fixing = setTimeout(() => {
            entry.fixing = null;
            if (this.role !== 'host' || !entry.user) return;
            const p = this.app.project;
            p.order.forEach((id, at) => this.correct(entry.user.id, { t: 'track', track: p.tracks[id], at }));
        }, 2000);
    }

    /** Host: out, now. The invite link they have stops working too. */
    remove(id) {
        const e = this.conns.get(id);
        if (this.role !== 'host' || !e || !e.user) return false;
        this.known.delete(id);
        this.tickets.delete(id);
        if (e.pass) this.app.passes.end(e.pass);
        this._deny(e, 'removed');
        e.user = null;                          // from here on nothing they send counts
        this._hostDrop(id);
        this.newInvite(this.invite ? this.invite.ttl : '2h');
        return true;
    }

    /** A good key, a listed room or the right password gets you to the door, not in: the host decides. */
    _knock(entry) {
        const from = entry.conn.peer, name = entry.name;
        if (this.knocks.size >= MAX_KNOCKS) { this._deny(entry, 'busy'); return; }
        clearTimeout(entry.timer);
        const timer = setTimeout(() => this.decide(from, false, 'timeout'), KNOCK_WAIT_MS);
        this.knocks.set(from, { entry, name, timer });
        entry.conn.send({ type: 'waiting' });
        this.app.onKnocks(this.knockList());
    }

    _tooManyWrong() {
        const now = Date.now();
        this.wrong = this.wrong.filter(t => now - t < WRONG_MS);
        return this.wrong.length >= MAX_WRONG;
    }

    _askPassword(entry, again) {
        if (this._tooManyWrong()) { this._deny(entry, 'locked'); return; }
        entry.nonce = newKey();
        this._doorTimer(entry, KNOCK_WAIT_MS);
        try { entry.conn.send({ type: 'password', nonce: entry.nonce, again }); } catch (e) { /* gone */ }
    }

    async _checkPassword(entry, proof) {
        const from = entry.conn.peer, nonce = entry.nonce, lock = this.door.lock;
        if (!nonce || entry.checking || this.knocks.has(from)) return;
        if (this._tooManyWrong()) { this._deny(entry, 'locked'); return; }
        entry.checking = true;
        const right = !lock || sameKey(proof, await prove(lock, nonce, from));
        entry.checking = false;
        if (this.role !== 'host' || this.conns.get(from) !== entry || entry.user) return;
        if (this.door.lock && this.door.lock !== lock) { this._askPassword(entry, true); return; }   // changed meanwhile
        if (right) { this._knock(entry); return; }
        this.wrong.push(Date.now());
        entry.tries = (entry.tries || 0) + 1;
        if (entry.tries >= PASS_TRIES) this._deny(entry, 'badpass'); else this._askPassword(entry, true);
    }

    knockList() { return [...this.knocks.entries()].map(([id, k]) => ({ id, name: k.name, via: k.entry.via, keeps: !!(k.entry.keeps && this.app.passes) })); }

    /** Host: let a waiting person in, or turn them away. */
    async decide(peerId, yes, why, always) {
        const k = this.knocks.get(peerId);
        if (!k) return;
        clearTimeout(k.timer);
        this.knocks.delete(peerId);
        const going = yes && k.entry.conn.open ? this._admit(k.entry, k.name) : this._deny(k.entry, why || 'declined');
        this.app.onKnocks(this.knockList());
        await going;
        return !!(yes && always && this.always(peerId, true));
    }

    _deny(entry, why) {
        clearTimeout(entry.timer);
        entry.nonce = null;
        try { entry.conn.send({ type: 'denied', why }); } catch (e) { /* gone already */ }
        setTimeout(() => { try { entry.conn.close(); } catch (e) { /* */ } }, 400);
    }

    async _admit(entry, name) {
        const from = entry.conn.peer, ticket = entry.v === 2 ? newKey() : null, th = ticket && await digest(ticket);
        if (this.role !== 'host' || this.conns.get(from) !== entry || entry.user) return;
        name = ownName(name, this.users);
        const used = new Set(this.users.map(u => u.color));
        const color = COLORS.find(c => !used.has(c)) || COLORS[this.users.length % COLORS.length];
        clearTimeout(entry.timer);
        entry.user = { id: from, name, color, ...(th ? { th } : {}) };
        if (th) this.tickets.set(from, th); else this.tickets.delete(from);
        this.known.add(from);
        this.users.push(entry.user);
        entry.conn.send({
            type: 'welcome', ticket, you: entry.user, users: this.users, project: this.app.project,
            transport: this.app.transport(), hostNow: performance.now(), invite: this.invite, door: this.door,
        });
        for (const rec of this.app.sampleList()) entry.conn.send({ type: 'sample', rec });
        this._broadcast({ type: 'users', users: this.users });
        this.app.onUsers(this.users);
    }

    _hostRoom(entry, msg, from) {
        switch (msg.type) {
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
            case 'presence': {
                const data = cleanPresence(msg.data);
                this.app.onPresence(from, data);
                this._broadcast({ type: 'presence', from, data }, from);
                break;
            }
            case 'media': {
                const data = cleanMedia(msg.data);
                if (!data) return;
                this.app.onMedia(from, data);
                this._broadcast({ type: 'media', from, data }, from);
                break;
            }
            case 'midi': this._passMidi(from, msg.to, msg.data); break;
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

    /** The broker only introduces browsers; a jam goes on without it. But new people and
     *  new shares need it, so when it drops us we go back to it, under the same id. */
    _keepBroker(peer) {
        peer.on('disconnected', () => setTimeout(() => {
            if (this.peer !== peer || peer.destroyed || !peer.disconnected) return;
            try { peer.reconnect(); } catch (e) { /* the next 'disconnected' tries again */ }
        }, 1500));
    }

    /** A guest's own line to the broker, with a few tries: one hiccup should not end a join.
     *  Resolves to the open peer, or null when another join or host() took over. */
    async _guestPeer(Peer, run, quiet) {
        for (let i = 0; ; i++) {
            const old = this.peer && !this.peer.destroyed ? this.peer : null;
            const peer = old || new Peer({ debug: 1, config: iceConfig() });
            if (!old) {
                this.peer = peer;
                this._keepBroker(peer);
                if (this.app.onPeer) this.app.onPeer(peer);
                this._guestSide(peer);
            }
            const why = peer.open ? null : await new Promise(done => {
                const timer = setTimeout(() => done('timeout'), BROKER_WAIT_MS);
                peer.on('open', () => { clearTimeout(timer); done(null); });
                peer.on('error', e => { clearTimeout(timer); done((e && e.type) || 'unknown'); });
            });
            if (this.run !== run) return null;
            if (!why) return peer;
            // Reconnecting after a lost host: keep this peer, the new host knows us by its id.
            if (old && quiet) throw new Error(brokerTrouble(why));
            try { peer.destroy(); } catch (e) { /* */ }
            if (this.peer === peer) this.peer = null;
            if (i + 1 >= BROKER_TRIES || why === 'browser-incompatible') throw new Error(brokerTrouble(why));
            if (!quiet) this.status('connecting', 'No answer yet, trying again…');
            await sleep(700 * (i + 1));
            if (this.run !== run) return null;
        }
    }

    async join(code, attempt = 0, key, own = false) {
        if (!attempt && !own) this._stopLooking();
        const Peer = await loadPeer();
        if (attempt === 0) { this._close(); this.ticket = null; this.mustProve = false; this.joinKey = validKey(key) ? key : null; this.invite = null; }
        const run = this.run;
        if (this.code !== code) this.door = { listed: false, title: '', lock: null };
        this.code = code;
        this.role = 'connecting';
        this.status('connecting', attempt ? 'Reconnecting…' : 'Joining ' + code + '…');
        let peer;
        try { peer = await this._guestPeer(Peer, run, attempt > 0); } catch (e) {
            if (!attempt) { this.role = 'offline'; this.status('error', e.message); }
            return false;
        }
        if (!peer) return false;
        return new Promise(resolve => {
            // A retry after the host left stays quiet: _hostLost says how it ends.
            // Once this attempt has ended, its listeners stay quiet: a later attempt on the
            // same peer must not hear an error meant for this one (and stop the shares).
            let settled = false;
            const done = ok => { settled = true; resolve(ok); };
            const fail = msg => {
                if (settled || this.role === 'guest') return;
                done(false);
                if (!attempt) { this.role = 'offline'; this.status('error', msg); }
            };
            const go = () => {
                this.myId = peer.id;
                const conn = peer.connect(PREFIX + code, { reliable: true });
                let waiting = false, said = false, sure = false, hi = null;
                const timer = setTimeout(() => {
                    if (this.role !== 'guest') { try { conn.close(); } catch (e) { /* */ } fail('No jam with code ' + code + ' answered.'); }
                }, 12000);
                const lost = () => {
                    if (this.hostConn !== conn) return;
                    if (waiting && this.role === 'connecting') {
                        // The host went away while we stood at the door.
                        this.hostConn = null;
                        fail('The host left before letting you in.');
                    } else this._hostLost();
                };
                conn.on('open', () => {
                    this.hostConn = conn;
                    // Back after the host left: the room's key may be newer than the link we came with.
                    const key = (attempt && this.invite && this.invite.key) || this.joinKey || (this.invite && this.invite.key) || null;
                    this._greet(conn, key, h => { hi = h; }).then(proven => {
                        if (this.hostConn !== conn || settled) return;
                        sure = proven;
                        if (!proven && this.mustProve) { this.hostConn = null; clearTimeout(timer); try { conn.close(); } catch (e) { /* */ } fail('Somebody else has this room now.'); return; }
                        said = true;
                    });
                });
                conn.on('data', msg => {
                    if (msg && msg.type === 'hi') { if (hi) { const h = hi; hi = null; h(msg); } return; }
                    if (!said && !(msg && msg.type === 'denied')) return;    // nothing else counts before the greeting is over
                    if (msg && msg.type === 'denied' && msg.why === 'removed' && this.role === 'guest') { this._out(); return; }
                    if (msg && msg.type === 'welcome') {
                        clearTimeout(timer);
                        done(true);
                        this.proven = sure;
                        if (!sure && !attempt && this.joinKey && this.app.onUnproven) setTimeout(() => this.app.onUnproven(), 0);
                    }
                    if (msg && msg.type === 'waiting' && this.role === 'connecting') {
                        // At the door: the host has to say yes, which can take a while.
                        clearTimeout(timer);
                        waiting = true;
                        this.status('waiting', code);
                        return;
                    }
                    if (msg && msg.type === 'password' && this.role === 'connecting' && validKey(msg.nonce)) {
                        clearTimeout(timer);
                        waiting = true;
                        this.nonce = msg.nonce;
                        // Someone who was in before still has what it takes.
                        if (this.door.lock && msg.again !== true) this._sendProof(this.door.lock);
                        else this.status('password', msg.again === true ? 'again' : '');
                        return;
                    }
                    if (msg && msg.type === 'denied' && this.role === 'connecting') {
                        clearTimeout(timer);
                        this.hostConn = null;
                        this.role = 'offline';
                        const why = ['old', 'nokey', 'expired', 'busy', 'full', 'declined', 'timeout', 'badpass', 'locked', 'removed'].includes(msg.why) ? msg.why : 'declined';
                        done(false);
                        this.status('denied', why);
                        return;
                    }
                    if (msg && msg.type === 'bye') { lost(); return; }
                    this._guestMessage(msg);
                });
                conn.on('close', lost);
                conn.on('error', lost);
                watchLink(conn, () => { lost(); try { conn.close(); } catch (e) { /* */ } });
            };
            go();
            // Losing the broker from here on is no reason to stop: the line to the host is its own.
            peer.on('error', err => { if (err.type === 'peer-unavailable') fail('No jam with code ' + code + '. Ask your friend for a fresh invite link.'); });
        });
    }

    /**
     * Guest: says who we are, and finds out if the host holds the invite key. With a host
     * that answers the greeting the key itself is never sent. Resolves to: is it proven?
     */
    async _greet(conn, key, listen) {
        const passes = this.app.passes ? this.app.passes.got : [], hello = { type: 'hello', name: this.app.me().name, v: 2, ...(this.app.passes ? { keeps: true } : {}) };
        if (!key && !passes.length) { conn.send(hello); return false; }
        const n = newKey();
        const back = await new Promise(done => {
            const timer = setTimeout(() => done(null), this.mustProve ? 3 * PROOF_WAIT_MS : PROOF_WAIT_MS);
            listen(m => { clearTimeout(timer); done(m); });
            conn.send({ type: 'hi', n });
        });
        listen(null);
        if (!conn.open) return false;
        if (!back || !validKey(back.n)) { if (!this.mustProve) conn.send(key ? { ...hello, key } : hello); return false; }
        const [me, host] = prints(conn);
        if (validKey(back.home) && (!conn.peerConnection || (me && host))) {
            for (const p of passes) if (sameKey(back.home, await digest(p.home + ':' + n))) hello.pass = await vouch(p.pass, 'pass', back.n, n, host, me);
        }
        if (!key) { if (conn.open) conn.send(hello); return false; }
        const proven = sameKey(back.p, await vouch(key, 'host', back.n, n, host, me));
        if (!proven && this.mustProve) return false;
        const proof = await vouch(key, 'guest', back.n, n, host, me);
        if (conn.open) conn.send({ ...hello, proof, ...(proven && this.ticket ? { ticket: this.ticket } : {}) });
        return proven;
    }

    /** Guest: the host took us out of the room. */
    _out() {
        this.close();
        this.invite = this.joinKey = this.ticket = null;
        this.status('denied', 'removed');
    }

    /** Visitor: what was typed into the password box. */
    async answerPassword(text) {
        const conn = this.hostConn, code = this.code;
        const lock = await lockFor(text, code);
        if (this.hostConn === conn && this.role === 'connecting') await this._sendProof(lock);
    }

    async _sendProof(lock) {
        const conn = this.hostConn;
        if (!conn || !this.nonce) return;
        const proof = await prove(lock, this.nonce, this.myId);
        if (this.hostConn === conn && conn.open) conn.send({ type: 'password', proof });
    }

    _guestMessage(msg) {
        if (!msg || typeof msg !== 'object') return;
        switch (msg.type) {
            case 'welcome': {
                this.role = 'guest';
                this.migrating = false;
                this.users = cleanUsers(msg.users) || [];
                this.ticket = validKey(msg.ticket) ? msg.ticket : null;
                this.invite = cleanInvite(msg.invite) || this.invite;
                this.door = cleanDoor(msg.door) || this.door;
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
                if (!(rtt >= 0 && rtt < 5000) || !Number.isFinite(msg.th)) return;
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
            case 'users': this.users = cleanUsers(msg.users) || this.users; this.app.onUsers(this.users); break;
            case 'presence': this.app.onPresence(msg.from, cleanPresence(msg.data)); break;
            case 'media': { const data = cleanMedia(msg.data); if (data && typeof msg.from === 'string') this.app.onMedia(msg.from, data); break; }
            case 'midi': if (typeof msg.from === 'string' && this.app.onMidi) this.app.onMidi(msg.from, msg.data); break;
            case 'chat': {
                const u = this.users.find(x => x.id === msg.from) || { name: '?', color: '#888' };
                const text = cleanText(msg.text, 300);
                if (text) this.app.onChat(u, text);
                break;
            }
            case 'sample': { const rec = checkSample(msg.rec); if (rec) this.app.onSample(rec); break; }
            case 'door': { const d = cleanDoor(msg.door); if (d) this.door = d; break; }
            case 'pass': if (this.app.passes && this.app.passes.keep(msg.home, msg.pass, (this.users[0] || {}).name || '') && this.app.onGotPass) this.app.onGotPass((this.users[0] || {}).name || 'The host'); break;
            case 'invite': { const inv = cleanInvite(msg.invite); if (inv) this.invite = inv; break; }
            default: break;
        }
    }

    /** A guest answers side channels from other people in the room, and nothing else. */
    _guestSide(peer) {
        if (!this._hooked) this._hooked = new WeakSet();
        if (this._hooked.has(peer)) return;
        this._hooked.add(peer);
        peer.on('connection', conn => {
            if (conn.metadata && conn.metadata.kind === 'ctl' && this.app.onCtl) this.app.onCtl(conn);
            else conn.on('open', () => conn.close());
        });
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
        // Whoever leaves or goes to another room meanwhile is not to be pulled back here.
        const look = this.look = {}, over = () => this.look !== look;
        clearInterval(this.pingTimer);
        this.hostConn = null;
        const remaining = this.users.slice(1);
        const heir = remaining[0];
        this.mustProve = !!(heir && heir.th);   // it speaks this version, so it can
        this.status('connecting', 'Host left — reconnecting…');
        if (heir && heir.id === this.myId) {
            for (let i = 0; i < 8; i++) {
                await sleep(1500);
                if (over()) return;
                if (await this.host(this.code, true)) {
                    this.migrating = false;
                    this.app.hostRetime();
                    return;
                }
            }
            // The room id is still taken, so the host is there after all and only our
            // own link broke: knock again with the key we have.
            if (over()) return;
            const key = this.invite && this.invite.key;
            if (key && await this.join(this.code, 0, key, true)) return;
        } else {
            for (let i = 0; i < 12; i++) {
                await sleep(2000 + i * 300);
                if (over()) return;
                if (await this.join(this.code, i + 1)) return;
            }
        }
        if (over()) return;
        this.migrating = false;
        this.role = 'offline';
        this.status('offline', 'The jam ended. Press Save song to keep your copy.');
    }

    // ---- sending --------------------------------------------------------------

    sendOp(op) {
        if (this.role === 'guest' && this.hostConn && this.hostConn.open) this.hostConn.send({ type: 'op', op });
        else if (this.role === 'host') this._broadcast({ type: 'op', op, from: this.myId });
    }

    /** Host: one op for one guest, to put right what they changed but may not. */
    correct(id, op) {
        const e = this.conns.get(id);
        if (this.role === 'host' && e && e.user && e.conn.open) e.conn.send({ type: 'op', op, from: this.myId });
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

    /** MIDI between members (midi.js checks what is in it): to one person, or '' for all. */
    sendMidi(to, data) {
        if (this.role === 'guest' && this.hostConn && this.hostConn.open) this.hostConn.send({ type: 'midi', to, data });
        else if (this.role === 'host') this._passMidi(this.myId, to, data);
    }

    /** Host: hands it on. Nothing here is a song's worth of data, so big ones are dropped. */
    _passMidi(from, to, data) {
        if (typeof to !== 'string' || !data || typeof data !== 'object' || JSON.stringify(data).length > 20000) return;
        if (from !== this.myId && (!to || to === this.myId) && this.app.onMidi) this.app.onMidi(from, data);
        if (!to) this._broadcast({ type: 'midi', from, data }, from);
        else {
            const e = this.conns.get(to);
            if (e && e.user && e.conn.open) try { e.conn.send({ type: 'midi', from, data }); } catch (err) { /* just left */ }
        }
    }

    sendChat(text) {
        if (this.role === 'guest' && this.hostConn && this.hostConn.open) this.hostConn.send({ type: 'chat', text });
        else if (this.role === 'host') this._broadcast({ type: 'chat', from: this.myId, text });
    }

    sendSample(rec) {
        if (this.role === 'guest' && this.hostConn && this.hostConn.open) this.hostConn.send({ type: 'sample', rec });
        else if (this.role === 'host') this._broadcast({ type: 'sample', rec });
    }

    /** The page is closing: say so, so nobody has to wait for the link to time out. */
    leave() {
        if (this.role === 'host') for (const e of this.conns.values()) { try { e.conn.send({ type: 'bye' }); } catch (err) { /* */ } }
        else if (this.hostConn) { try { this.hostConn.send({ type: 'bye' }); } catch (err) { /* */ } }
    }

    _stopLooking() { this.look = null; this.migrating = false; }

    close() { this._stopLooking(); this._close(); }

    _close() {
        this.run = (this.run || 0) + 1;       // a join still under way gives up
        clearInterval(this.pingTimer);
        for (const k of this.knocks.values()) clearTimeout(k.timer);
        if (this.knocks.size) { this.knocks.clear(); if (this.app.onKnocks) this.app.onKnocks([]); }
        for (const e of this.conns.values()) { clearTimeout(e.timer); try { e.conn.close(); } catch (err) { /* */ } }
        this.conns.clear();
        if (this.hostConn) { const c = this.hostConn; this.hostConn = null; try { c.close(); } catch (err) { /* */ } }
        if (this.peer) { try { this.peer.destroy(); } catch (err) { /* */ } }
        this.peer = null;
        this.role = 'offline';
    }
}

/** The people list from the host: ids, names and colours from the palette only. */
function cleanUsers(list) {
    if (!Array.isArray(list)) return null;
    return list.slice(0, 16).filter(u => u && typeof u.id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(u.id)).map(u => ({
        id: u.id, name: cleanText(u.name, 20) || 'Guest', color: COLORS.includes(u.color) ? u.color : COLORS[0], ...(validKey(u.th) ? { th: u.th } : {}),
    }));
}

const LINK_LOST_MS = 8000;
const BROKER_WAIT_MS = 10000;
const BROKER_TRIES = 3;

/** What to tell someone whose browser cannot get to the PeerJS broker. */
function brokerTrouble(type) {
    if (type === 'browser-incompatible') return 'This browser has WebRTC turned off, and SoupJam needs it. Turn it on, or use another browser.';
    return 'Could not reach 0.peerjs.com, the server that connects you (' + (type || 'unknown') + '). An ad blocker, VPN or firewall may block it. Try again, or use another browser.';
}

/** Calls lost() once when a link dies without a goodbye. When the other browser
 *  vanishes, WebRTC can sit at "disconnected" and PeerJS then never says "close".
 *  A short network dropout goes back to "connected" and does not count. */
function watchLink(conn, lost) {
    const pc = conn.peerConnection;
    if (!pc || !pc.addEventListener) return;
    let timer = null, done = false;
    const end = () => { if (!done) { done = true; clearTimeout(timer); lost(); } };
    pc.addEventListener('iceconnectionstatechange', () => {
        const s = pc.iceConnectionState;
        if (s === 'failed') end();
        else if (s === 'disconnected') { if (!timer) timer = setTimeout(end, LINK_LOST_MS); } else { clearTimeout(timer); timer = null; }
    });
}

/** A share announcement carries on/off flags and nothing else. */
export function cleanMedia(d) {
    if (!d || typeof d !== 'object') return null;
    const out = {};
    for (const k of ['screen', 'live', 'sound', 'voice']) if (typeof d[k] === 'boolean') out[k] = d[k];
    return Object.keys(out).length ? out : null;
}

/**
 * Validates a shared sample record: { sid, name, sr, pcm: ArrayBuffer of Int16, ch?, loop? }.
 * A sample is mono. A rendered plug-in loop (loop: true) may be stereo (ch: 2, the
 * left channel then the right) and larger, and is never kept in browser storage.
 */
export function checkSample(rec) {
    if (!rec || typeof rec !== 'object') return null;
    if (typeof rec.sid !== 'string' || !/^s[a-z0-9]{1,20}$/.test(rec.sid)) return null;
    const pcm = rec.pcm instanceof ArrayBuffer ? rec.pcm : (ArrayBuffer.isView(rec.pcm) ? rec.pcm.buffer.slice(rec.pcm.byteOffset, rec.pcm.byteOffset + rec.pcm.byteLength) : null);
    const loop = rec.loop === true, ch = loop && rec.ch === 2 ? 2 : 1;
    const max = loop ? MAX_LOOP_BYTES : MAX_SAMPLE_BYTES;
    if (!pcm || pcm.byteLength < 64 || pcm.byteLength > max || pcm.byteLength % (2 * ch)) return null;
    const sr = Number(rec.sr);
    if (!(sr >= 8000 && sr <= 48000)) return null;
    const out = { sid: rec.sid, name: cleanText(rec.name, 24) || 'SAMPLE', sr, pcm };
    if (loop) { out.loop = true; out.ch = ch; }
    return out;
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

export function loadPeer() {
    return new Promise((resolve, reject) => {
        if (window.Peer) return resolve(window.Peer);
        let n = 0;
        const t = setInterval(() => {
            if (window.Peer) { clearInterval(t); resolve(window.Peer); } else if (++n > 50) { clearInterval(t); reject(new Error('PeerJS failed to load')); }
        }, 100);
    });
}
