/* SoupJam's link to the local helper (pluginhost), for VST3 plug-ins and remote control.

   A web page cannot load a .vst3 or move the mouse: both need a program on the
   computer. When that program serves this page itself, on http://127.0.0.1, it
   writes a one-time token into the page's <meta name="soupjam-helper-token">.
   This file reads it and sends it with every call.

   On www.lucidsoup.com there is no token. There the person pushes "Connect my
   helper"; the helper asks them in a window of its own, and on yes gives this
   site a key that works from this site only. The key is kept in this browser, so
   the next visit connects by itself. Nothing here looks for a helper before that
   push, so a visitor without one is never asked about their local network.

   Anywhere else (a phone, Safari, which blocks such calls) SoupJam simply works
   without these two things. The helper listens on 127.0.0.1 only. */

const MARK = '__SOUPJAM_' + 'HELPER_TOKEN__';   // split so the helper does not replace this one

function readToken() {
    const m = document.querySelector('meta[name="soupjam-helper-token"]');
    const t = m && m.getAttribute('content');
    const local = location.hostname === '127.0.0.1' || location.hostname === 'localhost';
    return local && t && t !== MARK && /^[A-Za-z0-9_-]{16,128}$/.test(t) ? t : null;
}

const SITE = 'https://www.lucidsoup.com';
const KEY = 'soupjam.helper.key';
const PORTS = [7777, 7778, 7779, 7780, 7781, 7782, 7783, 7784, 7785, 7786];   // the helper takes the first free one
const phone = /Android|iPhone|iPad/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
const safari = /Safari\//.test(navigator.userAgent) && !/Chrome|Chromium|Edg|Firefox/.test(navigator.userAgent);
const wait = ms => new Promise(r => setTimeout(r, ms));

export class Helper {
    constructor() {
        this.token = readToken();
        this.own = !!this.token;   // the helper itself serves this page
        /** Can this page reach a helper on the same computer? */
        this.canConnect = !this.own && location.origin === SITE && !phone && !safari;
        this.base = '';            // the helper's address, when it is not this page's own
        this.onlost = null;        // the helper no longer knows this site
        this.info = null;          // /api/health once it has answered
        this.keyList = null;       // DOM KeyboardEvent.code names, in the helper's order
        this.keyIndex = null;
    }

    get present() { return !!this.token; }
    get canControl() { return !!(this.info && this.info.control); }
    /** Control is off, but this helper can ask the person at the computer to allow it. */
    get canAllow() { return !!(this.info && this.info.canallow); }

    // ---- connecting from the website ------------------------------------------------

    /** Finds a running helper. Resolves { base, connected } or null. `ms`: how long the browser's own question may take. */
    async find(ms = 5000) {
        const key = this.token || localStorage.getItem(KEY);
        const hello = async (port, t) => {
            const base = 'http://127.0.0.1:' + port;
            const r = await fetch(base + '/api/hello', { headers: key ? { 'x-pluginhost-token': key } : {}, cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(t) });
            const j = await r.json();
            if (!j || j.soupjam !== true) throw new Error('not a SoupJam helper');
            return { base, connected: j.connected === true };
        };
        try { return await hello(PORTS[0], ms); } catch (e) { /* the next ones */ }
        try { return await Promise.any(PORTS.slice(1).map(p => hello(p, 4000))); } catch (e) { return null; }
    }

    /** Back to a helper that said yes before. Quiet when it is not running. */
    async reconnect() {
        const key = localStorage.getItem(KEY);
        if (!this.canConnect || !key) return false;
        const at = await this.find();
        if (!at || !at.connected) return false;
        this.base = at.base;
        this.token = key;
        return true;
    }

    /**
     * Connects, and waits for the helper to be started if it does not run yet.
     * say(state) gets 'look', 'start' (not running) and 'ask' (its window is open).
     * Throws with .blocked when this browser or system cannot do it.
     */
    async connect(say, signal) {
        const blocked = why => Object.assign(new Error(why), { blocked: true });
        say('look');
        for (;;) {
            const at = await this.find(60000);
            if (signal.aborted) return false;
            if (at) {
                let key = localStorage.getItem(KEY);
                if (!at.connected) {
                    say('ask');
                    const r = await fetch(at.base + '/api/connect', { method: 'POST', cache: 'no-store', credentials: 'omit' })
                        .catch(() => { throw new Error('The helper was closed. Start it and try again.'); });
                    const j = await r.json().catch(() => ({}));
                    if (r.status === 503) throw blocked(j.error);
                    if (!r.ok || !/^[a-f0-9]{48}$/.test(j.key || '')) throw new Error(j.error || 'The helper sent something unexpected');
                    key = j.key;
                    localStorage.setItem(KEY, key);    // the yes counts, even when the dialog was closed meanwhile
                }
                this.base = at.base;
                this.token = key;
                return true;
            }
            for (const name of ['loopback-network', 'local-network-access']) {
                const p = await navigator.permissions.query({ name }).catch(() => null);
                if (p && p.state === 'denied') throw blocked('This browser does not let the website reach the helper. Click the icon left of the address, allow local network access (or apps on this device), and try again.');
            }
            say('start');
            await wait(1500);
            if (signal.aborted) return false;
        }
    }

    /** Ends the connection for this website in every browser on this computer. */
    async disconnect() {
        try { await this._fetch('/api/disconnect', { method: 'POST' }); } finally { this._forget(); }
    }

    _forget() {
        if (this.own) return;
        localStorage.removeItem(KEY);
        this.token = null;
        this.info = null;
    }

    async _fetch(path, opts = {}) {
        if (!this.token) throw new Error('No helper on this computer');
        const go = () => fetch(this.base + path, { ...opts, headers: { ...(opts.headers || {}), 'x-pluginhost-token': this.token }, cache: 'no-store', credentials: 'omit' });
        let res;
        try { res = await go(); } catch (e) {
            // Restarted, maybe on another port? Input is never sent twice.
            const at = this.own || path === '/api/input' || path === '/api/disconnect' ? null : await this.find();
            if (!at || !this.token) throw new Error('the SoupJam helper is not running');
            this.base = at.base;
            res = await go();
        }
        if (res.status === 401 && !this.own) {
            this._forget();
            if (this.onlost) this.onlost();
        }
        const type = res.headers.get('content-type') || '';
        if (!res.ok) {
            let why = res.status + ' ' + res.statusText;
            if (type.includes('json')) { try { const j = await res.json(); if (j && j.error) why = j.error; } catch (e) { /* keep the status */ } }
            const err = new Error(why);
            err.status = res.status;
            throw err;
        }
        return type.includes('json') ? res.json() : res.arrayBuffer();
    }

    async health() {
        if (!this.token) return null;
        try { this.info = await this._fetch('/api/health'); } catch (e) { this.info = null; }
        return this.info;
    }

    // ---- remote control ----------------------------------------------------------

    /** The helper asks, in a window of its own. Answers when the person has; throws on No. */
    async allowControl() { await this._fetch('/api/control/allow', { method: 'POST' }); await this.health(); }

    async screens() { const j = await this._fetch('/api/control/screens'); return Array.isArray(j.screens) ? j.screens : []; }

    async keys() {
        if (this.keyList) return this.keyList;
        const j = await this._fetch('/api/control/keys');
        this.keyList = Array.isArray(j.keys) ? j.keys.filter(k => typeof k === 'string') : [];
        this.keyIndex = new Map(this.keyList.map((k, i) => [k, i]));
        return this.keyList;
    }

    arm(screen, keys) { return this._fetch('/api/control/arm?screen=' + (screen | 0) + '&keys=' + (keys ? 1 : 0), { method: 'POST' }); }
    disarm() { return this._fetch('/api/control/disarm', { method: 'POST' }); }

    /**
     * Sends up to 64 input events. Each is [kind, button, code, a, b]: kind 1 move,
     * 2 button down, 3 button up, 4 wheel, 5 key down, 6 key up; a,b are 0..1 inside
     * the armed screen (or wheel lines). code is a KeyboardEvent.code name.
     */
    input(events) {
        const list = events.slice(0, 64);
        const buf = new ArrayBuffer(list.length * 12), v = new DataView(buf);
        let n = 0;
        for (const [kind, button, code, a, b] of list) {
            let key = 0;
            if (kind === 5 || kind === 6) {
                if (!this.keyIndex || !this.keyIndex.has(code)) continue;   // a key the helper does not know is left out
                key = this.keyIndex.get(code);
            }
            const o = n * 12;
            v.setUint8(o, kind);
            v.setUint8(o + 1, button | 0);
            v.setUint16(o + 2, key, true);
            v.setFloat32(o + 4, Number.isFinite(a) ? a : 0, true);
            v.setFloat32(o + 8, Number.isFinite(b) ? b : 0, true);
            n++;
        }
        return this._fetch('/api/input', { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: buf.slice(0, n * 12) });
    }

    // ---- plug-ins -------------------------------------------------------------------

    /** Spout and NDI pictures there are now: { sources: [{ id, name, kind }], ndi, spout }, or null with a helper from before SoupTV. */
    async pictures() {
        try {
            const j = await this._fetch('/api/video');
            return { ndi: j.ndi === true, spout: j.spout === true, sources: (Array.isArray(j.sources) ? j.sources : []).filter(s => s && typeof s.id === 'string' && typeof s.name === 'string') };
        } catch (e) { if (e.status === 404) return null; throw e; }
    }

    /** One of them, as a response whose body goes on and on (see feed.js). */
    async picture(id, width, signal) {
        const r = await fetch(this.base + '/api/video/stream?w=' + (width | 0) + '&id=' + encodeURIComponent(id), { headers: { 'x-pluginhost-token': this.token }, cache: 'no-store', credentials: 'omit', signal });
        if (!r.ok) { let why = ''; try { why = (await r.json()).error; } catch (e) { /* no words */ } throw new Error(why || 'This picture could not be opened.'); }
        return r.body;
    }

    /** What the last look found besides plug-ins: { failed: [{ path, why }], folders, vst2 } */
    report = { failed: [], folders: [], vst2: 0 };

    async plugins() {
        const j = await this._fetch('/api/plugins'), list = v => (Array.isArray(v) ? v : []);
        this.report = { failed: list(j.failed), folders: list(j.folders), vst2: +j.vst2 || 0 };
        return list(j.plugins);
    }

    params(id, rate) { return this._fetch('/api/params?id=' + encodeURIComponent(id) + '&rate=' + (rate | 0) + '&fresh=1'); }

    /**
     * Renders audio through one plug-in, offline (faster than real time).
     * req: { id, rate, bpm, channels, frames, params: [[id, value]], notes: [[start, length, key, channel, velocity]], input: [Float32Array per channel] | null }
     * Returns { channels: [Float32Array], status }.
     */
    async render(req) {
        const enc = new TextEncoder().encode(req.id);
        const idPad = (enc.length + 3) & ~3;
        const params = req.params || [], notes = req.notes || [];
        const inCh = req.input ? req.input.length : 0;
        const size = 28 + idPad + params.length * 12 + notes.length * 20 + inCh * req.frames * 4 + 8;
        const buf = new ArrayBuffer(size), v = new DataView(buf);
        v.setUint32(0, 0x3148504c, true);
        v.setUint32(4, req.rate, true);
        v.setUint32(8, inCh, true);
        v.setUint32(12, req.frames, true);
        v.setUint32(16, params.length, true);
        v.setUint32(20, notes.length, true);
        v.setUint32(24, enc.length, true);
        new Uint8Array(buf, 28, enc.length).set(enc);
        let at = 28 + idPad;
        for (const [pid, val] of params) { v.setUint32(at, pid >>> 0, true); v.setFloat64(at + 4, val, true); at += 12; }
        for (const [start, length, key, channel, vel] of notes) {
            v.setUint32(at, start >>> 0, true); v.setUint32(at + 4, length >>> 0, true);
            v.setInt16(at + 8, key, true); v.setInt16(at + 10, channel, true); v.setFloat64(at + 12, vel, true);
            at += 20;
        }
        for (let c = 0; c < inCh; c++) { new Float32Array(buf, at, req.frames).set(req.input[c].subarray(0, req.frames)); at += req.frames * 4; }
        v.setFloat64(at, req.bpm || 0, true);     // so synced delays and arpeggios follow the room
        const out = await this._fetch('/api/render', { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: buf });
        const h = new DataView(out);
        if (h.getUint32(0, true) !== 0x3148504c) throw new Error('The helper sent something unexpected');
        const ch = h.getUint32(4, true), frames = h.getUint32(8, true), status = h.getUint32(12, true);
        const channels = [];
        for (let c = 0; c < ch; c++) channels.push(new Float32Array(out.slice(16 + c * frames * 4, 16 + (c + 1) * frames * 4)));
        return { channels, frames, status };
    }
}
