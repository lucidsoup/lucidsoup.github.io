/* "Always let in": people a host trusts come in without asking, on this and every later jam.

   The host's SoupJam gives that person's SoupJam a pass: a secret made for the two of them.
   To come in they prove that they have it (see net.js); it is never sent again. Each side
   keeps its own list on its own device. Taking somebody off the list ends their pass. */

const KEY = 'soupjam.passes.v1', RE = /^[a-f0-9]{32}$/, MOST = 50;
const fresh = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), x => x.toString(16).padStart(2, '0')).join('');

export class Passes {
    /** store: something like localStorage */
    constructor(store = localStorage) { this.store = store; }

    _read() {
        let v = null;
        try { v = JSON.parse(this.store.getItem(KEY)); } catch (e) { /* nothing kept */ }
        const list = l => (Array.isArray(l) ? l : []).filter(p => p && RE.test(p.home || p.pass) && RE.test(p.pass) && typeof p.name === 'string').slice(-MOST);
        return { home: v && RE.test(v.home) ? v.home : '', given: list(v && v.given), got: list(v && v.got).filter(p => RE.test(p.home)) };
    }
    _write(v) { try { this.store.setItem(KEY, JSON.stringify(v)); return true; } catch (e) { return false; } }

    /** As a host: who always comes in, [{ pass, name }], and what our SoupJam is known by. */
    get given() { return this._read().given; }
    get home() { return this._read().home; }
    /** → a new pass for this person, or '' when it could not be kept. */
    give(name) {
        const v = this._read(), pass = fresh();
        v.home ||= fresh();
        v.given = [...v.given, { pass, name }].slice(-MOST);
        return this._write(v) ? pass : '';
    }
    end(pass) { const v = this._read(); v.given = v.given.filter(p => p.pass !== pass); this._write(v); }

    /** As a guest: the passes we were given, [{ home, pass, name }], one for each host. */
    get got() { return this._read().got; }
    keep(home, pass, name) {
        if (!RE.test(home) || !RE.test(pass)) return false;
        const v = this._read();
        v.got = [...v.got.filter(p => p.home !== home), { home, pass, name }].slice(-MOST);
        return this._write(v);
    }
}
