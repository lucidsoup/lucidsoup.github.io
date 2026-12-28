/* SoupJam remote control: let one person in the room use your mouse (and, if you
   say so, your keyboard) while you share your screen.

   This moves the real pointer on your computer, so it is built to be hard to
   turn on by accident and easy to turn off:

     - It needs the SoupJam helper running on your computer. A browser on its
       own cannot move a mouse. The first time, the helper asks you too, in a
       window that no web page can press the buttons of.
     - It works only while you share a whole screen, so the picture they see
       is the screen their clicks land on.
     - They have to ask. You see their name and pick Mouse only, Mouse and
       keyboard, or No. One person at a time.
     - A banner stays on your page while it runs. Stop ends it at once. It
       also ends when you stop sharing, when they leave, or when you close the
       page: the helper lets go by itself 3 seconds after the page stops
       checking in, and releases every key and button that was held.
     - On Windows, the moment you touch your own mouse or keyboard, remote
       input pauses, so you can always take your computer back.

   The clicks travel on their own encrypted WebRTC data channel, straight from
   their browser to yours, and only from the person you said yes to. */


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

/** Where the picture really sits inside a <video> drawn with object-fit: contain. */
export function contentRect(boxW, boxH, vidW, vidH) {
    if (!(boxW > 0 && boxH > 0 && vidW > 0 && vidH > 0)) return { x: 0, y: 0, w: boxW || 0, h: boxH || 0 };
    const s = Math.min(boxW / vidW, boxH / vidH);
    const w = vidW * s, h = vidH * s;
    return { x: (boxW - w) / 2, y: (boxH - h) / 2, w, h };
}

const KINDS = { move: 1, down: 2, up: 3, wheel: 4, keydown: 5, keyup: 6 };
const MAX_BATCH = 64;
const CODE_RE = /^[A-Za-z0-9]{1,24}$/;

/** Checks one input event from the network: [kind, button, code, a, b]. */
export function cleanEvent(ev, keys) {
    if (!Array.isArray(ev) || ev.length !== 5) return null;
    const [kind, button, code, a, b] = ev;
    if (![1, 2, 3, 4, 5, 6].includes(kind)) return null;
    if (kind === 5 || kind === 6) {
        if (!keys || typeof code !== 'string' || !CODE_RE.test(code)) return null;
        return [kind, 0, code, 0, 0];
    }
    if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
    const btn = [0, 1, 2].includes(button) ? button : 0;
    if (kind === 4) return [4, 0, '', Math.max(-20, Math.min(20, a)), Math.max(-20, Math.min(20, b))];
    return [kind, btn, '', Math.max(0, Math.min(1, a)), Math.max(0, Math.min(1, b))];
}

/**
 * The helper screens that could be the captured one, by size in pixels. One
 * answer means SoupJam knows; more than one means the sharer has to say which,
 * because a click on the wrong screen is worse than no click.
 */
export function screenCandidates(screens, w, h) {
    if (!screens.length || !(w > 0 && h > 0)) return [];
    const exact = screens.filter(s => s.w === w && s.h === h);
    if (exact.length) return exact;
    // A scaled capture keeps the shape.
    return screens.filter(s => Math.abs(s.w / s.h - w / h) < 0.01);
}

export class Control {
    /**
     * @param {object} media  the Media instance (peer, membership, names, tiles)
     * @param {import('./helper.js').Helper} helper
     */
    constructor(media, helper) {
        this.media = media;
        this.helper = helper;
        // Sharer side.
        this.grant = null;        // { id, conn, keys, screen, timer }
        this.asks = new Map();    // peerId -> conn (waiting for an answer)
        this.need = '';           // who asked while this computer had no helper
        // Viewer side.
        this.out = new Map();     // sharerId -> { conn, state: 'asking' | 'on', keys }
        this.queue = [];
        this.flushTimer = null;
    }

    // ---- viewer: asking for and using control ---------------------------------------

    /** Opens a control channel to a sharer and asks. */
    ask(sharerId, keys) {
        const m = this.media;
        if (!m.peer || !m.peer.open) return;
        const had = this.out.get(sharerId);
        if (had) { this.end(sharerId); return; }
        const conn = m.peer.connect(sharerId, { metadata: { kind: 'ctl' }, reliable: true });
        const rec = { conn, state: 'asking', keys: !!keys };
        this.out.set(sharerId, rec);
        conn.on('open', () => conn.send({ t: 'ask', keys: !!keys }));
        conn.on('data', msg => this._fromSharer(sharerId, rec, msg));
        const gone = () => { if (this.out.get(sharerId) === rec) { this.out.delete(sharerId); m.render(); } };
        conn.on('close', gone);
        conn.on('error', gone);
        m.app.toast('Asked ' + m._name(sharerId) + ' for control');
        m.render();
    }

    /** Stops controlling (viewer side). */
    end(sharerId) {
        const rec = this.out.get(sharerId);
        if (!rec) return;
        this.out.delete(sharerId);
        try { if (rec.conn.open) rec.conn.send({ t: 'bye' }); } catch (e) { /* gone */ }
        setTimeout(() => { try { rec.conn.close(); } catch (e) { /* */ } }, 200);
        this.media.render();
    }

    stateFor(sharerId) { const r = this.out.get(sharerId); return r ? r.state : null; }

    _fromSharer(sharerId, rec, msg) {
        if (!msg || typeof msg !== 'object') return;
        const name = this.media._name(sharerId);
        if (msg.t === 'grant') {
            rec.state = 'on';
            rec.keys = msg.keys === true;
            this.media.app.toast('You control ' + name + "'s screen" + (rec.keys ? '' : ' (mouse only)') + '. Click the picture to start.');
        } else if (msg.t === 'deny' || msg.t === 'revoke') {
            const why = {
                nohelper: name + ' needs the SoupJam helper for this. SoupJam is telling them how to get it.',
                blocked: name + "'s computer did not allow control.",
                notscreen: name + ' is sharing a window or a tab. Control needs a whole screen.',
                busy: 'Someone else is controlling ' + name + "'s screen.",
                screen: 'SoupJam could not tell which of ' + name + "'s screens is shared.",
                noshare: name + ' is not sharing a screen right now.',
            }[msg.why] || (msg.t === 'revoke' ? name + ' took back control.' : name + ' said no.');
            this.media.app.toast(why);
            this.out.delete(sharerId);
            try { rec.conn.close(); } catch (e) { /* */ }
        } else if (msg.t === 'paused') {
            this.media.app.toast(name + ' is using their own mouse. Your input waits a moment.');
        }
        this.media.render();
    }

    /** Hooks pointer and keys on a shared tile's video, for the time control is on. */
    bindTile(sharerId, tile) {
        const v = tile.video;
        if (v._ctlBound) return;
        v._ctlBound = true;
        v.tabIndex = 0;
        const on = () => { const r = this.out.get(sharerId); return r && r.state === 'on' ? r : null; };
        const pos = e => {
            const box = v.getBoundingClientRect();
            const r = contentRect(box.width, box.height, v.videoWidth, v.videoHeight);
            return [(e.clientX - box.left - r.x) / r.w, (e.clientY - box.top - r.y) / r.h];
        };
        const inside = ([x, y]) => x >= 0 && x <= 1 && y >= 0 && y <= 1;
        let lastMove = 0;
        v.addEventListener('pointermove', e => {
            if (!on()) return;
            const p = pos(e);
            if (!inside(p)) return;
            const now = performance.now();
            if (now - lastMove < 16) return;      // about 60 moves a second is plenty
            lastMove = now;
            this._send(sharerId, [KINDS.move, 0, '', p[0], p[1]]);
        });
        v.addEventListener('pointerdown', e => {
            if (!on()) return;
            const p = pos(e);
            if (!inside(p)) return;
            e.preventDefault();
            v.focus();
            try { v.setPointerCapture(e.pointerId); } catch (err) { /* */ }
            this._send(sharerId, [KINDS.move, 0, '', p[0], p[1]], [KINDS.down, e.button === 1 ? 1 : e.button === 2 ? 2 : 0, '', p[0], p[1]]);
        });
        v.addEventListener('pointerup', e => {
            if (!on()) return;
            const p = pos(e).map(x => Math.max(0, Math.min(1, x)));
            this._send(sharerId, [KINDS.up, e.button === 1 ? 1 : e.button === 2 ? 2 : 0, '', p[0], p[1]]);
        });
        v.addEventListener('wheel', e => {
            if (!on()) return;
            e.preventDefault();
            const per = e.deltaMode === 1 ? 1 : e.deltaMode === 2 ? 20 : 1 / 40;
            this._send(sharerId, [KINDS.wheel, 0, '', e.deltaX * per, e.deltaY * per]);
        }, { passive: false });
        v.addEventListener('contextmenu', e => { if (on()) e.preventDefault(); });
        const key = kind => e => {
            const r = on();
            if (!r || !r.keys) return;
            e.preventDefault();
            e.stopPropagation();
            if (e.repeat && kind === KINDS.keyup) return;
            this._send(sharerId, [kind, 0, e.code, 0, 0]);
        };
        v.addEventListener('keydown', key(KINDS.keydown));
        v.addEventListener('keyup', key(KINDS.keyup));
    }

    _send(sharerId, ...evs) {
        const r = this.out.get(sharerId);
        if (!r || r.state !== 'on' || !r.conn.open) return;
        this.queue.push(...evs);
        if (this.queue.length >= MAX_BATCH) return this._flush(sharerId);
        if (!this.flushTimer) this.flushTimer = setTimeout(() => this._flush(sharerId), 8);
    }

    _flush(sharerId) {
        clearTimeout(this.flushTimer);
        this.flushTimer = null;
        const r = this.out.get(sharerId);
        const batch = this.queue.splice(0, MAX_BATCH);
        if (r && r.conn.open && batch.length) r.conn.send({ t: 'in', ev: batch });
        if (this.queue.length) this.flushTimer = setTimeout(() => this._flush(sharerId), 8);
    }

    // ---- sharer: answering and passing input to the helper -------------------------------

    /** A control channel opened by someone in the room. */
    incoming(conn) {
        const id = conn.peer;
        conn.on('data', msg => this._fromViewer(id, conn, msg));
        const gone = () => {
            // Only this channel's own ask goes: the same person may have asked again on a new one.
            const a = this.asks.get(id);
            if (a && a.conn === conn) { this.asks.delete(id); this._renderAsks(); }
            if (this.grant && this.grant.conn === conn) this.stop('left');
        };
        conn.on('close', gone);
        conn.on('error', gone);
    }

    async _fromViewer(id, conn, msg) {
        if (!msg || typeof msg !== 'object') return;
        if (msg.t === 'ask') {
            const refuse = why => { try { conn.send({ t: 'deny', why }); } catch (e) { /* */ } };
            if (!this.media.mine) return refuse('noshare');
            // Only a whole screen: the picture must be the place the clicks land. A browser
            // that does not say what is shared (Firefox) leaves it to the person: see _renderAsks.
            if (this.media.mine.surface && this.media.mine.surface !== 'monitor') {
                this.media.app.toast(this.media._name(id) + ' wants to control your screen. Stop sharing and share your whole screen to allow that.');
                return refuse('notscreen');
            }
            if (this.helper.present) await this.helper.health();
            if (!this.helper.canControl && !this.helper.canAllow) {
                this.need = this.media._name(id);
                this._renderAsks();
                return refuse('nohelper');
            }
            if (!this.media.mine) return refuse('noshare');
            if (this.grant) return refuse('busy');
            this.asks.set(id, { conn, keys: msg.keys === true });
            this._renderAsks();
            return;
        }
        if (msg.t === 'bye') { if (this.grant && this.grant.conn === conn) this.stop('bye'); return; }
        if (msg.t === 'in') {
            const g = this.grant;
            if (!g || g.conn !== conn || !Array.isArray(msg.ev)) return;
            const evs = msg.ev.slice(0, MAX_BATCH).map(e => cleanEvent(e, g.keys)).filter(Boolean);
            if (!evs.length) return;
            // One batch at a time, in order: a button-up must never overtake its button-down.
            this._inQ = (this._inQ || Promise.resolve()).then(async () => {
                if (this.grant !== g) return;
                try {
                    const r = await this.helper.input(evs);
                    if (r && r.paused && !g.pausedSaid) { g.pausedSaid = true; try { conn.send({ t: 'paused' }); } catch (e) { /* */ } setTimeout(() => { g.pausedSaid = false; }, 3000); }
                } catch (e) {
                    if (e.status === 409 || e.status === 403) this.stop('helper');
                }
            });
        }
    }

    /**
     * Sharer says yes (keys = mouse and keyboard) or no to someone who asked.
     * `screen` is set when the sharer picked which of several same-size screens.
     */
    async answer(id, yes, keys, screen) {
        const a = this.asks.get(id);
        if (!a || a.busy) return;
        const deny = why => { try { a.conn.send({ t: 'deny', why }); } catch (e) { /* */ } };
        if (!yes) { this.asks.delete(id); this._renderAsks(); deny('no'); return; }
        if (this.grant || !this.media.mine) { this.asks.delete(id); this._renderAsks(); deny(this.grant ? 'busy' : 'noshare'); return; }
        a.busy = true;
        if (!this.helper.canControl) {
            // First time since the helper started: it asks as well, in its own window.
            this._renderAsks();
            try { await this.helper.allowControl(); } catch (e) {
                this.asks.delete(id);
                this._renderAsks();
                deny(e.status === 403 ? 'no' : 'blocked');
                if (e.status !== 403) this.media.app.toast(String(e.message || e).slice(0, 200));
                return;
            }
            if (this.asks.get(id) !== a) return;      // they gave up while the question was open
        }
        try {
            if (!Number.isInteger(screen)) {
                const v = this.media.mine.stream.getVideoTracks()[0];
                const st = v && v.getSettings ? v.getSettings() : {};
                const all = await this.helper.screens();
                let cands = screenCandidates(all, st.width | 0, st.height | 0);
                // No match by size: with one screen it can only be that one; with more, ask.
                if (!cands.length) cands = all;
                if (!cands.length) { this.asks.delete(id); this._renderAsks(); deny('screen'); this.media.app.toast('SoupJam could not tell which screen you are sharing.'); return; }
                if (cands.length > 1) {
                    // Two screens of the same size: the sharer says which one the picture shows.
                    a.busy = false;
                    a.choose = { keys: !!keys, screens: cands };
                    this._renderAsks();
                    return;
                }
                screen = cands[0].index;
            }
            if (keys) await this.helper.keys();
            // Things can change during those calls: check again before arming.
            if (this.grant || !this.media.mine || this.asks.get(id) !== a) { this.asks.delete(id); this._renderAsks(); deny(this.grant ? 'busy' : 'noshare'); return; }
            await this.helper.arm(screen, keys);
        } catch (e) {
            this.asks.delete(id);
            this._renderAsks();
            deny('nohelper');
            this.media.app.toast('The helper refused: ' + String(e.message || e).slice(0, 120));
            return;
        }
        this.asks.delete(id);
        this._renderAsks();
        // The share or the asker can go away while the helper was answering.
        if (this.grant || !this.media.mine || !a.conn.open) {
            if (!this.grant) this.helper.disarm().catch(() => { /* it disarms by itself after 3 s */ });
            deny(this.grant ? 'busy' : 'noshare');
            return;
        }
        const g = { id, conn: a.conn, keys: !!keys, screen };
        // The heartbeat: while this page keeps calling, the helper stays armed.
        g.timer = setInterval(() => { this.helper.arm(screen, g.keys).catch(() => this.stop('helper')); }, 1000);
        this.grant = g;
        try { a.conn.send({ t: 'grant', keys: g.keys }); } catch (e) { /* */ }
        this._renderBanner();
    }

    /** Ends control now (sharer side), for any reason. */
    stop(why) {
        const g = this.grant;
        for (const [, a] of this.asks) { try { a.conn.send({ t: 'deny', why: 'no' }); } catch (e) { /* */ } }
        this.asks.clear();
        this._renderAsks();
        if (!g) return;
        this.grant = null;
        clearInterval(g.timer);
        this.helper.disarm().catch(() => { /* it disarms by itself after 3 s */ });
        if (why !== 'left' && why !== 'bye') { try { g.conn.send({ t: 'revoke' }); } catch (e) { /* */ } }
        setTimeout(() => { try { g.conn.close(); } catch (e) { /* */ } }, 300);
        this.media.app.toast(this.media._name(g.id) + ' no longer controls your screen');
        this._renderBanner();
    }

    _renderAsks() {
        const box = $('#ctl-asks');
        if (!box) return;
        box.textContent = '';
        if (this.need) {
            const done = () => { this.need = ''; this._renderAsks(); };
            box.append(el('div', { class: 'knock ctl-ask', role: 'alertdialog', 'aria-label': 'Control needs the SoupJam helper' }, [
                el('p', {}, [el('b', { text: this.need }), document.createTextNode(' asks to control your screen. That needs ' + (this.helper.present ? 'the newest SoupJam helper' : 'SoupJam opened through the SoupJam helper') + ' on this computer.')]),
                el('div', { class: 'knock-btns' }, [
                    el('button', { class: 'small', type: 'button', text: 'Get the helper', onclick: () => { done(); if (this.media.app.getHelper) this.media.app.getHelper(); } }),
                    el('button', { class: 'small', type: 'button', text: 'Not now', onclick: done }),
                ]),
            ]));
        }
        for (const [id, a] of this.asks) {
            const name = this.media._name(id);
            if (a.busy) {
                box.append(el('div', { class: 'knock ctl-ask', role: 'status' }, [
                    el('p', { text: 'The SoupJam helper opened a window to ask if this is allowed. Answer it there to let ' + name + ' in.' }),
                ]));
                continue;
            }
            if (a.choose) {
                box.append(el('div', { class: 'knock ctl-ask', role: 'alertdialog', 'aria-label': 'Which screen are you sharing?' }, [
                    el('p', { text: 'Which screen are you sharing with ' + name + '? Their clicks land on the one you pick.' }),
                    el('div', { class: 'knock-btns' }, [
                        ...a.choose.screens.map(sc => el('button', { class: 'small', type: 'button', text: 'Screen ' + (sc.index + 1) + (sc.primary ? ' (main)' : sc.x < 0 ? ' (left)' : sc.x > 0 ? ' (right)' : ''), onclick: () => this.answer(id, true, a.choose.keys, sc.index) })),
                        el('button', { class: 'small', type: 'button', text: 'No', onclick: () => this.answer(id, false) }),
                    ]),
                ]));
                continue;
            }
            box.append(el('div', { class: 'knock ctl-ask', role: 'alertdialog', 'aria-label': name + ' asks to control your screen' }, [
                el('p', {}, [el('b', { text: name }), document.createTextNode(' asks to control your screen. They could click ' + (a.keys ? 'and type ' : '') + 'anywhere on it.' + (this.media.mine && !this.media.mine.surface ? ' Say yes only if you are sharing a whole screen, not one window.' : ''))]),
                el('div', { class: 'knock-btns' }, [
                    el('button', { class: 'small', type: 'button', text: 'Mouse only', onclick: () => this.answer(id, true, false) }),
                    a.keys ? el('button', { class: 'small', type: 'button', text: 'Mouse and keyboard', onclick: () => this.answer(id, true, true) }) : null,
                    el('button', { class: 'small', type: 'button', text: 'No', onclick: () => this.answer(id, false) }),
                ]),
            ]));
        }
        box.hidden = !this.asks.size && !this.need;
    }

    _renderBanner() {
        const b = $('#ctl-banner');
        if (!b) return;
        b.textContent = '';
        const g = this.grant;
        b.hidden = !g;
        if (!g) return;
        b.append(
            el('span', { text: '● ' + this.media._name(g.id) + ' is controlling your screen' + (g.keys ? ' (mouse and keyboard)' : ' (mouse only)') + '.' }),
            el('button', { class: 'small danger', type: 'button', text: 'Stop', onclick: () => this.stop('host') }),
        );
    }
}
