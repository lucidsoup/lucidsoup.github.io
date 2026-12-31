// juce_web, the audio side: a ring buffer between the plug-in (in the worker) and the speakers.
// It sends the worker its input, 512 frames at a time, and asks for that much sound back; the
// worker's answer fills the ring, and the ring plays. Nothing here touches the plug-in itself.
const CHUNK = 512, TARGET = 4096, RING = 32768;
class JuceRing extends AudioWorkletProcessor {
  constructor() {
    super();
    this.L = new Float32Array(RING); this.R = new Float32Array(RING);
    this.read = 0; this.filled = 0; this.asked = 0;
    this.inL = new Float32Array(CHUNK); this.inR = new Float32Array(CHUNK); this.inN = 0;
    this.worker = null;
    this.port.onmessage = (e) => {
      if (e.data.type === "port") { this.worker = e.data.port; this.worker.onmessage = (m) => this.take(m.data); }
    };
  }
  take(m) {
    if (m.type !== "audio") return;
    const n = m.n, f = m.data;
    this.asked = Math.max(0, this.asked - n);
    for (let i = 0; i < n; i++) {
      if (this.filled >= RING) break;
      const w = (this.read + this.filled) % RING;
      this.L[w] = f[i]; this.R[w] = f[n + i];
      this.filled++;
    }
  }
  ask() {
    if (!this.worker) return;
    // keep TARGET frames ready (counting what was asked for and has not come back)
    while (this.filled + this.asked < TARGET) {
      const input = new Float32Array(2 * CHUNK);
      if (this.inN >= CHUNK) { input.set(this.inL, 0); input.set(this.inR, CHUNK); this.inN = 0; }
      else if (this.filled + this.asked >= TARGET / 2) break;   // wait for the input to fill
      // (running low: ask with silence, rather than let the sound stop)
      this.worker.postMessage({ type: "render", n: CHUNK, input }, [input.buffer]);
      this.asked += CHUNK;
    }
  }
  process(inputs, outputs) {
    const out = outputs[0], n = out[0].length, inp = inputs[0];
    // gather the input (silence where there is none)
    for (let i = 0; i < n; i++) {
      if (this.inN >= CHUNK) break;
      this.inL[this.inN] = inp && inp[0] ? inp[0][i] : 0;
      this.inR[this.inN] = inp && inp[1] ? inp[1][i] : (inp && inp[0] ? inp[0][i] : 0);
      this.inN++;
    }
    this.ask();
    for (let i = 0; i < n; i++) {
      if (this.filled > 0) {
        out[0][i] = this.L[this.read]; if (out[1]) out[1][i] = this.R[this.read];
        this.read = (this.read + 1) % RING; this.filled--;
      } else { out[0][i] = 0; if (out[1]) out[1][i] = 0; }
    }
    return true;
  }
}
registerProcessor("juce-ring", JuceRing);
