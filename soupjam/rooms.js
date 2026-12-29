/* SoupJam's list of active rooms, without a server of ours.

   A host who chose "Show in active rooms" also takes one of SLOTS well-known ids
   on the PeerJS broker. Whoever looks at the list knocks on all of them and each
   host that is there answers with its room's name, its own name, how many people
   are in and whether there is a password. Nothing is stored anywhere: when the
   host leaves, the id is free and the room is off the list.

   Anybody can take such an id, so an answer is only text to show (cleaned), never
   something to trust. Getting in is still between the visitor and the host. */

import { cleanText } from './state.js?v=4';
import { loadPeer, listIce, validCode } from './net.js?v=11';

const PREFIX = 'soupjam-open-';
export const SLOTS = 12;
const LOOK_MS = 9000;
const MAX_CALLERS = 30;

export function cleanRoom(m) {
    if (!m || typeof m !== 'object' || m.type !== 'room' || !validCode(m.code)) return null;
    const people = Math.round(Number(m.people));
    return {
        code: m.code, title: cleanText(m.title, 40) || 'Jam', host: cleanText(m.host, 20) || 'Guest',
        people: people >= 1 && people <= 16 ? people : 1, locked: m.locked === true,
    };
}

/** Host side: keeps this room on the list while on. */
export class Listing {
    /** @param room () => { code, title, host, people, locked }
     *  @param onState 'on' | 'full' | 'off' */
    constructor(room, onState = () => {}) { this.room = room; this.onState = onState; this.on = false; this.peer = null; this.run = 0; }

    set(on) {
        if (on === this.on) return;
        this.on = on;
        this.stop();
        if (on) this._start(++this.run);
    }

    stop() {
        this.run++;
        clearTimeout(this.timer);
        const p = this.peer;
        this.peer = null;
        if (p) { try { p.destroy(); } catch (e) { /* */ } }
        this.onState('off');
    }

    async _start(run) {
        let Peer;
        try { Peer = await loadPeer(); } catch (e) { return this._later(run, 20000); }
        const first = Math.floor(Math.random() * SLOTS);
        for (let i = 0; i < SLOTS; i++) {
            if (run !== this.run) return;
            const got = await this._take(Peer, PREFIX + (first + i) % SLOTS, run);
            if (got === 'ok') return;
            if (got !== 'taken') return this._later(run, 20000);
        }
        if (run !== this.run) return;
        this.onState('full');
        this._later(run, 60000);
    }

    _later(run, ms) { if (run === this.run) this.timer = setTimeout(() => { if (run === this.run) this._start(run); }, ms); }

    _take(Peer, id, run) {
        return new Promise(done => {
            const peer = new Peer(id, { debug: 0, config: listIce() });
            let open = false;
            const fail = why => { clearTimeout(timer); try { peer.destroy(); } catch (e) { /* */ } done(why); };
            const timer = setTimeout(() => fail('timeout'), 10000);
            peer.on('open', () => {
                if (run !== this.run) return fail('stopped');
                if (open) return;               // back after the broker dropped us
                open = true;
                clearTimeout(timer);
                this.peer = peer;
                this.onState('on');
                done('ok');
            });
            peer.on('error', e => {
                if (!open) return fail(e && e.type === 'unavailable-id' ? 'taken' : 'error');
                if (e && e.type === 'unavailable-id' && this.peer === peer) again();
            });
            const again = () => { this.peer = null; try { peer.destroy(); } catch (e) { /* */ } this._later(run, 1000); };
            peer.on('disconnected', () => { if (open) setTimeout(() => {
                if (this.peer !== peer || peer.destroyed || !peer.disconnected) return;
                try { peer.reconnect(); } catch (e) { again(); }
            }, 2000); });
            let callers = 0;
            peer.on('connection', conn => {
                if (callers >= MAX_CALLERS) { conn.on('open', () => conn.close()); return; }
                callers++;
                let here = true;
                const gone = () => { if (here) { here = false; callers--; } };
                conn.on('close', gone);
                conn.on('error', gone);
                conn.on('open', () => { try { conn.send({ type: 'room', ...this.room() }); } catch (e) { /* */ } });
                setTimeout(() => { gone(); try { conn.close(); } catch (e) { /* */ } }, 5000);
            });
        });
    }
}

/** Visitor side: calls onRoom(room) for each room as it answers; resolves with them all.
 *  stop() on the returned promise ends it early. */
export function findRooms(onRoom = () => {}) {
    const found = new Map();
    let end, peer = null, over = false;
    const all = new Promise((resolve, reject) => {
        end = err => {
            if (over) return;
            over = true;
            clearTimeout(timer);
            if (peer) { try { peer.destroy(); } catch (e) { /* */ } }
            if (err) reject(err); else resolve([...found.values()]);
        };
        let timer = setTimeout(() => end(new Error('broker')), LOOK_MS);
        loadPeer().then(Peer => {
            if (over) return;
            peer = new Peer({ debug: 0, config: listIce() });
            let left = SLOTS, open = false;
            const settle = () => { if (--left <= 0) end(); };
            peer.on('open', () => {
                if (open || over) return;
                open = true;
                clearTimeout(timer);
                timer = setTimeout(() => end(), LOOK_MS);
                for (let i = 0; i < SLOTS; i++) {
                    const conn = peer.connect(PREFIX + i, { reliable: true });
                    let answered = false;
                    conn.on('data', m => {
                        if (answered || over) return;
                        answered = true;
                        const r = cleanRoom(m);
                        if (r && !found.has(r.code)) { found.set(r.code, r); onRoom(r); }
                        setTimeout(() => { try { conn.close(); } catch (e) { /* */ } }, 0);
                        settle();
                    });
                }
            });
            peer.on('error', e => {
                if (e && e.type === 'peer-unavailable') settle();     // nobody at that id
                else if (!open) end(new Error('broker'));
            });
        }, end);
    });
    all.stop = () => end();
    return all;
}
