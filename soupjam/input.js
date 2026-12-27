/* SoupJam external audio input.

   Any input the browser can see (an audio interface, line-in, USB mic or the built-in
   mic) comes in through getUserMedia with every voice-call "enhancement" switched off,
   so instruments arrive clean. From there it can be

     monitored   played live through the master bus (DJ filter, glue comp, volume),
                 on this device only, and
     captured    recorded sample-accurately against the AudioContext clock, which is
                 what lets a recording start exactly on a bar line of the shared loop.

   and, when the person turns it on,
     sent live    to everyone in the room as a WebRTC audio track (media.js), for a
                  friend playing along from another DAW such as Reason.

   A recording is still the tight way to add a part: it lands on the bar line and
   becomes an ordinary shared sample. Live sound arrives a moment late (the
   network), which is fine to jam along to but not to loop. */

const SETTINGS_KEY = 'soupjam.input.v1';
const MAX_SECONDS = 20;

export class AudioIn {
    constructor() {
        this.ctx = null;
        this.stream = null;
        this.src = null;
        this.inLatency = 0;
        this.job = null;            // the capture in progress, if any
        this.onChange = () => {};
        const saved = (() => { try { return JSON.parse(localStorage.getItem(SETTINGS_KEY) || 'null'); } catch (e) { return null; } })() || {};
        this.settings = {
            device: typeof saved.device === 'string' ? saved.device : '',
            gain: Number.isFinite(saved.gain) ? Math.min(2, Math.max(0, saved.gain)) : 1,
            monitor: saved.monitor === 'on' ? 'on' : 'off',
            offset: Number.isFinite(saved.offset) ? Math.min(250, Math.max(-100, Math.round(saved.offset))) : 0,
        };
    }

    get live() { return !!this.stream; }

    /** The input as a stereo stream for the room, or null while the input is off. */
    get sendStream() { return this.stream && this.send ? this.send.stream : null; }

    save() { try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings)); } catch (e) { /* storage full */ } }

    /** Input devices. Labels only appear once the person has allowed audio input. */
    async devices() {
        if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return [];
        const all = await navigator.mediaDevices.enumerateDevices();
        return all.filter(d => d.kind === 'audioinput' && d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications');
    }

    /** Builds the input graph once: gain → meter, gain → monitor → bus, gain → capture tap. */
    async _graph(ctx, bus) {
        if (this.ctx === ctx) return;
        if (!ctx.audioWorklet) throw new Error('This browser cannot record audio input');
        await ctx.audioWorklet.addModule('./capture-worklet.js?v=1');
        this.ctx = ctx;
        this.gain = ctx.createGain();
        this.mon = ctx.createGain();
        this.meter = ctx.createAnalyser();
        this.meter.fftSize = 512;
        this.cap = new AudioWorkletNode(ctx, 'soupjam-capture', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
        // The live send: the input after Gain, in stereo, as a MediaStream for WebRTC.
        this.send = ctx.createMediaStreamDestination();
        this.send.channelCount = 2;
        this.gain.connect(this.send);
        const sink = ctx.createGain();
        sink.gain.value = 0;                       // keeps the tap running without being heard
        this.gain.connect(this.meter);
        this.gain.connect(this.mon).connect(bus);
        this.gain.connect(this.cap).connect(sink).connect(ctx.destination);
        this.cap.port.onmessage = e => this._block(e.data);
        this.apply();
    }

    /** Opens the chosen device ('' = system default). Throws if the browser refuses. */
    async open(ctx, bus, device = this.settings.device) {
        await this._graph(ctx, bus);
        const audio = { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: { ideal: 2 } };
        if (device) audio.deviceId = { exact: device };
        const stream = await navigator.mediaDevices.getUserMedia({ audio });
        this.close();
        this.stream = stream;
        const track = stream.getAudioTracks()[0];
        const st = track && track.getSettings ? track.getSettings() : {};
        this.inLatency = Number.isFinite(st.latency) ? st.latency : 0;
        this.settings.device = device;
        this.save();
        this.label = track ? track.label : '';
        if (track) track.addEventListener('ended', () => { this.close(); this.onChange(); });
        this.src = ctx.createMediaStreamSource(stream);
        this.src.connect(this.gain);
        this.onChange();
    }

    close() {
        this.cancel();
        if (this.src) { try { this.src.disconnect(); } catch (e) { /* gone */ } this.src = null; }
        if (this.stream) { this.stream.getTracks().forEach(t => t.stop()); this.stream = null; }
    }

    apply() {
        if (!this.ctx) return;
        const now = this.ctx.currentTime, s = this.settings;
        this.gain.gain.setTargetAtTime(s.gain * s.gain, now, 0.02);
        this.mon.gain.setTargetAtTime(s.monitor === 'on' ? 1 : 0, now, 0.02);
    }

    set(key, v) {
        this.settings[key] = v;
        this.save();
        this.apply();
    }

    level() {
        if (!this.stream || !this.meter) return 0;
        const a = this._buf || (this._buf = new Float32Array(512));
        this.meter.getFloatTimeDomainData(a);
        let pk = 0;
        for (let i = 0; i < a.length; i++) pk = Math.max(pk, Math.abs(a[i]));
        return pk;
    }

    /**
     * Records the input between AudioContext times `from` and `to` (`to` may be
     * Infinity: then stop() ends it; 20 s is the cap either way). The window is moved
     * later by the round-trip latency — what you play along to left the speakers
     * late, and your playing reaches the graph late — so the take lines up with the
     * beat you heard. Resolves to a mono AudioBuffer, null if cancelled, or 'silent'.
     */
    capture(from, to) {
        this.cancel();
        const ctx = this.ctx, sr = ctx.sampleRate;
        const out = ctx.outputLatency || ctx.baseLatency || 0;
        const shift = out + this.inLatency + this.settings.offset / 1000;
        const start = from + shift;
        const end = Math.min(to, from + MAX_SECONDS) + shift;
        return new Promise(resolve => {
            this.job = { start, end, sr, data: new Float32Array(Math.ceil((end - start) * sr) || Math.ceil(MAX_SECONDS * sr)), got: 0, resolve };
            this.cap.port.postMessage(true);
        });
    }

    /** Ends the current capture now and keeps what was recorded. */
    stop() {
        const j = this.job;
        if (!j) return;
        j.end = Math.min(j.end, this.ctx.currentTime + (this.ctx.outputLatency || this.ctx.baseLatency || 0) + this.inLatency);
        this._finish(j.got > 0);
    }

    /** Drops the current capture. */
    cancel() {
        if (this.job) this._finish(false);
    }

    get capturing() { return !!this.job; }

    _block({ t, d }) {
        const j = this.job;
        if (!j) return;
        const first = Math.round((t - j.start) * j.sr);
        for (let i = 0; i < d.length; i++) {
            const k = first + i;
            if (k >= 0 && k < j.data.length) { j.data[k] = d[i]; if (k + 1 > j.got) j.got = k + 1; }
        }
        if (t + d.length / j.sr >= j.end) this._finish(true);
    }

    _finish(keep) {
        const j = this.job;
        this.job = null;
        if (this.cap) this.cap.port.postMessage(false);
        if (!keep) return j.resolve(null);
        const len = Math.max(1, Math.min(j.data.length, Math.round((j.end - j.start) * j.sr), j.got || 1));
        let peak = 0;
        for (let i = 0; i < len; i++) peak = Math.max(peak, Math.abs(j.data[i]));
        if (peak < 0.003) return j.resolve('silent');   // nothing came in
        const buf = this.ctx.createBuffer(1, len, j.sr);
        buf.getChannelData(0).set(j.data.subarray(0, len));
        j.resolve(buf);
    }
}
