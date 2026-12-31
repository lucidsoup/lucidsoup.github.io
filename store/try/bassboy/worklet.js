// BassBoY's own engine in an AudioWorklet. bassboy.wasm is the plug-in's core.rs, bass.rs and
// fx.rs, built from the same sources as the plug-in for sale (crates/bassboy-web in Vst-Library).
// The page sends the wasm, then parameter changes, notes and commands. About 30 times a second
// this sends the face's values back, so the page can draw the head as it sings.
class BassBoy extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ex = null;
    this.a = 0;
    this.queue = [];
    this.tick = 0;
    this.port.onmessage = (e) => this.message(e.data);
  }
  async message(m) {
    if (m.type === "load") {
      const { instance } = await WebAssembly.instantiate(m.wasm, {});
      this.ex = instance.exports;
      this.a = this.ex.bb_audio_new(sampleRate);
      this.faceLen = this.ex.bb_face_len();
      for (const q of this.queue.splice(0)) this.apply(q);
      this.port.postMessage({ type: "ready" });
      return;
    }
    if (!this.ex) { this.queue.push(m); return; }
    this.apply(m);
  }
  text(s) {
    const ex = this.ex, b = new TextEncoder().encode(s), p = ex.bb_alloc(b.length);
    new Uint8Array(ex.memory.buffer, p, b.length).set(b);
    return [p, b.length];
  }
  apply(m) {
    const ex = this.ex, a = this.a;
    switch (m.type) {
      case "p": ex.bb_audio_set(a, m.i, m.v); break;
      case "note": ex.bb_audio_note(a, m.midi, m.velocity, m.on ? 1 : 0); break;
      case "off": ex.bb_audio_all_off(a); break;
      case "tongue": ex.bb_audio_tongue(a, m.v[0], m.v[1], m.v[2]); break;
      case "cmd": {
        const [p, n] = this.text(JSON.stringify(m.cmd));
        ex.bb_audio_command(a, p, n);
        ex.bb_free(p, n);
        break;
      }
    }
  }
  process(_in, outputs) {
    const out = outputs[0];
    if (!this.ex || !out || !out.length) return true;
    const n = out[0].length;
    const p = this.ex.bb_audio_process(this.a, n);
    const f = new Float32Array(this.ex.memory.buffer, p, 2 * n);
    out[0].set(f.subarray(0, n));
    if (out[1]) out[1].set(f.subarray(n, 2 * n));
    if (++this.tick % Math.max(1, Math.round(sampleRate / n / 30)) === 0) {
      const fp = this.ex.bb_audio_face(this.a);
      this.port.postMessage({ type: "face", v: new Float32Array(this.ex.memory.buffer, fp, this.faceLen).slice() });
    }
    return true;
  }
}
registerProcessor("bassboy", BassBoy);
