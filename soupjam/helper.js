/* SoupJam's link to the local helper (pluginhost), for VST3 plug-ins and remote control.

   A web page cannot load a .vst3 or move the mouse: both need a program on the
   computer. When that program serves this page itself, on http://127.0.0.1, it
   writes a one-time token into the page's <meta name="soupjam-helper-token">.
   This file reads it and sends it with every call. Anywhere else (the public
   site, a phone) there is no token, and SoupJam simply works without these two
   things. The helper listens on 127.0.0.1 only and refuses other sites. */

const MARK = '__SOUPJAM_' + 'HELPER_TOKEN__';   // split so the helper does not replace this one

function readToken() {
    const m = document.querySelector('meta[name="soupjam-helper-token"]');
    const t = m && m.getAttribute('content');
    const local = location.hostname === '127.0.0.1' || location.hostname === 'localhost';
    return local && t && t !== MARK && /^[A-Za-z0-9_-]{16,128}$/.test(t) ? t : null;
}

export class Helper {
    constructor() {
        this.token = readToken();
        this.info = null;          // /api/health once it has answered
        this.keyList = null;       // DOM KeyboardEvent.code names, in the helper's order
        this.keyIndex = null;
    }

    get present() { return !!this.token; }
    get canControl() { return !!(this.info && this.info.control); }
    /** Control is off, but this helper can ask the person at the computer to allow it. */
    get canAllow() { return !!(this.info && this.info.canallow); }

    async _fetch(path, opts = {}) {
        if (!this.token) throw new Error('No helper on this computer');
        const res = await fetch(path, { ...opts, headers: { ...(opts.headers || {}), 'x-pluginhost-token': this.token }, cache: 'no-store' });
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

    async plugins() { const j = await this._fetch('/api/plugins'); return Array.isArray(j.plugins) ? j.plugins : []; }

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
