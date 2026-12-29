// The Gate and Comp knobs of a mixer strip, in one processor without delay.
// Both listen to the louder side, so the stereo picture stands still.
export const gateFloor = g => -70 + 4 * g;                               // dB: below this, gate 1..10 shuts
export const compCurve = c => ({ thr: -3 * c, ratio: 1 + c / 2 });       // comp 1..10

export class Dynamics {
    constructor(rate) {
        const k = s => 1 - Math.exp(-1 / (rate * s));
        this.k = { open: k(0.002), shut: k(0.12), grab: k(0.005), let: k(0.12), fall: k(0.02) };
        this.hold = Math.round(rate * 0.08);
        this.env = 0; this.gate = 1; this.wait = 0; this.cut = 0;
        this.set({ gate: 0, comp: 0 });
    }

    set({ gate, comp }) {
        const { thr, ratio } = compCurve(comp);
        this.on = 10 ** (gateFloor(gate) / 20);
        this.off = this.on * 0.63;                                       // shuts 4 dB lower, so it does not flutter
        this.gated = gate > 0;
        this.thr = thr; this.slope = 1 - 1 / ratio;
        this.up = -thr * this.slope / 2;                                 // gives back half of what a full signal loses
        this.comped = comp > 0;
    }

    run(ins, outs) {
        const n = outs[0].length, k = this.k;
        for (let i = 0; i < n; i++) {
            let p = 0;
            for (const c of ins) p = Math.max(p, Math.abs(c[i]));
            this.env = p > this.env ? p : this.env + (p - this.env) * k.fall;
            if (!this.gated || this.env > this.on) this.wait = this.hold;
            else if (this.env < this.off && this.wait > 0) this.wait--;
            const open = this.wait > 0 ? 1 : 0;
            this.gate += (open - this.gate) * (open > this.gate ? k.open : k.shut);
            const over = this.comped ? Math.max(0, 20 * Math.log10(this.env + 1e-9) - this.thr) * this.slope : 0;
            this.cut += (over - this.cut) * (over > this.cut ? k.grab : k.let);
            const g = this.gate * 10 ** (((this.comped ? this.up : 0) - this.cut) / 20);
            for (let c = 0; c < outs.length; c++) outs[c][i] = (ins[c] || ins[0] || outs[c])[i] * g;
        }
    }
}

registerProcessor('soupjam-dynamics', class extends AudioWorkletProcessor {
    constructor() {
        super();
        this.d = new Dynamics(sampleRate);
        this.live = true;
        this.port.onmessage = e => { if (e.data === 'end') this.live = false; else this.d.set(e.data); };
    }

    process(inputs, outputs) {
        if (inputs[0].length) this.d.run(inputs[0], outputs[0]);
        return this.live;
    }
});
