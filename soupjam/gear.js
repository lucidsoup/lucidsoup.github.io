/* The sound of MIDI device tracks, live for everyone.

   A synth or drum machine on somebody's desk makes its sound outside the computer. It
   comes back in on an audio input (many devices bring their own over USB). Each device
   track says which input that is, and "Send live" lets the whole room hear it as it
   plays. Tracks that share an input share one strip in the mixer (desk.js).

   Live sound arrives a moment late, like all live sound here. A recording of the loop is
   still the way to get it in time. Nothing is ever sent before the person asks for it,
   and never from an input that nobody chose: it could be the microphone in the room. */

const KEY = 'soupjam.gear.v1';
const COMMON = /^(midi|audio|usb|port|device|input|output|line|in|out|class|compliant|interface|digital|analog|stereo|elektron|arturia|roland|akai|korg|novation|yamaha|behringer|moog|teenage|engineering|native|instruments)$/;
const words = s => String(s || '').toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length > 2 && !COMMON.test(w) && !/^\d{1,3}$/.test(w));

/** The audio input that belongs to a MIDI port, by its name: [{ deviceId, label }] -> one of them, or null. */
export function guess(port, inputs) {
    const mine = words(port);
    const hits = inputs.filter(d => words(d.label).some(w => mine.includes(w)));
    return hits.length === 1 ? hits[0] : null;
}

export class Gear {
    /**
     * h: desk, inputs (the live list of inputs; ours are added to it), make(key) -> AudioIn, open(dev, entry) -> did it open,
     *    port(trackId) -> MIDI port, name(trackId) -> track name or '' when it is gone, devices() -> audio inputs,
     *    allow() (asks for the permission that shows their names), start(label) -> are we sending, stop(), toast(text), changed()
     */
    constructor(h, store = localStorage) {
        this.h = h;
        this.store = store;
        this.n = 0;
        try { this.kept = JSON.parse(store.getItem(KEY)) || {}; } catch (e) { this.kept = {}; }
    }

    get mine() { return this.h.inputs.filter(i => i.gear); }
    of(id) { return this.mine.find(e => e.tracks.has(id)) || null; }
    sending(e) { return !!this.h.desk.strips.get(e.key)?.set.b; }
    isLive(id) { const e = this.of(id); return !!e && this.sending(e); }
    level(id) { const e = this.of(id); return e ? e.inp.level() : 0; }

    /** The input a track's sound comes in on: a device id ('' is the computer's own choice), or null when nobody said. */
    async choice(id) {
        const k = this.kept[this.h.port(id)], all = await this.h.devices();
        if (k && typeof k.dev === 'string') {
            // The same input can come back under a new id.
            const d = !k.dev ? { deviceId: '' } : all.find(d => d.deviceId === k.dev) || all.find(d => d.label && d.label === k.label);
            if (d) return d.deviceId;
        }
        const d = guess(this.h.port(id), all);
        return d ? d.deviceId : null;
    }

    async choose(id, dev) {
        const port = this.h.port(id), d = (await this.h.devices()).find(d => d.deviceId === dev);
        if (port) {
            delete this.kept[port];
            this.kept[port] = { dev, label: d ? d.label : '' };
            for (const k of Object.keys(this.kept).slice(0, -30)) delete this.kept[k];
            try { this.store.setItem(KEY, JSON.stringify(this.kept)); } catch (e) { /* storage full */ }
        }
        const e = this.of(id);
        if (!e || e.dev === dev) return;
        const on = this.sending(e);
        this.leave(id);
        if (on) await this.live(id, true);
    }

    /** The open input with this device id, made when there is none. Null when it does not open. */
    async open(id, dev) {
        const { desk, inputs } = this.h;
        let e = this.mine.find(x => x.dev === dev);
        if (e) { e.tracks.add(id); if (e.ready) await e.ready; return e.gone ? null : e; }
        const key = 'gear:' + ++this.n, label = ((await this.h.devices()).find(d => d.deviceId === dev) || {}).label || 'default';
        e = this.mine.find(x => x.dev === dev);                 // two at once
        if (e) { e.tracks.add(id); if (e.ready) await e.ready; return e.gone ? null : e; }
        e = { key, dev, gear: true, held: 1, tracks: new Set([id]), inp: this.h.make('soupjam.input.gear:' + label), pick: v => this.pick(e, v) };
        inputs.push(e);
        desk.strip(key, { name: this.h.name(id) || 'Device', kind: 'in', save: 'gear:' + label });
        e.ready = this.h.open(dev, e);
        const ok = await e.ready;
        e.ready = null;
        e.held--;
        if (!ok) { this.drop(e); return null; }
        e.inp.onChange = () => { if (!e.inp.live && !e.gone) { this.h.toast((e.inp.label || 'That input') + ' is gone, so its sound stopped.'); this.drop(e); this.h.changed(); } };
        this.rename();
        return e;
    }

    /** Send live, on or off. → is it live now? */
    async live(id, on) {
        const { desk } = this.h;
        if (!on) { this.leave(id); this.h.changed(); return false; }
        let dev = await this.choice(id);
        if (dev === null && !(await this.h.devices()).some(d => d.label)) { await this.h.allow(); dev = await this.choice(id); }
        if (dev === null) { this.h.toast('First choose where its sound comes in.'); this.h.changed(); return false; }
        const e = await this.open(id, dev);
        if (!e) { this.h.changed(); return false; }
        e.held++;
        const ok = this.h.start(e.inp.label);
        if (ok) desk.set(e.key, 'b', true);
        e.held--;
        if (!ok) this.leave(id);
        // The same input under Audio in would come twice.
        else for (const x of this.h.inputs) if (!x.gear && x.inp.live && x.inp.settings.device === dev && desk.strips.get(x.key)?.set.b) desk.set(x.key, 'b', false);
        this.h.changed();
        return ok;
    }

    /** The mixer strip got another input. */
    async pick(e, v) {
        const ids = [...e.tracks];
        if (!v) { for (const id of ids) this.leave(id); this.h.changed(); return; }
        for (const id of ids) await this.choose(id, v === '*' ? '' : v);
        this.h.changed();
    }

    leave(id) {
        const e = this.of(id);
        if (!e) return;
        e.tracks.delete(id);
        if (!e.tracks.size && !e.held) this.drop(e); else this.rename();
    }

    drop(e) {
        if (e.gone) return;
        e.gone = true;
        const at = this.h.inputs.indexOf(e);
        if (at >= 0) this.h.inputs.splice(at, 1);
        e.inp.dispose();
        this.h.desk.drop(e.key);
        this.h.stop();
    }

    /** Somebody records from it: it stays open until let go. */
    hold(e) { e.held++; return () => { e.held--; if (!e.held && !this.sending(e)) this.drop(e); }; }

    /** Tracks that are gone, and, when nothing goes to the room any more, inputs that nobody listens to. */
    tidy(quiet) {
        for (const e of this.mine) {
            for (const id of e.tracks) if (!this.h.name(id) || !this.h.port(id)) e.tracks.delete(id);
            const s = this.h.desk.strips.get(e.key);
            if (!e.held && (!e.tracks.size || (quiet && !(s && s.set.a1)))) this.drop(e);
        }
        this.rename();
    }

    rename() {
        for (const e of this.mine) { const s = this.h.desk.strips.get(e.key), n = [...e.tracks].map(id => this.h.name(id)).filter(Boolean).join(' + '); if (s && n) s.name = n; }
    }
}
