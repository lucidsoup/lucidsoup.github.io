// Taps the external input inside the audio graph. While capturing, every 128-frame
// block goes to the main thread as mono audio stamped with its AudioContext time, so a
// recording can be cut to land exactly on a bar line (MediaRecorder has no such clock).
class Capture extends AudioWorkletProcessor {
    constructor() {
        super();
        this.on = false;
        this.live = true;
        this.port.onmessage = e => { this.on = e.data === true; if (e.data === 'end') this.live = false; };
    }

    process(inputs) {
        const chans = inputs[0];
        if (this.on && chans && chans.length) {
            const n = chans[0].length, mono = new Float32Array(n), k = 1 / chans.length;
            for (const c of chans) for (let i = 0; i < n; i++) mono[i] += c[i] * k;
            this.port.postMessage({ t: currentFrame / sampleRate, d: mono }, [mono.buffer]);
        }
        return this.live;
    }
}

registerProcessor('soupjam-capture', Capture);
