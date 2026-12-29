// In-process stand-ins for PeerJS and a tiny DOM, so SoupJam's room logic can run in Node.
const peers = new Map();
let auto = 0;
const tick = () => new Promise(r => setTimeout(r, 0));
class Emitter {
    constructor() { this._h = {}; }
    on(ev, fn) { (this._h[ev] ||= []).push(fn); return this; }
    emit(ev, ...a) { for (const fn of this._h[ev] || []) fn(...a); }
}
class Conn extends Emitter {
    constructor(owner, peer, metadata) { super(); this.owner = owner; (owner._conns ||= []).push(this); this.peer = peer; this.metadata = metadata; this.open = false; this.other = null; }
    send(m) { if (!this.open) throw new Error('not open'); const o = this.other; setTimeout(() => { if (o.open) o.emit('data', structuredClone(m)); }, 0); }
    close() { if (!this.open && !this.other) return; const was = this.open; this.open = false; const o = this.other; this.other = null; if (was) this.emit('close'); if (o && o.open) { o.open = false; o.other = null; setTimeout(() => o.emit('close'), 0); } }
}
class Call extends Emitter {
    constructor(peer, metadata, stream) { super(); this.peer = peer; this.metadata = metadata; this.stream = stream; this.other = null; this.peerConnection = null; this.closed = false; }
    answer() { const o = this.other; setTimeout(() => { if (!this.closed && o) this.emit('stream', o.stream); }, 0); }
    close() { if (this.closed) return; this.closed = true; this.emit('close'); const o = this.other; if (o && !o.closed) setTimeout(() => o.close(), 0); }
}
export class FakePeer extends Emitter {
    constructor(id) {
        super();
        if (typeof id !== 'string') id = 'p' + (++auto);
        this.destroyed = false; this.open = false; this.disconnected = false;
        if (FakePeer.fail.length) { const type = FakePeer.fail.shift(); this.id = id; setTimeout(() => this.emit('error', { type }), 0); return; }
        if (peers.has(id)) { setTimeout(() => this.emit('error', { type: 'unavailable-id' }), 0); this.id = id; return; }
        this.id = id; peers.set(id, this);
        setTimeout(() => { this.open = true; this.emit('open', id); }, 0);
    }
    connect(id, opts = {}) {
        const c = new Conn(this, id, opts.metadata);
        setTimeout(() => {
            const t = peers.get(id);
            if (!t || t.destroyed) { this.emit('error', { type: 'peer-unavailable' }); return; }
            const r = new Conn(t, this.id, opts.metadata);
            c.other = r; r.other = c;
            t.emit('connection', r);
            setTimeout(() => { c.open = r.open = true; r.emit('open'); c.emit('open'); }, 0);
        }, 0);
        return c;
    }
    call(id, stream, opts = {}) {
        const c = new Call(id, opts.metadata, stream);
        (this._calls ||= []).push(c);
        setTimeout(() => {
            const t = peers.get(id);
            if (!t || t.destroyed) return c.emit('error', new Error('no peer'));
            const r = new Call(this.id, opts.metadata, null);
            (t._calls ||= []).push(r);
            c.other = r; r.other = c;
            t.emit('call', r);
        }, 0);
        return c;
    }
    destroy() { this.destroyed = true; this.open = false; if (peers.get(this.id) === this) peers.delete(this.id); this.emit('close'); }
    /** The broker drops this browser; its open connections to others live on. */
    dropBroker() { this.open = false; this.disconnected = true; this.emit('error', { type: 'network' }); this.emit('disconnected'); }
    reconnect() { this.disconnected = false; setTimeout(() => { this.open = true; this.emit('open', this.id); }, 0); }
}
FakePeer.fail = [];   // error types for the next peers: they never reach the broker
export function killPeer(id) {
    const p = peers.get(id);
    if (!p) return;
    // Drop every connection that touches it, like a closed tab.
    for (const c of p._conns || []) c.close();
    for (const c of p._calls || []) c.close();
    p.destroy();
}

// ---- tiny DOM ----
class El {
    constructor(tag) { this.tagName = tag.toUpperCase(); this.children = []; this.attrs = {}; this.listeners = {}; this.dataset = {}; this.hidden = false; this._text = ''; this.parent = null; this.style = {}; this.value = ''; this.className = '';
        const self = this; this.classList = { add: c => { self._cls().add(c); self._setCls(); }, remove: c => { self._cls().delete(c); self._setCls(); }, toggle: (c, on) => { const s = self._cls(); (on === undefined ? !s.has(c) : on) ? s.add(c) : s.delete(c); self._setCls(); }, contains: c => self._cls().has(c) }; }
    _cls() { return new Set(this.className.split(/\s+/).filter(Boolean)); }
    _setCls() {}
    set textContent(v) { this._text = String(v); this.children = []; }
    get textContent() { return this._text + this.children.map(c => c.textContent).join(''); }
    setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'id') ids.set(v, this); }
    getAttribute(k) { return this.attrs[k]; }
    addEventListener(ev, fn) { (this.listeners[ev] ||= []).push(fn); }
    dispatch(ev, e = {}) { for (const fn of this.listeners[ev] || []) fn({ preventDefault() {}, stopPropagation() {}, ...e }); }
    click() { this.dispatch('click'); if (this.onclick) this.onclick(); }
    append(...kids) { for (const k of kids) { if (typeof k === 'string') { this.children.push(new Text(k)); continue; } k.parent = this; this.children.push(k); } }
    remove() { if (this.parent) this.parent.children = this.parent.children.filter(c => c !== this); this.parent = null; }
    replaceWith(n) { const p = this.parent; if (!p) return; const i = p.children.indexOf(this); p.children[i] = n; n.parent = p; }
    get lastChild() { return this.children[this.children.length - 1]; }
    get firstChild() { return this.children[0]; }
    querySelector() { return null; }
    querySelectorAll() { return []; }
    play() { return Promise.resolve(); }
    focus() {} select() {} blur() {}
}
class Text { constructor(t) { this.t = t; } get textContent() { return this.t; } }
const ids = new Map();
export function installDom(idList) {
    for (const id of idList) { const e = new El('div'); e.setAttribute('id', id); }
    globalThis.document = {
        createElement: t => new El(t),
        createTextNode: t => new Text(t),
        querySelector: sel => (sel[0] === '#' ? ids.get(sel.slice(1)) || null : null),
        querySelectorAll: () => [],
        addEventListener() {},
    };
    Object.defineProperty(globalThis, 'navigator', { value: { mediaDevices: { getDisplayMedia: async () => fakeStream(true), getUserMedia: async () => fakeStream(true, true) } }, configurable: true, writable: true });
    globalThis.MediaStream = class { constructor(t) { this.t = t; } getTracks() { return this.t; } getVideoTracks() { return this.t.filter(t => t.kind === 'video'); } getAudioTracks() { return this.t.filter(t => t.kind === 'audio'); } };
    globalThis.localStorage = { getItem: () => null, setItem() {} };
    return ids;
}
/** Just enough Web Audio for the sound of a share. */
export function fakeAudioCtx() {
    const node = () => ({ gain: { value: 1, setTargetAtTime(v) { this.value = v; } }, connect(n) { return n; }, disconnect() {} });
    return { currentTime: 0, createGain: node, createMediaStreamSource: node, createAnalyser: () => ({ ...node(), getFloatTimeDomainData(a) { a.fill(0.5); } }),
        createMediaStreamDestination: () => ({ ...node(), stream: new MediaStream([{ kind: 'audio', stop() {} }]) }) };
}
export function fakeStream(withAudio, micOnly) {
    const tracks = [{ kind: 'video', contentHint: '', getSettings: () => ({ displaySurface: 'monitor', width: 1920, height: 1080 }), stop() { this.stopped = true; }, addEventListener(ev, fn) { this['on' + ev] = fn; } }];
    if (withAudio) tracks.push({ kind: 'audio', enabled: true, getSettings: () => ({ restrictOwnAudio: fakeStream.leavesJamOut }), stop() { this.stopped = true; }, addEventListener(ev, fn) { this['on' + ev] = fn; } });
    if (micOnly) tracks.shift();
    return { getTracks: () => tracks, getVideoTracks: () => tracks.filter(t => t.kind === 'video'), getAudioTracks: () => tracks.filter(t => t.kind === 'audio') };
}
fakeStream.leavesJamOut = true;
export const wait = (ms = 20) => new Promise(r => setTimeout(r, ms < 500 ? ms * 5 : ms));   // short waits are for message hops, and timers can be 15 ms coarse
export { tick };
