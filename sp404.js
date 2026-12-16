(function () {
    'use strict';

    // =====================================================================
    // Target formats
    //
    // SP-404SX / SP-404A
    //   Samples: ROLAND/SP-404SX/SMPL/<bank><7 digits>.WAV — A0000001.WAV is
    //   bank A pad 1, B0000003.WAV is bank B pad 3. Ten banks A-J, 12 pads
    //   each, 120 in all. 44.1kHz 16-bit.
    //   Pad assignments live in PAD_INFO.BIN beside them: 120 records of 32
    //   bytes, big-endian, in pad order A1..J12.
    //   Roland's own converter starts the audio at byte 512 of the WAV and
    //   points PAD_INFO.BIN there, so we lay the file out the same way.
    //
    // SP-404MKII
    //   Drop files in IMPORT/ at the card root and import them from the unit.
    //   48kHz 16-bit. Filenames are free, and the unit shows them, so the
    //   originals are kept.
    // =====================================================================
    var SX = {
        rate: 44100, banks: 'ABCDEFGHIJ', padsPerBank: 12,
        get slots() { return this.banks.length * this.padsPerBank; }
    };
    var MK2 = { rate: 48000 };
    var PAD_RECORD = 32;
    var SX_DATA_OFFSET = 512;

    // ---------------------------------------------------------------------
    // ZIP writer — store only, no compression.
    // 16-bit PCM barely compresses, so deflate would cost CPU for a percent
    // or two, and storing keeps this dependency-free.
    // ---------------------------------------------------------------------
    var CRC_TABLE = (function () {
        var t = new Uint32Array(256);
        for (var n = 0; n < 256; n++) {
            var c = n;
            for (var k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
            t[n] = c >>> 0;
        }
        return t;
    })();

    function crc32(bytes) {
        var c = 0xFFFFFFFF;
        for (var i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
        return (c ^ 0xFFFFFFFF) >>> 0;
    }

    function dosDateTime(d) {
        return {
            time: ((d.getHours() & 31) << 11) | ((d.getMinutes() & 63) << 5) | ((d.getSeconds() / 2) & 31),
            date: (((d.getFullYear() - 1980) & 127) << 9) | (((d.getMonth() + 1) & 15) << 5) | (d.getDate() & 31)
        };
    }

    function buildZip(entries) {
        var stamp = dosDateTime(new Date());
        var enc = new TextEncoder();
        var locals = [], centrals = [], offset = 0;

        entries.forEach(function (e) {
            var nameBytes = enc.encode(e.name);
            var data = e.data;
            var crc = crc32(data);

            var local = new Uint8Array(30 + nameBytes.length);
            var lv = new DataView(local.buffer);
            lv.setUint32(0, 0x04034b50, true);     // local file header
            lv.setUint16(4, 20, true);             // version needed
            lv.setUint16(6, 0, true);              // flags
            lv.setUint16(8, 0, true);              // method 0 = stored
            lv.setUint16(10, stamp.time, true);
            lv.setUint16(12, stamp.date, true);
            lv.setUint32(14, crc, true);
            lv.setUint32(18, data.length, true);   // compressed size
            lv.setUint32(22, data.length, true);   // uncompressed size
            lv.setUint16(26, nameBytes.length, true);
            lv.setUint16(28, 0, true);             // extra length
            local.set(nameBytes, 30);

            var central = new Uint8Array(46 + nameBytes.length);
            var cv = new DataView(central.buffer);
            cv.setUint32(0, 0x02014b50, true);     // central directory header
            cv.setUint16(4, 20, true);             // version made by
            cv.setUint16(6, 20, true);             // version needed
            cv.setUint16(8, 0, true);
            cv.setUint16(10, 0, true);
            cv.setUint16(12, stamp.time, true);
            cv.setUint16(14, stamp.date, true);
            cv.setUint32(16, crc, true);
            cv.setUint32(20, data.length, true);
            cv.setUint32(24, data.length, true);
            cv.setUint16(28, nameBytes.length, true);
            cv.setUint16(30, 0, true);             // extra
            cv.setUint16(32, 0, true);             // comment
            cv.setUint16(34, 0, true);             // disk number
            cv.setUint16(36, 0, true);             // internal attrs
            cv.setUint32(38, 0, true);             // external attrs
            cv.setUint32(42, offset, true);        // offset of local header
            central.set(nameBytes, 46);

            locals.push(local, data);
            centrals.push(central);
            offset += local.length + data.length;
        });

        var centralSize = centrals.reduce(function (n, c) { return n + c.length; }, 0);
        var end = new Uint8Array(22);
        var ev = new DataView(end.buffer);
        ev.setUint32(0, 0x06054b50, true);         // end of central directory
        ev.setUint16(8, entries.length, true);
        ev.setUint16(10, entries.length, true);
        ev.setUint32(12, centralSize, true);
        ev.setUint32(16, offset, true);

        return new Blob(locals.concat(centrals, [end]), { type: 'application/zip' });
    }

    // ---------------------------------------------------------------------
    // WAV encoding, 16-bit PCM
    // ---------------------------------------------------------------------
    function writeTag(view, offset, tag) {
        for (var i = 0; i < tag.length; i++) view.setUint8(offset + i, tag.charCodeAt(i));
    }

    // Interleave and convert float samples to signed 16-bit.
    function toPCM16(channels, length) {
        var out = new Int16Array(length * channels.length);
        var w = 0;
        for (var i = 0; i < length; i++) {
            for (var c = 0; c < channels.length; c++) {
                var s = channels[c][i];
                if (s > 1) s = 1; else if (s < -1) s = -1;
                // Asymmetric scaling: +1.0 must land on 32767, not wrap to -32768.
                out[w++] = s < 0 ? s * 0x8000 : s * 0x7FFF;
            }
        }
        return out;
    }

    /**
     * SX layout: RIFF / fmt / RLND / data, with the audio starting at byte 512
     * exactly as Roland's own converter writes it, so the offsets we put in
     * PAD_INFO.BIN describe the file truthfully.
     * padIndex is the pad's position in A1..J12 order.
     */
    function encodeWavSX(channels, length, rate, padIndex) {
        var nch = channels.length;
        var pcm = toPCM16(channels, length);
        var dataBytes = pcm.length * 2;

        // Everything before the audio is fixed at 512 bytes: 44 bytes of RIFF +
        // fmt + the RLND header and its 8-byte chunk header, then 8 bytes of
        // 'data' + size. So the RLND payload is whatever makes that add up.
        var rlndSize = SX_DATA_OFFSET - 44 - 8;
        var buf = new ArrayBuffer(SX_DATA_OFFSET + dataBytes);
        var v = new DataView(buf);

        writeTag(v, 0, 'RIFF');
        v.setUint32(4, buf.byteLength - 8, true);
        writeTag(v, 8, 'WAVE');

        writeTag(v, 12, 'fmt ');
        v.setUint32(16, 16, true);                 // PCM fmt chunk size
        v.setUint16(20, 1, true);                  // format = PCM
        v.setUint16(22, nch, true);
        v.setUint32(24, rate, true);
        v.setUint32(28, rate * nch * 2, true);     // byte rate
        v.setUint16(32, nch * 2, true);            // block align
        v.setUint16(34, 16, true);                 // bits per sample

        writeTag(v, 36, 'RLND');
        v.setUint32(40, rlndSize, true);
        writeTag(v, 44, 'roifspsx');               // device id
        v.setUint8(52, 0); v.setUint8(53, 0); v.setUint8(54, 0);
        v.setUint8(55, padIndex & 0xFF);           // pad this sample belongs to
        // remainder of the RLND payload stays zero

        var dataAt = 44 + rlndSize;
        writeTag(v, dataAt, 'data');
        v.setUint32(dataAt + 4, dataBytes, true);

        new Int16Array(buf, SX_DATA_OFFSET).set(pcm);
        return { bytes: new Uint8Array(buf), dataBytes: dataBytes, channels: nch };
    }

    /** Plain 44-byte-header WAV for the MKII, which imports ordinary files. */
    /** Hand a blob to the browser as a download. */
    function saveBlob(blob, filename) {
        var url = URL.createObjectURL(blob);
        var a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(function () { URL.revokeObjectURL(url); }, 10000);
    }

    function encodeWavPlain(channels, length, rate) {
        var nch = channels.length;
        var pcm = toPCM16(channels, length);
        var dataBytes = pcm.length * 2;
        var buf = new ArrayBuffer(44 + dataBytes);
        var v = new DataView(buf);

        writeTag(v, 0, 'RIFF');
        v.setUint32(4, buf.byteLength - 8, true);
        writeTag(v, 8, 'WAVE');
        writeTag(v, 12, 'fmt ');
        v.setUint32(16, 16, true);
        v.setUint16(20, 1, true);
        v.setUint16(22, nch, true);
        v.setUint32(24, rate, true);
        v.setUint32(28, rate * nch * 2, true);
        v.setUint16(32, nch * 2, true);
        v.setUint16(34, 16, true);
        writeTag(v, 36, 'data');
        v.setUint32(40, dataBytes, true);
        new Int16Array(buf, 44).set(pcm);
        return { bytes: new Uint8Array(buf), dataBytes: dataBytes, channels: nch };
    }

    // ---------------------------------------------------------------------
    // PAD_INFO.BIN — 120 records x 32 bytes, big-endian, pad order A1..J12.
    // base is an existing file to preserve untouched pads; without one, pads
    // we do not write are left zeroed (empty).
    // ---------------------------------------------------------------------
    function buildPadInfo(assignments, base) {
        var total = SX.slots * PAD_RECORD;
        var out = new Uint8Array(total);
        if (base && base.length >= total) out.set(base.subarray(0, total));

        var v = new DataView(out.buffer);
        assignments.forEach(function (a) {
            var o = a.padIndex * PAD_RECORD;
            var start = SX_DATA_OFFSET;
            var end = SX_DATA_OFFSET + a.dataBytes;
            v.setUint32(o + 0, start, false);      // OrigSampleStart
            v.setUint32(o + 4, end, false);        // OrigSampleEnd
            v.setUint32(o + 8, start, false);      // UserSampleStart
            v.setUint32(o + 12, end, false);       // UserSampleEnd
            v.setUint8(o + 16, 127);               // Volume (0-127)
            v.setUint8(o + 17, 0);                 // Lofi
            v.setUint8(o + 18, 0);                 // Loop
            v.setUint8(o + 19, 0);                 // Gate
            v.setUint8(o + 20, 0);                 // Reverse
            v.setUint8(o + 21, 1);                 // Format: 1 = WAVE
            v.setUint8(o + 22, a.channels);        // Channels
            v.setUint8(o + 23, 0);                 // TempoMode: 0 = off
            v.setUint32(o + 24, 1200, false);      // OrigTempo, bpm x10
            v.setUint32(o + 28, 1200, false);      // UserTempo
        });
        return out;
    }

    function padName(padIndex) {
        var bank = SX.banks[Math.floor(padIndex / SX.padsPerBank)];
        var pad = (padIndex % SX.padsPerBank) + 1;
        // Bank letter plus seven zero-padded digits: A0000001.WAV
        return bank + String(pad).padStart(7, '0') + '.WAV';
    }

    function padLabel(padIndex) {
        return SX.banks[Math.floor(padIndex / SX.padsPerBank)] + ((padIndex % SX.padsPerBank) + 1);
    }

    // ---------------------------------------------------------------------
    // Audio processing
    // ---------------------------------------------------------------------
    var audioCtx = null;
    function ctx() {
        if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
        return audioCtx;
    }

    /**
     * SP-404MKII project-export samples (EXPORT/PROJECT/PROJECT_xx/SMPL/BANKn-nn.SMP).
     * Header: "RFWV", then big-endian u32 size-8, sample rate, channels, bits.
     * Audio starts at byte 512 as big-endian PCM. Returns null for other files.
     */
    function decodeSmp(arrayBuffer) {
        var b = new Uint8Array(arrayBuffer);
        if (b.length < 512 || String.fromCharCode(b[0], b[1], b[2], b[3]) !== 'RFWV') return null;
        var dv = new DataView(arrayBuffer);
        var end = Math.min(b.length, (dv.getUint32(4, false) + 8) || b.length);
        var rate = dv.getUint32(8, false), chans = dv.getUint32(12, false), bits = dv.getUint32(16, false);
        if ((bits !== 16 && bits !== 24) || chans < 1 || chans > 8 || !rate) throw new Error('Unexpected .SMP header');
        var bps = bits / 8;
        var frames = Math.floor((end - 512) / (bps * chans));
        if (frames < 1) throw new Error('Empty .SMP file');
        var buffer = ctx().createBuffer(chans, frames, rate);
        for (var c = 0; c < chans; c++) {
            var out = buffer.getChannelData(c);
            for (var f = 0, p = 512 + c * bps; f < frames; f++, p += bps * chans) {
                out[f] = bits === 16
                    ? dv.getInt16(p, false) / 32768
                    : ((b[p] << 24 | b[p + 1] << 16 | b[p + 2] << 8) >> 8) / 8388608;
            }
        }
        return buffer;
    }

    function decode(arrayBuffer) {
        try {
            var smp = decodeSmp(arrayBuffer);
            if (smp) return Promise.resolve(smp);
        } catch (e) {
            return Promise.reject(e);
        }
        return new Promise(function (resolve, reject) {
            // Safari still only supports the callback form.
            var p = ctx().decodeAudioData(arrayBuffer, resolve, reject);
            if (p && typeof p.then === 'function') p.then(resolve, reject);
        });
    }

    /* ------------------------------------------------------------------
       Video

       decodeAudioData wants a whole file it can demux in one go, and it is
       better at that than it looks: on Chrome and Safari it will pull the AAC
       track straight out of an MP4, a MOV or an M4V, and Opus or Vorbis out of
       a WebM. So most videos are already handled by the path above and arrive
       as fast as a WAV would.

       What it will not do is anything the browser can only *play*. Firefox
       refuses to demux MP4 that way while playing it perfectly, and nothing
       one-shots MKV, AVI or the rest. For those the audio comes off a hidden
       media element in real time: the browser decodes the file as it plays,
       and the exact float samples are taken out of the graph on the way past.
       Nothing is re-encoded, so it costs quality nothing and costs the length
       of the clip in waiting.
       ------------------------------------------------------------------ */

    var AV_EXT = /\.(mp4|m4v|mov|qt|webm|mkv|avi|wmv|flv|ogv|ogx|3gp|3g2|mpg|mpeg|mpe|m2v|ts|m2ts|mts|asf|f4v|vob|divx|rmvb|mxf)$/i;
    var CAPTURE_MAX = 600;      // seconds; only the real-time path is capped

    function looksLikeVideo(file) {
        return /^video\//.test(file.type || '') || AV_EXT.test(file.name || '');
    }

    /** Worth handing to a media element at all? Permissive on purpose: the
     *  element reports what it cannot play, and that is a better test than any
     *  list of extensions this page could keep up to date. */
    function mightPlay(file) {
        return looksLikeVideo(file) || /^(audio|video)\//.test(file.type || '');
    }

    /** true, false, or null when the browser will not say yet. */
    /**
     * Whether this element has a soundtrack: true, false, or "cannot say".
     *
     * audioTracks is implemented by Safari and nothing else, and it is not
     * reliably filled in by the time loadedmetadata fires — a .mov off an
     * iPhone commonly reports zero tracks there and then plays its sound
     * perfectly well. Acting on that zero meant every phone video on Safari
     * was turned away with "No audio track in that video", which was both
     * wrong and the one thing no amount of testing in Chrome would ever show:
     * Chrome does not implement audioTracks at all, so this returned null
     * there and the file went through.
     *
     * So a count above zero is worth something and a zero is worth nothing.
     * Firefox's mozHasAudio is a real boolean and is still believed.
     */
    function hasAudioTrack(el) {
        if (typeof el.mozHasAudio === 'boolean') return el.mozHasAudio;
        if (el.audioTracks && el.audioTracks.length > 0) return true;
        return null;
    }

    /** Bytes of audio the element has actually decoded, where it will say. */
    function audioBytesOf(el) {
        var n = el.webkitAudioDecodedByteCount;
        return typeof n === 'number' ? n : -1;
    }

    /**
     * Play the file silently and keep every sample that goes past.
     *
     * ScriptProcessorNode is deprecated and used anyway: this is the fallback
     * path, so it has to work everywhere, and an AudioWorklet needs a module
     * URL and an async load that can fail on its own. The node is wired to a
     * silent gain because a processor that reaches no destination is not
     * guaranteed to be pulled at all.
     */
    function captureFromMedia(item, onProgress) {
        return new Promise(function (resolve, reject) {
            var c = ctx();
            if (c.state === 'suspended') { try { c.resume(); } catch (e) {} }

            // A local file gets a blob URL; a link is used as it stands, and
            // has to be asked for with CORS — an element loaded cross-origin
            // without it still plays, but what reaches the audio graph is
            // silence, which would look like a video with no soundtrack.
            var remote = !!item.url;
            var url = remote ? item.url : URL.createObjectURL(item.file);
            var el = document.createElement('video');
            el.preload = 'auto';
            el.playsInline = true;
            el.setAttribute('playsinline', '');
            if (remote) el.crossOrigin = 'anonymous';
            el.volume = 1;              // muting it would silence the graph too
            el.src = url;

            var src = null, proc = null, sink = null;
            var left = [], right = [], frames = 0;
            var done = false, started = false, watch = 0, seenAt = 0, seenWhen = 0;

            function tidy() {
                if (watch) { clearInterval(watch); watch = 0; }
                try { el.pause(); } catch (e) {}
                if (proc) { proc.onaudioprocess = null; try { proc.disconnect(); } catch (e) {} }
                if (src) { try { src.disconnect(); } catch (e) {} }
                if (sink) { try { sink.disconnect(); } catch (e) {} }
                el.removeAttribute('src');
                try { el.load(); } catch (e) {}
                if (!remote) URL.revokeObjectURL(url);
                item.abort = null;
            }
            function stop(msg) { if (done) return; done = true; tidy(); reject(new Error(msg)); }
            function finish() {
                if (done) return;
                done = true;
                // Ask before tidying: clearing the source resets the counter.
                var bytes = audioBytesOf(el);
                var tracks = hasAudioTrack(el);
                tidy();
                if (!frames) {
                    // Three different things, which all used to say the first.
                    reject(new Error(
                        tracks === false ? 'No audio track in that video.'
                      : bytes > 0 ? 'That video has a soundtrack, but none of it reached this ' +
                                    'page. Try it in Chrome on a computer, or through the audio service.'
                      : 'Nothing came off that video\u2019s soundtrack. It may not have one.'));
                    return;
                }
                var buf = c.createBuffer(2, frames, c.sampleRate);
                var L = buf.getChannelData(0), R = buf.getChannelData(1);
                for (var i = 0, at = 0; i < left.length; i++) {
                    L.set(left[i], at); R.set(right[i], at); at += left[i].length;
                }
                // A video with no soundtrack still pulls the graph: the
                // processor fires, the frames are real, and every sample in
                // them is zero. Decided here rather than later because this is
                // where the element can still be asked what it saw.
                if (peakOf(channelsOf(buf), buf.length) < 1e-7) {
                    reject(new Error(tracks === false || bytes === 0
                        ? 'No audio track in that video.'
                        : 'That video\u2019s soundtrack came through as silence.'));
                    return;
                }
                resolve(buf);
            }

            // Removing the row while this is running stops it.
            item.abort = function () { stop('Cancelled.'); };

            el.addEventListener('error', function () {
                stop(remote
                    ? 'That link could not be played. The server may not allow other sites to read it.'
                    : 'This browser cannot play that file.');
            });
            el.addEventListener('ended', finish);
            el.addEventListener('loadedmetadata', function () {
                if (hasAudioTrack(el) === false) { stop('No audio track in that video.'); return; }
                // This path runs in real time and holds every sample in memory
                // while it does. An hour of stereo float is well over a
                // gigabyte and an hour of waiting, so say so now rather than
                // after ten minutes of it.
                if (isFinite(el.duration) && el.duration > CAPTURE_MAX) {
                    stop('That clip is ' + Math.round(el.duration / 60) + ' minutes long. ' +
                         'This browser has to read it in real time, so trim it under ' +
                         (CAPTURE_MAX / 60) + ' minutes first.');
                }
            });

            el.addEventListener('canplay', function () {
                if (done || started) return;
                started = true;
                try {
                    src = c.createMediaElementSource(el);
                    proc = c.createScriptProcessor(4096, 2, 2);
                    sink = c.createGain();
                    sink.gain.value = 0;
                    proc.onaudioprocess = function (ev) {
                        if (done) return;
                        var ib = ev.inputBuffer;
                        left.push(new Float32Array(ib.getChannelData(0)));
                        right.push(new Float32Array(ib.getChannelData(ib.numberOfChannels > 1 ? 1 : 0)));
                        frames += ib.length;
                        // Safety net for a stream whose duration never resolved.
                        if (frames > c.sampleRate * CAPTURE_MAX) finish();
                    };
                    src.connect(proc);
                    proc.connect(sink);
                    sink.connect(c.destination);
                } catch (e) {
                    stop('This browser cannot take the audio off that file.');
                    return;
                }

                var p = el.play();
                if (p && p.catch) p.catch(function () {
                    stop('This browser would not play that file to read it.');
                });

                seenAt = 0; seenWhen = Date.now();
                watch = setInterval(function () {
                    if (done) return;
                    var t = el.currentTime, d = el.duration;
                    if (onProgress && isFinite(d) && d > 0) {
                        onProgress(Math.max(0, Math.min(0.99, t / d)));
                    }
                    if (t > seenAt + 0.05) { seenAt = t; seenWhen = Date.now(); }
                    else if (Date.now() - seenWhen > 12000) {
                        // Stalled rather than ended: keep whatever was read.
                        if (frames) finish();
                        else stop('That file stopped before any audio came out.');
                    }
                    if (el.ended) finish();
                }, 400);
            }, { once: true });
        });
    }

    /** Resample and channel-map in one offline pass. */
    function resample(buffer, rate, mono) {
        var channels = mono ? 1 : Math.min(buffer.numberOfChannels, 2);
        var frames = Math.max(1, Math.ceil(buffer.duration * rate));
        var OfflineCtx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
        var off = new OfflineCtx(channels, frames, rate);
        var src = off.createBufferSource();
        src.buffer = buffer;
        src.connect(off.destination);
        src.start(0);
        return off.startRendering();
    }

    function channelsOf(buffer) {
        var out = [];
        for (var c = 0; c < buffer.numberOfChannels; c++) out.push(buffer.getChannelData(c));
        return out;
    }

    function peakOf(channels, length) {
        var peak = 0;
        for (var c = 0; c < channels.length; c++) {
            var d = channels[c];
            for (var i = 0; i < length; i++) {
                var a = Math.abs(d[i]);
                if (a > peak) peak = a;
            }
        }
        return peak;
    }

    /** Window of audible content, with a little tail so decays survive. */
    function contentBounds(channels, length, rate) {
        var floor = 0.0016;                        // about -56 dBFS
        var first = -1, last = -1;
        for (var i = 0; i < length; i++) {
            for (var c = 0; c < channels.length; c++) {
                if (Math.abs(channels[c][i]) > floor) {
                    if (first < 0) first = i;
                    last = i;
                    break;
                }
            }
        }
        if (first < 0) return null;                // silent all through
        var pre = Math.floor(rate * 0.005);
        var post = Math.floor(rate * 0.03);
        return { start: Math.max(0, first - pre), end: Math.min(length, last + post) };
    }

    /**
     * Apply the chosen options and return plain Float32Arrays, detached from
     * the AudioBuffer so later steps cannot disturb it.
     */
    function applyOptions(buffer, opts) {
        var src = channelsOf(buffer);
        var length = buffer.length;
        var start = 0;

        if (opts.trim) {
            var b = contentBounds(src, length, buffer.sampleRate);
            if (b) { start = b.start; length = b.end - b.start; }
        }
        if (length <= 0) return null;

        var out = src.map(function (d) { return d.slice(start, start + length); });

        if (opts.normalize) {
            var peak = peakOf(out, length);
            // -1 dBFS of headroom; silence is left alone rather than amplified.
            if (peak > 0.0001) {
                var gain = 0.891 / peak;
                for (var c = 0; c < out.length; c++) {
                    for (var i = 0; i < length; i++) out[c][i] *= gain;
                }
            }
        }

        if (opts.fade) {
            var n = Math.min(Math.floor(buffer.sampleRate * 0.002), Math.floor(length / 2));
            for (var c2 = 0; c2 < out.length; c2++) {
                for (var j = 0; j < n; j++) {
                    var g = j / n;
                    out[c2][j] *= g;
                    out[c2][length - 1 - j] *= g;
                }
            }
        }

        return { channels: out, length: length };
    }

    // ---------------------------------------------------------------------
    // State + UI
    // ---------------------------------------------------------------------
    var items = [];          // { file, name, status, error, duration, buffer }
    var padInfoBase = null;  // existing PAD_INFO.BIN bytes, if supplied
    var busy = false;
    var resultMsg = null;    // outcome of the last build, held until something changes

    // Any change to the inputs makes the previous build's result stale.
    function touch() { resultMsg = null; }

    var $ = function (id) { return document.getElementById(id); };
    var drop = $('drop'), picker = $('picker'), rows = $('fileRows'), fileWrap = $('fileWrap');
    var goBtn = $('go'), statusEl = $('status'), sxOpts = $('sxOpts'), sxNote = $('sxNote');
    var startBank = $('startBank'), startPad = $('startPad'), slotHead = $('slotHead');
    var stepsBox = $('steps'), stepList = $('stepList');

    function model() {
        var sel = document.querySelector('input[name=model]:checked');
        return sel ? sel.value : 'sx';
    }
    function isSX() { return model() === 'sx'; }

    for (var b = 0; b < SX.banks.length; b++) {
        startBank.add(new Option(SX.banks[b], String(b)));
    }
    for (var p = 1; p <= SX.padsPerBank; p++) {
        startPad.add(new Option('Pad ' + p, String(p - 1)));
    }

    function firstPadIndex() {
        return parseInt(startBank.value, 10) * SX.padsPerBank + parseInt(startPad.value, 10);
    }

    function fmtBytes(n) {
        if (n < 1024) return n + ' B';
        if (n < 1024 * 1024) return (n / 1024).toFixed(0) + ' KB';
        return (n / 1048576).toFixed(1) + ' MB';
    }
    function fmtTime(s) {
        if (!isFinite(s)) return '—';
        var m = Math.floor(s / 60), r = s - m * 60;
        return m > 0 ? m + ':' + (r < 10 ? '0' : '') + r.toFixed(1) : r.toFixed(2) + 's';
    }

    /**
     * Keep the MKII's filenames but make them safe for a FAT card. Path
     * separators go with everything else outside the allowed set, so a name
     * can never climb out of IMPORT/.
     */
    function safeName(name) {
        var dot = name.lastIndexOf('.');
        var stem = dot > 0 ? name.slice(0, dot) : name;
        stem = stem.replace(/[^A-Za-z0-9 _-]/g, '_').replace(/\s+/g, ' ').trim();
        stem = stem.replace(/^[._-]+/, '');
        if (!stem) stem = 'sample';
        return stem.slice(0, 48) + '.wav';
    }

    /**
     * Destination path for every item, in order; null once the pads run out.
     * Built in one pass because MKII names have to be de-duplicated against
     * each other — two sources can sanitise to the same thing, and duplicate
     * entries in a ZIP unpack unpredictably.
     */
    function destinations() {
        var used = {};
        return items.map(function (item, i) {
            if (isSX()) {
                var pi = firstPadIndex() + i;
                return pi >= SX.slots ? null : 'ROLAND/SP-404SX/SMPL/' + padName(pi);
            }
            var name = safeName(item.name);
            var key = name.toLowerCase();        // FAT does not distinguish case
            if (used[key]) {
                var dot = name.lastIndexOf('.');
                name = name.slice(0, dot) + '-' + (++used[key]) + name.slice(dot);
            } else {
                used[key] = 1;
            }
            return 'IMPORT/' + name;
        });
    }

    function render() {
        fileWrap.classList.toggle('hidden', items.length === 0);
        slotHead.textContent = isSX() ? 'Pad' : '#';
        sxOpts.style.display = isSX() ? 'flex' : 'none';
        sxNote.style.display = isSX() ? 'block' : 'none';

        rows.innerHTML = '';
        var dests = destinations();
        items.forEach(function (item, i) {
            var tr = document.createElement('tr');
            var pi = firstPadIndex() + i;
            var overflow = isSX() && pi >= SX.slots;

            var slot = document.createElement('td');
            slot.className = 'pad' + (overflow ? ' over' : '');
            slot.textContent = isSX() ? (overflow ? '—' : padLabel(pi)) : String(i + 1);

            var nameCell = document.createElement('td');
            nameCell.className = 'fname';
            nameCell.textContent = item.name;
            if (item.video && item.buffer) {
                var tag = document.createElement('span');
                tag.className = 'from-video';
                tag.textContent = 'audio from video';
                nameCell.appendChild(tag);
            }
            if (item.error) {
                var e = document.createElement('div');
                e.className = 'err';
                e.textContent = item.error;
                nameCell.appendChild(e);
            }

            var destCell = document.createElement('td');
            destCell.className = 'dest';
            destCell.textContent = overflow ? 'no pad left' : (dests[i] || '—');

            var metaCell = document.createElement('td');
            metaCell.className = 'meta';
            metaCell.textContent = item.buffer
                ? fmtTime(item.buffer.duration) + ' · ' + (item.buffer.numberOfChannels > 1 ? 'stereo' : 'mono')
                : (item.status || '…');

            var actions = document.createElement('td');
            var box = document.createElement('div');
            box.className = 'row-btns';
            if (item.buffer) {
                var play = document.createElement('button');
                play.className = 'row-btn';
                play.type = 'button';
                play.textContent = '▶';
                play.title = 'Preview';
                play.addEventListener('click', function () { preview(item); });
                box.appendChild(play);

                var wav = document.createElement('button');
                wav.className = 'row-btn wide';
                wav.type = 'button';
                wav.textContent = 'WAV';
                wav.disabled = !!item.saving;
                wav.title = 'Save this as a plain WAV (' + (targetRate() / 1000) +
                            ' kHz, with the options below) — no zip';
                wav.addEventListener('click', function () { saveWav(item); });
                box.appendChild(wav);
            }
            var up = document.createElement('button');
            up.className = 'row-btn'; up.type = 'button'; up.textContent = '↑'; up.title = 'Move up';
            up.disabled = i === 0;
            up.addEventListener('click', function () { move(i, -1); });
            var down = document.createElement('button');
            down.className = 'row-btn'; down.type = 'button'; down.textContent = '↓'; down.title = 'Move down';
            down.disabled = i === items.length - 1;
            down.addEventListener('click', function () { move(i, 1); });
            var del = document.createElement('button');
            del.className = 'row-btn'; del.type = 'button'; del.textContent = '✕'; del.title = 'Remove';
            del.addEventListener('click', function () {
                touch();
                if (item.abort) item.abort();      // a capture in flight stops here
                items.splice(i, 1);
                render();
            });
            box.appendChild(up); box.appendChild(down); box.appendChild(del);
            actions.appendChild(box);

            tr.appendChild(slot); tr.appendChild(nameCell); tr.appendChild(destCell);
            tr.appendChild(metaCell); tr.appendChild(actions);
            rows.appendChild(tr);
        });

        updateStatus();
    }

    function move(i, delta) {
        var j = i + delta;
        if (j < 0 || j >= items.length) return;
        touch();
        var tmp = items[i]; items[i] = items[j]; items[j] = tmp;
        render();
    }

    function ready() {
        return items.filter(function (it, i) {
            return it.buffer && !(isSX() && firstPadIndex() + i >= SX.slots);
        });
    }

    function updateStatus() {
        if (busy) return;
        var ok = ready().length;
        if (resultMsg) {
            // Keep the build result on screen instead of reverting to the
            // ready-count the moment the run finishes.
            statusEl.textContent = resultMsg;
            goBtn.disabled = ok === 0;
            return;
        }
        var failed = items.filter(function (it) { return it.error; }).length;
        goBtn.disabled = ok === 0;

        if (items.length === 0) { statusEl.textContent = 'Add some audio to begin.'; return; }
        var parts = [ok + ' sample' + (ok === 1 ? '' : 's') + ' ready'];
        if (failed) parts.push(failed + ' could not be decoded');
        if (isSX()) {
            var over = items.length - ok - failed;
            if (over > 0) parts.push(over + ' past pad J12');
            var free = SX.slots - firstPadIndex();
            parts.push(free + ' pad' + (free === 1 ? '' : 's') + ' from ' + padLabel(firstPadIndex()));
        }
        statusEl.textContent = parts.join(' · ');
    }

    function currentOpts() {
        return {
            normalize: $('optNormalize').checked,
            trim: $('optTrim').checked,
            mono: $('optMono').checked,
            fade: $('optFade').checked
        };
    }
    function targetRate() { return isSX() ? SX.rate : MK2.rate; }

    /**
     * One sample straight out as a plain WAV, no card folders and no zip.
     *
     * Stripping the audio off a video usually ends with wanting that audio,
     * not a card image with one pad on it — and an SP-404SX bundle names it
     * A0000001.WAV and buries it three folders down, so getting it back out
     * was a chore. This is the same audio the card would get: target rate,
     * same options, just loose and under its own name.
     */
    function saveWav(item) {
        if (!item.buffer || item.saving) return;
        var opts = currentOpts();
        var rate = targetRate();
        item.saving = true;
        item.status = 'saving…';
        render();
        resample(item.buffer, rate, opts.mono).then(function (rendered) {
            var processed = applyOptions(rendered, opts);
            if (!processed) throw new Error('silent');
            // encodeWavPlain hands back { bytes, dataBytes, channels }; the
            // blob wants the bytes, and handing it the object writes a
            // fifteen-byte file that says [object Object].
            var wav = encodeWavPlain(processed.channels, processed.length, rate);
            saveBlob(new Blob([wav.bytes], { type: 'audio/wav' }), safeName(item.name));
            item.saving = false;
            item.status = null;
            render();
        }).catch(function (err) {
            item.saving = false;
            item.status = null;
            statusEl.textContent = (err && err.message === 'silent')
                ? safeName(item.name) + ' came out silent, so nothing was saved.'
                : 'Could not write a WAV for ' + item.name + '.';
            render();
        });
    }

    var playing = null;
    function preview(item) {
        if (typeof edStop === 'function') edStop();
        if (playing) { try { playing.stop(); } catch (e) {} playing = null; }
        var c = ctx();
        if (c.state === 'suspended') c.resume();
        var src = c.createBufferSource();
        src.buffer = item.buffer;
        src.connect(c.destination);
        src.start(0);
        playing = src;
    }

    // ---------------------------------------------------------------------
    // Input
    // ---------------------------------------------------------------------
    function addFiles(fileList) {
        var incoming = Array.prototype.slice.call(fileList).filter(function (f) { return f.size > 0; });
        if (!incoming.length) return;

        touch();
        incoming.forEach(function (file) {
            var item = {
                file: file, name: file.name, status: 'reading…', error: null, buffer: null,
                video: looksLikeVideo(file),     // for the badge on the row
                abort: null
            };
            items.push(item);
            load(item);
        });
        render();
    }

    function settled(item, buffer) {
        // Chromium will decode a video that has no audio track at all and hand
        // back a silent buffer the length of the picture, which would go to the
        // card as a silent pad without a word. Anything that came out with no
        // signal in it is reported here rather than discovered later.
        if (peakOf(channelsOf(buffer), buffer.length) < 1e-7) {
            failed(item, item.video ? 'No audio track in that video.' : 'That file is silent.');
            return;
        }
        item.buffer = buffer;
        item.status = null;
        render();
    }
    function failed(item, why) { item.error = why; item.status = null; item.buffer = null; render(); }

    /**
     * Get audio out of one file by whichever route works. The one-shot decode
     * is tried first for everything, video included, because it is instant
     * when it works and it works more often than you would guess. Only when it
     * refuses does the slow path start, and only for something the browser has
     * a chance of playing.
     */
    function load(item) {
        item.file.arrayBuffer()
            .then(decode)
            .then(function (buf) { settled(item, buf); })
            .catch(function () {
                if (!mightPlay(item.file)) {
                    failed(item, 'This browser could not decode that file.');
                    return;
                }
                item.status = item.video ? 'stripping audio…' : 'reading in real time…';
                render();
                captureFromMedia(item, function (frac) {
                    item.status = (item.video ? 'stripping audio… ' : 'reading… ') +
                        Math.round(frac * 100) + '%';
                    render();
                }).then(function (buf) {
                    settled(item, buf);
                }).catch(function (err) {
                    failed(item, (err && err.message) || 'Could not get any audio out of that.');
                });
            });
    }

    drop.addEventListener('click', function () { picker.click(); });
    picker.addEventListener('change', function () { addFiles(picker.files); picker.value = ''; });
    ['dragenter', 'dragover'].forEach(function (ev) {
        drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.add('over'); });
    });
    ['dragleave', 'drop'].forEach(function (ev) {
        drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.remove('over'); });
    });
    drop.addEventListener('drop', function (e) {
        if (e.dataTransfer && e.dataTransfer.files) addFiles(e.dataTransfer.files);
    });

    document.querySelectorAll('.model').forEach(function (label) {
        label.addEventListener('click', function () {
            document.querySelectorAll('.model').forEach(function (l) { l.classList.remove('sel'); });
            label.classList.add('sel');
            label.querySelector('input').checked = true;
            touch();
            render();
        });
    });

    startBank.addEventListener('change', function () { touch(); render(); });
    startPad.addEventListener('change', function () { touch(); render(); });
    document.querySelectorAll('.opts input[type=checkbox]').forEach(function (cb) {
        cb.addEventListener('change', function () { touch(); updateStatus(); });
    });

    $('padInfoIn').addEventListener('change', function (e) {
        var f = e.target.files && e.target.files[0];
        if (!f) { padInfoBase = null; return; }
        f.arrayBuffer().then(function (ab) {
            var need = SX.slots * PAD_RECORD;
            if (ab.byteLength < need) {
                padInfoBase = null;
                statusEl.textContent = 'That PAD_INFO.BIN looks wrong (' + ab.byteLength +
                    ' bytes, expected ' + need + '). Ignoring it.';
                return;
            }
            padInfoBase = new Uint8Array(ab);
            updateStatus();
        });
    });

    // ---------------------------------------------------------------------
    // Build
    // ---------------------------------------------------------------------
    function showSteps(sx, count) {
        stepList.innerHTML = '';
        var steps = sx
            ? ['Unzip the download.',
               'Copy the <code>ROLAND</code> folder to the root of your SD card, merging with what is there.',
               'Say yes to replacing <code>PAD_INFO.BIN</code> — that file is what assigns the pads.',
               'Put the card back in the SP-404 and power it on. Your ' + count + ' sample' +
                   (count === 1 ? ' is' : 's are') + ' on the pads shown above.']
            : ['Unzip the download.',
               'Copy the <code>IMPORT</code> folder to the root of your SD card.',
               'On the SP-404MKII: hold <code>SHIFT</code> and press <code>IMPORT</code>, then pick the samples.',
               'Assign each one to a pad from the unit.'];
        steps.forEach(function (s) {
            var li = document.createElement('li');
            li.innerHTML = s;
            stepList.appendChild(li);
        });
        stepsBox.classList.remove('hidden');
    }

    goBtn.addEventListener('click', function () {
        if (busy) return;
        var sx = isSX();
        var targets = items.filter(function (it) { return it.buffer; });
        if (isSX()) {
            targets = targets.filter(function (it) {
                return firstPadIndex() + items.indexOf(it) < SX.slots;
            });
        }
        if (!targets.length) return;

        busy = true;
        resultMsg = null;
        goBtn.disabled = true;
        stepsBox.classList.add('hidden');

        var opts = currentOpts();
        var rate = targetRate();
        var entries = [];
        var assignments = [];
        var skipped = [];
        var dests = destinations();

        // Sequential rather than parallel: a pile of OfflineAudioContexts at
        // once will exhaust memory on long files.
        var chain = Promise.resolve();
        targets.forEach(function (item) {
            chain = chain.then(function () {
                var index = items.indexOf(item);
                statusEl.textContent = 'Converting ' + item.name + '…';
                return resample(item.buffer, rate, opts.mono).then(function (rendered) {
                    var processed = applyOptions(rendered, opts);
                    if (!processed) { skipped.push(item.name + ' (silent)'); return; }

                    var wav;
                    var name = dests[index];
                    if (!name) return;
                    if (sx) {
                        var padIndex = firstPadIndex() + index;
                        wav = encodeWavSX(processed.channels, processed.length, rate, padIndex);
                        assignments.push({
                            padIndex: padIndex,
                            dataBytes: wav.dataBytes,
                            channels: wav.channels
                        });
                    } else {
                        wav = encodeWavPlain(processed.channels, processed.length, rate);
                    }
                    entries.push({ name: name, data: wav.bytes });
                });
            });
        });

        chain.then(function () {
            if (!entries.length) throw new Error('Nothing converted.');
            if (sx) {
                entries.push({
                    name: 'ROLAND/SP-404SX/SMPL/PAD_INFO.BIN',
                    data: buildPadInfo(assignments, padInfoBase)
                });
            }

            var blob = buildZip(entries);
            saveBlob(blob, sx ? 'sp404sx-samples.zip' : 'sp404mk2-import.zip');

            var made = sx ? entries.length - 1 : entries.length;
            var msg = 'Built ' + made + ' sample' + (made === 1 ? '' : 's') + ' · ' + fmtBytes(blob.size);
            if (sx && padInfoBase) msg += ' · merged into your PAD_INFO.BIN';
            if (skipped.length) msg += ' · skipped ' + skipped.join(', ');
            resultMsg = msg;
            statusEl.textContent = msg;
            showSteps(sx, made);
        }).catch(function (err) {
            resultMsg = 'Conversion failed: ' + (err && err.message ? err.message : err);
            statusEl.textContent = resultMsg;
        }).then(function () {
            busy = false;
            updateStatus();
        });
    });

    render();

    // =====================================================================
    // EXTRACT: card -> plain WAVs
    // =====================================================================

    /** Walk a RIFF file's chunks. Returns null if it is not PCM WAV we can use. */
    function parseWav(bytes) {
        if (bytes.length < 44) return null;
        var v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        var tag = function (o) {
            return String.fromCharCode(bytes[o], bytes[o + 1], bytes[o + 2], bytes[o + 3]);
        };
        if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return null;

        var fmt = null, data = null;
        var o = 12;
        while (o + 8 <= bytes.length) {
            var id = tag(o);
            var size = v.getUint32(o + 4, true);
            var body = o + 8;
            if (id === 'fmt ' && size >= 16) {
                fmt = {
                    format: v.getUint16(body, true),
                    channels: v.getUint16(body + 2, true),
                    rate: v.getUint32(body + 4, true),
                    bits: v.getUint16(body + 14, true)
                };
            } else if (id === 'data') {
                // Trust the file's real length over a size field that lies,
                // which Roland's own writers sometimes do on an interrupted save.
                data = { offset: body, length: Math.min(size, bytes.length - body) };
            }
            o = body + size + (size & 1);   // chunks are word-aligned
            if (size === 0) break;
        }
        if (!fmt || !data || fmt.format !== 1 || fmt.bits !== 16) return null;
        return { rate: fmt.rate, channels: fmt.channels, bits: fmt.bits,
                 dataOffset: data.offset, dataLength: data.length };
    }

    /**
     * Work out which pad a card file belongs to from its name.
     * SX/A writes A0000001.WAV; the original SP-404 writes A_01.WAV. The MKII
     * is not documented, so anything else falls through as "no pad" and keeps
     * its own name.
     */
    function detectPad(filename) {
        var base = filename.replace(/^.*[\\\/]/, '');
        var m = /^([A-J])(\d{7})\.wav$/i.exec(base);
        if (m) {
            var pad = parseInt(m[2], 10);
            if (pad >= 1 && pad <= SX.padsPerBank) {
                return { bank: m[1].toUpperCase(), pad: pad,
                         padIndex: SX.banks.indexOf(m[1].toUpperCase()) * SX.padsPerBank + pad - 1 };
            }
        }
        m = /^([A-J])[_-](\d{1,2})\.wav$/i.exec(base);
        if (m) {
            var pad2 = parseInt(m[2], 10);
            if (pad2 >= 1 && pad2 <= SX.padsPerBank) {
                return { bank: m[1].toUpperCase(), pad: pad2,
                         padIndex: SX.banks.indexOf(m[1].toUpperCase()) * SX.padsPerBank + pad2 - 1 };
            }
        }
        return null;
    }

    /** Read PAD_INFO.BIN into per-pad records. */
    function parsePadInfo(bytes) {
        var need = SX.slots * PAD_RECORD;
        if (!bytes || bytes.length < need) return null;
        var v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        var out = [];
        for (var i = 0; i < SX.slots; i++) {
            var o = i * PAD_RECORD;
            var start = v.getUint32(o + 8, false);   // user start, what the pad plays
            var end = v.getUint32(o + 12, false);
            if (!end) { start = v.getUint32(o, false); end = v.getUint32(o + 4, false); }
            out.push({
                start: start, end: end,
                volume: bytes[o + 16], channels: bytes[o + 22],
                empty: end === 0
            });
        }
        return out;
    }

    var sources = [];        // { file, path, name, bytes, wav, pad, info }
    var padInfoRecords = null;
    var exBusy = false;

    var exDrop = $('exDrop'), exRows = $('exRows'), exWrap = $('exWrap');
    var exSummary = $('exSummary'), exGo = $('exGo'), exStatus = $('exStatus');

    function exOutName(src, index) {
        var naming = $('exNaming').value;
        var stem = src.name.replace(/\.[^.]*$/, '');
        var padCode = src.pad ? src.pad.bank + String(src.pad.pad).padStart(2, '0') : null;
        // On an SX card the filename *is* the pad code, so "pad + original"
        // would read "B05 B0000005". There is no real name to keep in that case.
        if (padCode && /^[A-J](\d{7}|[_-]\d{1,2})$/i.test(stem)) stem = '';
        var name;
        if (!stem && padCode) name = padCode;
        else if (naming === 'pad' && padCode) name = padCode;
        else if (naming === 'orig') name = stem;
        else if (padCode) name = padCode + ' ' + stem;
        else name = stem;
        name = name.replace(/[^A-Za-z0-9 _-]/g, '_').replace(/\s+/g, ' ').trim();
        if (!name) name = 'sample-' + (index + 1);
        return name.slice(0, 60) + '.wav';
    }

    function exDestinations() {
        var used = {};
        return sources.map(function (src, i) {
            var name = exOutName(src, i);
            var key = name.toLowerCase();
            if (used[key]) {
                var dot = name.lastIndexOf('.');
                name = name.slice(0, dot) + '-' + (++used[key]) + name.slice(dot);
            } else { used[key] = 1; }
            return name;
        });
    }

    function exRender() {
        exWrap.classList.toggle('hidden', sources.length === 0);
        exSummary.classList.toggle('hidden', sources.length === 0 && !padInfoRecords);

        var withPad = sources.filter(function (s) { return s.pad; }).length;
        var bits = [];
        if (sources.length) bits.push('<b>' + sources.length + '</b> sample' + (sources.length === 1 ? '' : 's') + ' found');
        if (withPad) bits.push('<b>' + withPad + '</b> with a pad in the filename');
        if (padInfoRecords) {
            var filled = padInfoRecords.filter(function (r) { return !r.empty; }).length;
            bits.push('<b>PAD_INFO.BIN</b> read (' + filled + ' pad' + (filled === 1 ? '' : 's') + ' assigned)');
        } else if (withPad) {
            bits.push('<span class="warn">no PAD_INFO.BIN &mdash; stored trim points unavailable</span>');
        }
        exSummary.innerHTML = bits.join(' &middot; ');

        var dests = exDestinations();
        exRows.innerHTML = '';
        sources.forEach(function (src, i) {
            var tr = document.createElement('tr');
            var c1 = document.createElement('td');
            c1.className = 'pad';
            c1.textContent = src.pad ? src.pad.bank + src.pad.pad : '—';
            var c2 = document.createElement('td');
            c2.className = 'fname';
            c2.textContent = src.path || src.name;
            var c3 = document.createElement('td');
            c3.className = 'dest';
            c3.textContent = dests[i];
            var c4 = document.createElement('td');
            c4.className = 'meta';
            if (src.wav) {
                var frames = src.wav.dataLength / (2 * src.wav.channels);
                c4.textContent = (src.wav.rate / 1000) + 'k · ' +
                    (src.wav.channels > 1 ? 'stereo' : 'mono') + ' · ' + fmtTime(frames / src.wav.rate);
            } else {
                c4.innerHTML = '<span class="err">not 16-bit PCM WAV</span>';
            }
            tr.appendChild(c1); tr.appendChild(c2); tr.appendChild(c3); tr.appendChild(c4);
            exRows.appendChild(tr);
        });

        exUpdateStatus();
    }

    function exUpdateStatus() {
        if (exBusy) return;
        var ok = sources.filter(function (s) { return s.wav; }).length;
        exGo.disabled = ok === 0;
        if (!sources.length) { exStatus.textContent = "Add your card's files to begin."; return; }
        var skipped = sources.length - ok;
        exStatus.textContent = ok + ' ready to export' + (skipped ? ' · ' + skipped + ' skipped' : '');
    }

    /** SP-404MKII .SMP (16-bit, big-endian after a 512-byte RFWV header) -> WAV bytes, or null. */
    function smpToWav(bytes) {
        if (bytes.length < 512 || String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]) !== 'RFWV') return null;
        var v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        if (v.getUint32(16, false) !== 16) return null;
        var end = Math.min(bytes.length, (v.getUint32(4, false) + 8) || bytes.length);
        var pcm = bytes.slice(512, 512 + ((end - 512) & ~1));
        for (var i = 0; i < pcm.length; i += 2) { var t = pcm[i]; pcm[i] = pcm[i + 1]; pcm[i + 1] = t; }
        return wrapPcm(pcm, v.getUint32(8, false), v.getUint32(12, false));
    }

    function addCardFiles(list) {
        var files = Array.prototype.slice.call(list).filter(function (f) { return f.size > 0; });
        if (!files.length) return;
        exStatus.textContent = 'Reading ' + files.length + ' file' + (files.length === 1 ? '' : 's') + '…';

        var jobs = files.map(function (f) {
            var path = f.webkitRelativePath || f._path || f.name;
            return f.arrayBuffer().then(function (ab) {
                var bytes = new Uint8Array(ab);
                if (/PAD_?INFO\.BIN$/i.test(f.name)) {
                    var recs = parsePadInfo(bytes);
                    if (recs) padInfoRecords = recs;
                    return;
                }
                // MKII project-export samples: rewrite as a plain 16-bit WAV so
                // everything below treats them like any other card file.
                if (/\.smp$/i.test(f.name)) bytes = smpToWav(bytes);
                else if (!/\.(wav|aif|aiff)$/i.test(f.name)) return;
                sources.push({
                    file: f, path: path, name: f.name,
                    bytes: bytes || new Uint8Array(0), wav: bytes ? parseWav(bytes) : null, pad: detectPad(f.name)
                });
            }).catch(function () { /* unreadable file, skip it */ });
        });

        Promise.all(jobs).then(function () {
            // Pad order first when we know it, so the listing reads like the unit.
            sources.sort(function (a, b) {
                if (a.pad && b.pad) return a.pad.padIndex - b.pad.padIndex;
                if (a.pad) return -1;
                if (b.pad) return 1;
                return a.name.localeCompare(b.name, undefined, { numeric: true });
            });
            exRender();
        });
    }

    /** Recurse a dropped directory; a plain file drop never yields entries. */
    function walkEntry(entry, prefix, out) {
        return new Promise(function (resolve) {
            if (entry.isFile) {
                entry.file(function (f) {
                    f._path = prefix + f.name;
                    out.push(f);
                    resolve();
                }, resolve);
            } else if (entry.isDirectory) {
                var reader = entry.createReader();
                var all = [];
                var readBatch = function () {
                    reader.readEntries(function (batch) {
                        if (!batch.length) {
                            Promise.all(all.map(function (e) {
                                return walkEntry(e, prefix + entry.name + '/', out);
                            })).then(resolve);
                            return;
                        }
                        all = all.concat(batch);
                        readBatch();            // readEntries returns at most 100
                    }, resolve);
                };
                readBatch();
            } else { resolve(); }
        });
    }

    $('pickFolder').addEventListener('click', function () { $('exFolder').click(); });
    $('pickFiles').addEventListener('click', function () { $('exFiles').click(); });
    $('exFolder').addEventListener('change', function (e) { addCardFiles(e.target.files); e.target.value = ''; });
    $('exFiles').addEventListener('change', function (e) { addCardFiles(e.target.files); e.target.value = ''; });

    ['dragenter', 'dragover'].forEach(function (ev) {
        exDrop.addEventListener(ev, function (e) { e.preventDefault(); exDrop.style.borderColor = 'rgba(138, 92, 246,.7)'; });
    });
    ['dragleave', 'drop'].forEach(function (ev) {
        exDrop.addEventListener(ev, function (e) { e.preventDefault(); exDrop.style.borderColor = ''; });
    });
    exDrop.addEventListener('drop', function (e) {
        var dt = e.dataTransfer;
        if (!dt) return;
        var entries = [];
        if (dt.items && dt.items.length && dt.items[0].webkitGetAsEntry) {
            for (var i = 0; i < dt.items.length; i++) {
                var en = dt.items[i].webkitGetAsEntry();
                if (en) entries.push(en);
            }
        }
        if (entries.length) {
            var collected = [];
            Promise.all(entries.map(function (en) { return walkEntry(en, '', collected); }))
                .then(function () { addCardFiles(collected); });
        } else if (dt.files) {
            addCardFiles(dt.files);
        }
    });

    ['exRate', 'exNaming'].forEach(function (id) {
        $(id).addEventListener('change', exRender);
    });
    ['exTrim', 'exNorm', 'exMono'].forEach(function (id) {
        $(id).addEventListener('change', exUpdateStatus);
    });

    /**
     * Byte range of the audio to keep. PAD_INFO start/end are absolute offsets
     * into the file, so they clamp straight onto the data chunk; the result is
     * rounded to whole frames or the channels would swap over.
     */
    function trimRange(src) {
        var wav = src.wav;
        var from = wav.dataOffset, to = wav.dataOffset + wav.dataLength;
        if ($('exTrim').checked && padInfoRecords && src.pad) {
            var rec = padInfoRecords[src.pad.padIndex];
            if (rec && !rec.empty && rec.end > rec.start) {
                from = Math.max(from, Math.min(rec.start, to));
                to = Math.min(to, Math.max(rec.end, from));
            }
        }
        var block = 2 * wav.channels;
        var len = Math.floor((to - from) / block) * block;
        return { from: from, len: Math.max(0, len) };
    }

    exGo.addEventListener('click', function () {
        if (exBusy) return;
        var usable = sources.filter(function (s) { return s.wav; });
        if (!usable.length) return;

        exBusy = true;
        exGo.disabled = true;

        var targetRate = parseInt($('exRate').value, 10) || 0;
        var norm = $('exNorm').checked, mono = $('exMono').checked;
        var dests = exDestinations();
        var entries = [];

        var chain = Promise.resolve();
        usable.forEach(function (src) {
            chain = chain.then(function () {
                var index = sources.indexOf(src);
                var name = dests[index];
                var range = trimRange(src);
                if (range.len <= 0) return;
                exStatus.textContent = 'Exporting ' + src.name + '…';

                var needsWork = (targetRate && targetRate !== src.wav.rate) || norm ||
                                (mono && src.wav.channels > 1);
                if (!needsWork) {
                    // Nothing to change: copy the samples through byte for byte
                    // under a clean header. Decoding and re-encoding here would
                    // cost a least significant bit for no reason.
                    var pcm = src.bytes.subarray(range.from, range.from + range.len);
                    entries.push({
                        name: name,
                        data: wrapPcm(pcm, src.wav.rate, src.wav.channels)
                    });
                    return;
                }

                // Hand the trimmed region to the decoder as a standalone WAV.
                var slice = wrapPcm(src.bytes.subarray(range.from, range.from + range.len),
                                    src.wav.rate, src.wav.channels);
                return decode(slice.buffer.slice(slice.byteOffset, slice.byteOffset + slice.byteLength))
                    .then(function (buf) {
                        var rate = targetRate || src.wav.rate;
                        return resample(buf, rate, mono).then(function (rendered) {
                            var processed = applyOptions(rendered, {
                                normalize: norm, trim: false, mono: mono, fade: false
                            });
                            if (!processed) return;
                            var wav = encodeWavPlain(processed.channels, processed.length, rate);
                            entries.push({ name: name, data: wav.bytes });
                        });
                    })
                    .catch(function () {
                        exStatus.textContent = 'Could not decode ' + src.name + ', skipping.';
                    });
            });
        });

        chain.then(function () {
            if (!entries.length) throw new Error('Nothing to export.');
            var blob = buildZip(entries);
            saveBlob(blob, 'sp404-samples.zip');
            exStatus.textContent = 'Exported ' + entries.length + ' WAV' +
                (entries.length === 1 ? '' : 's') + ' · ' + fmtBytes(blob.size);
        }).catch(function (err) {
            exStatus.textContent = 'Export failed: ' + (err && err.message ? err.message : err);
        }).then(function () {
            exBusy = false;
            exGo.disabled = sources.filter(function (s) { return s.wav; }).length === 0;
        });
    });

    /** Put a standard 44-byte header on raw little-endian 16-bit PCM. */
    function wrapPcm(pcmBytes, rate, channels) {
        var out = new Uint8Array(44 + pcmBytes.length);
        var v = new DataView(out.buffer);
        writeTag(v, 0, 'RIFF');
        v.setUint32(4, out.length - 8, true);
        writeTag(v, 8, 'WAVE');
        writeTag(v, 12, 'fmt ');
        v.setUint32(16, 16, true);
        v.setUint16(20, 1, true);
        v.setUint16(22, channels, true);
        v.setUint32(24, rate, true);
        v.setUint32(28, rate * channels * 2, true);
        v.setUint16(32, channels * 2, true);
        v.setUint16(34, 16, true);
        writeTag(v, 36, 'data');
        v.setUint32(40, pcmBytes.length, true);
        out.set(pcmBytes, 44);
        return out;
    }

    /* ------------------------------------------------------------------
       Video -> WAV

       Its own tab because the other two are both about a card: one puts
       samples on it, one takes them off. Pulling the soundtrack out of a clip
       is neither, and making people pick a pad bank and a target model to do
       it was asking them to answer questions that have nothing to do with
       what they came for.

       The machinery underneath is the same machinery: the same decode with
       the same real-time fallback, the same resampler, the same options and
       the same WAV encoder. What differs is the defaults — everything off,
       rate left alone — because a stripper's job is to hand back what was in
       the file, not an opinion about it.
       ------------------------------------------------------------------ */
    var stItems = [];
    var stRows = $('stRows'), stWrap = $('stWrap'), stStatus = $('stStatus'), stSaveAll = $('stSaveAll');

    function stOpts() {
        return {
            normalize: $('stNormalize').checked,
            trim: $('stTrim').checked,
            mono: $('stMono').checked,
            fade: $('stFade').checked
        };
    }
    /**
     * 0 in the menu means "leave it alone" — which is the rate the buffer is
     * already at, and that is the browser's audio rate, not the file's.
     * decodeAudioData resamples everything to the AudioContext on the way in,
     * and the real-time path captures at it, so the source's own rate is gone
     * before this page ever sees a sample. The menu says so rather than
     * implying otherwise.
     */
    function stRateFor(item) {
        var chosen = parseInt($('stRate').value, 10) || 0;
        return chosen || (item.buffer ? item.buffer.sampleRate : 48000);
    }

    /** Fill in the decoded rate once there is something decoded to ask. */
    function stNameTheRate() {
        var o = $('stRate').options[0];
        var r = 0;
        for (var i = 0; i < stItems.length && !r; i++) {
            if (stItems[i].buffer) r = stItems[i].buffer.sampleRate;
        }
        o.textContent = r ? 'Leave as decoded \u2014 ' + (r / 1000) + ' kHz' : 'Leave as decoded';
    }

    /* ------------------------------------------------------------------
       Links, and the thing people actually mean by them

       A direct link to a media file works when the host lets another site
       read it. Plenty do — Wikimedia and archive.org send
       access-control-allow-origin — and plenty do not, in which case neither
       fetch nor a media element can get at the sound, and the honest answer
       is to say so rather than to fail vaguely.

       YouTube and the rest are a different matter, and no amount of effort
       here would change it: the audio sits behind short-lived signed URLs on
       a host that shares nothing with other sites, so a page served from
       somewhere else cannot reach it. Rather than pretend, those links are
       recognised and pointed at the thing that does work — recording the tab
       while it plays, which the browser offers on purpose and asks the
       viewer's permission for every time.
       ------------------------------------------------------------------ */
    var WALLED = [
        [/(^|\.)youtube\.com$|(^|\.)youtu\.be$/, 'YouTube'],
        [/(^|\.)vimeo\.com$/, 'Vimeo'],
        [/(^|\.)soundcloud\.com$/, 'SoundCloud'],
        [/(^|\.)spotify\.com$/, 'Spotify'],
        [/(^|\.)bandcamp\.com$/, 'Bandcamp'],
        [/(^|\.)mixcloud\.com$/, 'Mixcloud'],
        [/(^|\.)tiktok\.com$/, 'TikTok'],
        [/(^|\.)instagram\.com$/, 'Instagram'],
        [/(^|\.)facebook\.com$|(^|\.)fb\.watch$/, 'Facebook'],
        [/(^|\.)twitter\.com$|(^|\.)x\.com$/, 'X'],
        [/(^|\.)twitch\.tv$/, 'Twitch'],
        [/(^|\.)dailymotion\.com$/, 'Dailymotion'],
        [/(^|\.)reddit\.com$/, 'Reddit']
    ];
    function walledSite(host) {
        host = String(host || '').toLowerCase().replace(/^www\./, '');
        for (var i = 0; i < WALLED.length; i++) if (WALLED[i][0].test(host)) return WALLED[i][1];
        return null;
    }

    /** A usable name out of a URL's last path segment. */
    function nameFromUrl(u) {
        var last = '';
        try { last = decodeURIComponent((u.pathname || '').split('/').filter(Boolean).pop() || ''); }
        catch (e) { last = (u.pathname || '').split('/').filter(Boolean).pop() || ''; }
        if (!last || last.indexOf('.') < 0) last = (u.hostname || 'link').replace(/^www\./, '');
        return last;
    }

    /**
     * A name for a rip. nameFromUrl() wants a filename at the end of a path
     * and a page link has none, so YouTube and the rest all came out called
     * after their hostname. The id is the part that tells two of them apart.
     */
    function ripName(u, site) {
        var id = '';
        try { id = u.searchParams.get('v') || ''; } catch (e) { id = ''; }
        if (!id) id = (u.pathname || '').split('/').filter(Boolean).pop() || '';
        id = id.replace(/\.[A-Za-z0-9]{1,5}$/, '')
               .replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
        var base = String(site || (u.hostname || 'link').replace(/^www\./, ''))
            .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
        return (id ? base + '-' + id : base) + '.wav';
    }

    /**
     * Say something about a link, next to the link box. The status line down
     * in Save is kept in step for anything watching it, but it is not where
     * someone who just pressed Fetch is looking.
     */
    function stSay(msg, bad) {
        var note = $('stUrlNote');
        note.textContent = msg;
        note.classList.remove('hidden');
        note.classList.toggle('bad', !!bad);
        stStatus.textContent = msg;
    }

    /* ------------------------------------------------------------------
       The audio service

       Everything else on this page runs in the browser, and that is the
       point of it. This one thing cannot: the sites people actually want
       to sample from hand their audio out on signed links that no other
       origin may read, and no amount of work here changes that. A server
       can do it, so the page will use one if you have one — yours, at an
       address you type in, holding your key, seeing only the links you
       hand it. It stays optional and it stays last: anything the browser
       can do for itself, it still does for itself.
       ------------------------------------------------------------------ */
    /**
     * The service this site ships with. Nobody should have to find an address,
     * paste it in and keep a key to take the audio off a link — that is a sign
     * in by another name, and the whole point of the page is that it is not one
     * of those. It is named here, in the open, because it is not a secret: it
     * only answers this site, and it limits how much any one address may ask of
     * it. Someone running their own writes it into the box below and that wins.
     */
    var SERVICE_BUILT_IN = 'https://vst-library.fly.dev';

    /*
     * A saved address is used only when it is a whole address: https:// and a
     * host, or http:// on this computer. Before, a saved address with no
     * https:// (or with a typo) was fetched as a page of this site, GitHub
     * answered 404, and every link failed with "HTTP 404". Now such an address
     * is set aside, the summary line says so, and the built-in service is used.
     * Returns the clean address, '' when nothing is saved, or null when what is
     * saved is not an address.
     */
    function svcAddr(raw) {
        var str = String(raw || '').trim().replace(/\/+$/, '');
        if (!str) return '';
        try {
            var u = new URL(str);
            var local = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(u.hostname);
            if (u.protocol === 'https:' || (u.protocol === 'http:' && local)) {
                return (u.origin + u.pathname).replace(/\/+$/, '');
            }
        } catch (e) {}
        return null;
    }
    function svcCfg() {
        var raw = '', key = '';
        try {
            raw = localStorage.getItem('lucid.svc.url') || '';
            key = localStorage.getItem('lucid.svc.key') || '';
        } catch (e) {}
        var addr = svcAddr(raw);
        if (addr) return { url: addr, key: key, mine: true };
        var ignored = addr === null ? raw.trim() : '';
        // Opting out of the built-in one sends nothing anywhere, and puts the
        // older ways back: links the browser can read still work, and a tab
        // can still be recorded where the browser allows it.
        var off = false;
        try { off = localStorage.getItem('lucid.svc.off') === '1'; } catch (e) {}
        if (off) return { url: '', key: '', mine: false, off: true, ignored: ignored };
        // The key belongs to the address that was set aside, so it is not sent.
        return { url: SERVICE_BUILT_IN, key: '', mine: false, ignored: ignored };
    }
    /** Says which address gave a bad answer, and what a 404 from it means. */
    function svcFail(cfg, status, said) {
        if (said) return said;
        var who = (cfg.mine ? 'Your service at ' : 'The audio service at ') + cfg.url.replace(/^https?:\/\//, '');
        return who + ' answered HTTP ' + status + (status === 404
            ? ', so that address is not an audio service. Open Audio service below and clear the address.'
            : '.');
    }
    function haveService() { return !!svcCfg().url; }

    /** Pull one link's audio through the service and decode it here. */
    function stFromService(item) {
        var cfg = svcCfg();
        var url = cfg.url + '/rip?format=m4a&url=' + encodeURIComponent(item.url);
        var opts = { headers: {} };
        if (cfg.key) opts.headers.authorization = 'Bearer ' + cfg.key;
        item.status = cfg.mine ? 'asking your service\u2026' : 'fetching the audio\u2026';
        stRender();

        // The service sleeps when nobody is sampling and wakes on the first
        // request, so the first one after a quiet spell can be refused before
        // it is up. One retry, once, a second and a half later. A browser
        // reports every one of these \u2014 asleep, offline, blocked, no such host
        // \u2014 as the same bare "Failed to fetch", so the message says what can
        // actually be done about it rather than repeating that.
        // Free hosting sleeps, and wakes slowly \u2014 some of it takes the better
        // part of a minute to answer the first request after a quiet spell.
        // Giving up after one try would make a working service look broken to
        // whoever happened to arrive first. So it keeps asking for a while,
        // and says what it is doing: a counter that is climbing is the
        // difference between "waiting" and "nothing is happening".
        var WAKE_FOR = 90;                 // seconds
        var began = Date.now();
        function ask() {
            return fetch(url, opts).catch(function () {
                var waited = (Date.now() - began) / 1000;
                if (waited > WAKE_FOR) {
                    throw new Error(cfg.mine
                        ? 'Your service did not answer in ' + WAKE_FOR + ' seconds. Check it is ' +
                          'running and that it allows this site as an origin.'
                        : 'The audio service did not answer. It may be down rather than asleep ' +
                          '\u2014 try again in a few minutes.');
                }
                var secs = Math.round(waited);
                item.status = 'waking the service\u2026 ' + Math.floor(secs / 60) + ':' +
                    (secs % 60 < 10 ? '0' : '') + (secs % 60);
                stRender();
                if (secs > 4) {
                    stSay('Waking the audio service \u2014 it sleeps when nobody is sampling, and ' +
                        'the first clip after that can take a minute. It stays awake afterwards.');
                }
                return new Promise(function (go) { setTimeout(go, 3000); }).then(ask);
            });
        }

        return ask().then(function (r) {
            if (!r.ok) {
                return r.json().catch(function () { return {}; }).then(function (j) {
                    throw new Error(svcFail(cfg, r.status, j && j.error));
                });
            }
            var title = '';
            try { title = decodeURIComponent(r.headers.get('x-rip-title') || ''); } catch (e) {}
            if (title) item.name = title + '.wav';
            var total = Number(r.headers.get('content-length') || 0);
            if (!r.body || !total || !r.body.getReader) return r.arrayBuffer();

            // A rip off a long set is worth watching arrive.
            var reader = r.body.getReader(), chunks = [], got = 0, shown = -1;
            return (function pump() {
                return reader.read().then(function (res) {
                    if (res.done) {
                        var all = new Uint8Array(got), at = 0;
                        for (var i = 0; i < chunks.length; i++) { all.set(chunks[i], at); at += chunks[i].length; }
                        return all.buffer;
                    }
                    chunks.push(res.value); got += res.value.length;
                    var pct = Math.round(got / total * 100);
                    if (pct !== shown) { shown = pct; item.status = 'downloading\u2026 ' + pct + '%'; stRender(); }
                    return pump();
                });
            })();
        }).then(decode);
    }

    /** The service's answer, settled into the row either way. */
    function stServiceInto(item, why) {
        return stFromService(item).then(function (buf) {
            item.error = null; item.rip = false; item.armed = false;
            stSettled(item, buf);
            if (item.buffer) stSay('Got ' + item.name + ' \u2014 ' + fmtTime(item.buffer.duration) + '.');
            return true;
        }).catch(function (err) {
            item.error = (err && err.message) ||
                (svcCfg().mine ? 'Your service could not get that.'
                               : 'The audio service could not get that.');
            // Not stCanRecord(): once there is a service, a failure from it is
            // the answer, and the tab-recording ceremony is not a consolation
            // prize to fall back on.
            item.rip = stOfferRecord();
            item.status = item.rip ? 'needs the tab' : null;
            stRender();
            stSay((why ? why + ' ' : '') + item.error +
                (item.rip ? ' You can still press Rip and record it playing.' : ''), true);
            return false;
        });
    }

    /** The settings box: remembered here, checked on demand, never sent on. */
    function svcWire() {
        var urlIn = $('stSvcUrl'), keyIn = $('stSvcKey'), cfg = svcCfg();
        // The built-in one is shown as a placeholder rather than filled in, so
        // the box reads as "nothing to do here unless you want to" instead of
        // as a setting someone has to approve.
        urlIn.placeholder = SERVICE_BUILT_IN + '  (built in — leave empty to use it)';
        if (cfg.mine) { urlIn.value = cfg.url; keyIn.value = cfg.key; }
        else if (cfg.ignored) urlIn.value = cfg.ignored;   // shown, so it can be cleared
        svcSummary();
        function save() {
            try {
                localStorage.setItem('lucid.svc.url', urlIn.value.trim().replace(/\/+$/, ''));
                localStorage.setItem('lucid.svc.key', keyIn.value);
            } catch (e) {}
            svcSummary();
        }
        var offBox = $('stSvcOff');
        if (offBox) {
            try { offBox.checked = localStorage.getItem('lucid.svc.off') === '1'; } catch (e) {}
            offBox.addEventListener('change', function () {
                try { localStorage.setItem('lucid.svc.off', offBox.checked ? '1' : '0'); } catch (e) {}
                svcSummary();
                stShowRecordRow();
            });
        }
        urlIn.addEventListener('change', save);
        keyIn.addEventListener('change', save);
        urlIn.addEventListener('keydown', function (e) { if (e.key === 'Enter') { save(); svcCheck(); } });
        $('stSvcCheck').addEventListener('click', function () { save(); svcCheck(); });
        // Open it where it is the only way through. On desktop Chrome a tab
        // can be recorded, so the service is a nicety and stays folded away;
        // on a phone it is the whole answer, and folded away is as good as
        // absent.
        // It no longer opens itself: there is nothing in it anyone has to do.
        $('stSvc').open = false;
        stShowRecordRow();
    }
    function svcSummary() {
        // Built from text nodes: the saved address is shown as typed, so it
        // must never be read as markup.
        var cfg = svcCfg(), el = $('stSvcSummary');
        var on = document.createElement('span');
        on.className = 'svc-on';
        el.textContent = 'Audio service \u2014 ';
        if (cfg.mine) {
            on.textContent = 'yours';
            el.append(on, ', at ' + cfg.url.replace(/^https?:\/\//, ''));
        } else if (cfg.off) {
            el.append('off');
        } else {
            on.textContent = 'built in';
            el.append(on, cfg.ignored
                ? ' (the saved address \u201c' + cfg.ignored + '\u201d is not a full https:// address, so it is not used)'
                : ', nothing to set up');
        }
    }
    function svcCheck() {
        var cfg = svcCfg();
        if (cfg.ignored) {
            stSay('\u201c' + cfg.ignored + '\u201d is not a full address. It must start with https://. ' +
                'Leave the box empty to use the built-in service.', true);
            return;
        }
        if (!cfg.url) { stSay('The audio service is switched off. Untick the box to use it again.', true); return; }
        stSay('Checking ' + cfg.url + '\u2026');
        var opts = { headers: {} };
        if (cfg.key) opts.headers.authorization = 'Bearer ' + cfg.key;
        fetch(cfg.url + '/health', opts).then(function (r) {
            if (!r.ok) throw new Error(svcFail(cfg, r.status, ''));
            return r.json();
        }).then(function (h) {
            if (!h || !h.ok) throw new Error('It answered, but yt-dlp or ffmpeg is missing there.');
            if (h.needsToken && h.keyOk === false) {
                stSay('Your service is running, but that key is not the one it wants.', true);
                return;
            }
            stSay((cfg.mine ? 'Your service is up' : 'The built-in audio service is up') + ' \u2014 yt-dlp ' + (h.ytdlp || '?') + ', up to ' +
                Math.round((h.maxSeconds || 0) / 60) + ' minutes a clip. Links this browser cannot ' +
                'read will go to it from now on.');
        }).catch(function (err) {
            stSay(cfg.mine
                ? 'Could not reach your service. ' + ((err && err.message) || '') +
                  ' Check the address, that it is running, and that it allows this site as an origin.'
                : 'Could not reach the built-in audio service. ' + ((err && err.message) || '') +
                  ' It may be asleep: press Check again in a minute.', true);
        });
    }

    /* ------------------------------------------------------------------
       Playlists, and the streams they point at

       Winamp's Ctrl+L took a URL and played it, and most of what people
       pasted into it was a .pls or an .m3u from a station's web page,
       pointing at a Shoutcast stream. Winamp was a program: it opened a
       socket and read bytes, with no origin and no rules about whose
       bytes they were. A page cannot do that part. It can do the rest.

       Two things were wrong here. A playlist is text, not audio, so it
       failed to decode and was reported as the host refusing to share it
       — which it had not. And a stream never ends, so asking for the
       whole body never came back: the row said "fetching…" until the tab
       was closed. A stream is not downloaded, it is taken from, for as
       long as you want it.
       ------------------------------------------------------------------ */
    var STREAM_MAX = 300;        // seconds; bounded, because it never stops on its own

    /**
     * An error about what the link *is*, rather than about reaching it. These
     * are already the whole answer, so they are not retried by playing the
     * link in an element and recording it: that only replaces a true message
     * with a vaguer one.
     */
    function plainly(msg) { var e = new Error(msg); e.plain = true; return e; }

    function looksLikePlaylist(url, ct) {
        return /\.(pls|m3u|m3u8|asx|xspf)(\?|#|$)/i.test(url) ||
               /scpls|mpegurl|x-mpegurl|xspf|ms-asf|video\/x-ms-asf/.test(ct);
    }
    function isHls(text) { return /#EXT-X-(TARGETDURATION|STREAM-INF|MEDIA-SEQUENCE)/i.test(text); }
    function firstUrlIn(text) {
        var m = text.match(/^[ \t]*File\d*[ \t]*=[ \t]*(\S+)/im);          // .pls
        if (m) return m[1];
        m = text.match(/<ref\b[^>]*\bhref\s*=\s*["']([^"']+)/i);            // .asx
        if (m) return m[1];
        m = text.match(/<location>\s*([^<\s]+)/i);                          // .xspf
        if (m) return m[1];
        var lines = text.split(/\r?\n/);                                    // .m3u
        for (var i = 0; i < lines.length; i++) {
            var l = lines[i].trim();
            // Not every line that is not a comment is an entry: a .pls whose
            // entries are gone still has "[playlist]" and "NumberOfEntries=0"
            // in it, and taking the first of those as a URL asks the host for
            // /[playlist] and then blames the host for the answer.
            if (!l || l.charAt(0) === '#' || l.charAt(0) === '[') continue;
            if (/^[A-Za-z]\w*\s*=/.test(l)) continue;
            return l;
        }
        return null;
    }
    function playlistTitle(text) {
        var m = text.match(/^[ \t]*Title\d*[ \t]*=[ \t]*(.+)$/im) ||
                text.match(/#EXTINF\s*:\s*-?\d+\s*,\s*(.+)$/im) ||
                text.match(/<title>\s*([^<]+)/i);
        return m ? m[1].trim() : '';
    }

    /**
     * Take from a stream until it stops, you stop it, or the cap. The same
     * path handles a finite body sent without a length: that one simply ends
     * by itself, which is the first of those three.
     */
    function stTakeStream(item, res) {
        var reader = res.body.getReader();
        var chunks = [], got = 0, started = Date.now(), stopped = false, tick = 0;
        item.streaming = true;
        item.stopStream = function () { stopped = true; };
        item.abort = function () { stopped = true; try { reader.cancel(); } catch (e) {} };
        stRender();

        return new Promise(function (resolve, reject) {
            function done(err) {
                clearInterval(tick);
                item.streaming = false; item.stopStream = null; item.abort = null;
                try { reader.cancel(); } catch (e) {}
                if (err && !got) return reject(err);
                if (!got) return reject(plainly('Nothing came off that stream.'));
                var all = new Uint8Array(got), at = 0;
                for (var i = 0; i < chunks.length; i++) { all.set(chunks[i], at); at += chunks[i].length; }
                resolve(all.buffer);
            }
            tick = setInterval(function () {
                if (!item.streaming) return;
                var secs = Math.floor((Date.now() - started) / 1000);
                item.status = 'taking it\u2026 ' + Math.floor(secs / 60) + ':' +
                    (secs % 60 < 10 ? '0' : '') + (secs % 60) + ' \u00b7 ' +
                    Math.round(got / 1024) + ' KB';
                stRender();
            }, 500);
            (function pump() {
                if (stopped) return done(null);
                reader.read().then(function (r) {
                    if (stopped) return done(null);
                    if (r.done) return done(null);
                    chunks.push(r.value); got += r.value.length;
                    if ((Date.now() - started) / 1000 >= STREAM_MAX) return done(null);
                    pump();
                }).catch(function (e) { done(e); });
            })();
        });
    }

    /** One link's bytes, following a playlist to the thing it points at. */
    function stReadLink(item, url, hop) {
        return fetch(url, { mode: 'cors' }).then(function (r) {
            if (!r.ok) throw new Error('HTTP ' + r.status);
            var ct = (r.headers.get('content-type') || '').toLowerCase();

            if (looksLikePlaylist(url, ct)) {
                if (hop >= 2) throw plainly('That playlist points at another playlist, and that at another.');
                return r.text().then(function (text) {
                    if (isHls(text)) throw new Error('HLS');
                    var next = firstUrlIn(text);
                    if (!next) throw plainly('That playlist has nothing playable in it.');
                    var title = playlistTitle(text);
                    if (title) item.name = title + '.wav';
                    stSay('Following ' + (title || 'that playlist') + '\u2026');
                    return stReadLink(item, new URL(next, url).href, hop + 1);
                });
            }

            // icy-* is how a Shoutcast or Icecast server introduces itself.
            // It only reaches us if the station exposes it, so it is a bonus
            // rather than the test for whether this is a stream.
            var icy = r.headers.get('icy-name');
            if (icy && hop === 0) item.name = icy + '.wav';
            if (!r.headers.get('content-length') && r.body && r.body.getReader) {
                return stTakeStream(item, r);
            }
            return r.arrayBuffer();
        });
    }

    function stAddUrl(raw) {
        var text = String(raw || '').trim();
        if (!text) return;
        if (!/^https?:\/\//i.test(text)) text = 'https://' + text;
        var u;
        try { u = new URL(text); } catch (e) { u = null; }
        // new URL() is forgiving enough to accept "https://not a link at all",
        // which would otherwise sit in the list as a row that fetches nothing.
        if (!u || !u.hostname || u.hostname.indexOf('.') < 0 || /\s/.test(u.hostname)) {
            stSay('That does not look like a link.', true);
            return;
        }

        var site = walledSite(u.hostname);
        if (site && haveService()) {
            var svcItem = {
                file: null, url: text, name: ripName(u, site), status: 'asking your service\u2026',
                error: null, buffer: null, video: false, abort: null, saving: false, fresh: true
            };
            stItems.push(svcItem);
            stRender();
            stSay((svcCfg().mine ? 'Asking your service for ' : 'Fetching from ') + site + '\u2026');
            stServiceInto(svcItem, site + ' will not hand it to a browser, and');
            return;
        }
        if (site && !stOfferRecord()) {
            // textContent, not innerHTML: this page has no escaper, and a
            // status line is not worth introducing one for.
            // Reached only with no service to ask — either turned off here, or
            // emptied out of the build. Saying it "is not answering" when
            // someone switched it off themselves sends them looking for a
            // fault that does not exist.
            stSay(site + ' will not hand its audio to a browser, and ' + (svcCfg().off
                ? 'the site’s service is switched off below, so there is nothing to ask. ' +
                  'Untick that, or save the file elsewhere and choose it above.'
                : 'there is no audio service to ask. Save the file elsewhere and choose it ' +
                  'above, or run the service in this site’s repository.'), true);
            $('stSvc').open = true;
            return;
        }
        if (site) {
            // Not an error and not a dead end: the row offers Rip, which opens
            // the link in its own tab and records it playing. That is slower
            // than reading a file and it is the only thing that works here, so
            // it is offered as the normal way rather than as a consolation.
            stItems.push({
                file: null, url: text, name: ripName(u, site), status: 'needs the tab', error: null,
                buffer: null, video: false, abort: null, saving: false, rip: true, armed: false,
                fresh: true
            });
            stRender();
            stSay(site + ' keeps its audio behind signed links no other site can read, so this one ' +
                'gets ripped instead \u2014 press Rip on the row below. It plays in a tab and is ' +
                'recorded in real time: a four-minute track takes four minutes.');
            return;
        }

        var item = {
            file: null, url: text, name: nameFromUrl(u), status: 'fetching\u2026', error: null,
            buffer: null, video: AV_EXT.test(u.pathname || ''), abort: null, saving: false,
            fresh: true
        };
        stItems.push(item);
        stRender();
        stSay('Fetching ' + item.name + '\u2026');

        stReadLink(item, text, 0)
            .then(decode)
            .then(function (buf) {
                stSettled(item, buf);
                if (item.buffer) stSay('Read ' + item.name + ' \u2014 ' + fmtTime(item.buffer.duration) + '.');
            })
            .catch(function (err) {
                if (err && err.message === 'HLS') {
                    if (haveService()) { stServiceInto(item, 'That is an HLS stream, which a browser cannot piece together, so'); return; }
                    item.error = 'That is an HLS stream \u2014 a list of segments rather than audio.';
                    item.status = null; item.rip = stOfferRecord();
                    if (item.rip) item.status = 'needs the tab';
                    stRender();
                    stSay('That is an HLS stream: a list of segments rather than one piece of audio. ' +
                        'The audio service handles these; a browser on its own cannot.', true);
                    return;
                }
                if (err && err.plain) {
                    item.error = err.message;
                    item.status = null;
                    stRender();
                    stSay(err.message, true);
                    return;
                }
                var httpish = err && /^HTTP \d+$/.test(err.message || '');
                if (httpish) {
                    if (haveService()) {
                        stServiceInto(item, 'The link answered ' + err.message + ' here, and');
                        return;
                    }
                    item.error = 'The link answered ' + err.message + '.';
                    item.rip = stOfferRecord();
                    item.status = item.rip ? 'needs the tab' : null;
                    stRender();
                    stSay('The link answered ' + err.message + '.' +
                        (item.rip ? ' You can still press Rip and record it playing.' : ''), true);
                    return;
                }
                if (haveService()) {
                    // The host would not let this browser read it. A service
                    // is not another origin to them; it is just a client.
                    stServiceInto(item, 'This browser could not read it, and');
                    return;
                }
                // Either the host would not let us read it, or we read it and
                // could not decode it in one go. The element tells the two
                // apart by succeeding or failing.
                item.status = 'reading in real time\u2026';
                stRender();
                captureFromMedia(item, function (frac) {
                    item.status = 'reading\u2026 ' + Math.round(frac * 100) + '%';
                    stRender();
                }).then(function (buf) { stSettled(item, buf); })
                  .catch(function (e2) {
                      // Whatever went wrong reading it, a browser can still
                      // play it in a tab, and a tab can be recorded.
                      item.error = (e2 && e2.message) ||
                          'That link could not be read from here.';
                      item.rip = stOfferRecord();
                      item.status = item.rip ? 'needs the tab' : null;
                      stRender();
                      stSay(item.error + (item.rip
                          ? ' Press Rip on the row below to play it in a tab and record it.'
                          : ' Save the file first, then drop it in the box above.'), true);
                  });
            });
    }

    /* ---- recording whatever is playing ----
       getDisplayMedia is the browser's own answer to "capture what I am
       watching": it will not hand over a tab's sound without the viewer
       picking that tab and ticking the box, every time. Chrome and Edge share
       tab audio; Firefox and Safari do not, so the button only appears where
       it can work. Video has to be asked for — there is no audio-only form of
       the picker — and the video track is dropped the moment it arrives. */
    var recording = null;

    /** Whether this browser is able to record a tab at all. */
    function stCanRecord() {
        return !!(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia);
    }

    /**
     * Whether to offer it. Recording a tab means opening the link somewhere
     * else, pressing play, coming back, picking the tab, sharing its audio and
     * waiting out the whole track in real time. It exists because without a
     * service there is no other way. With one, a link is bytes in a few
     * seconds, and leaving the ceremony on screen next to that is offering a
     * worse answer to a question already answered.
     */
    function stOfferRecord() { return stCanRecord() && !haveService(); }

    /** The Record row follows the setting, not just the page load. */
    function stShowRecordRow() {
        var row = $('stRecRow');
        if (row) row.style.display = stOfferRecord() ? '' : 'none';
    }

    /* A rip stops itself. Dead air once the sound has played means the thing
       being recorded has finished, and leaving someone to notice that and come
       back to press Stop was most of what made this a chore. It takes a long
       run of quiet to count: a breakdown in a track is not silent, a finished
       video is. */
    var LIVE_FLOOR = 0.0025;      // about -52 dBFS
    var SILENCE_STOP = 6;         // seconds of quiet, once audio has been heard
    var NEVER_HEARD_STOP = 25;    // seconds of nothing at all, before giving up

    /** Twelve blocks of level, so a rip that is hearing nothing looks like it. */
    function meterBar(level) {
        var n = Math.max(0, Math.min(12, Math.round(Math.sqrt(level) * 12)));
        return new Array(n + 1).join('\u2588') + new Array(12 - n + 1).join('\u00b7');
    }

    /**
     * The recording with the dead air at both ends taken off — the gap between
     * pressing record and pressing play, and whatever ran on after the end.
     * That is an artifact of the method, not content, so it goes without being
     * asked; the Trim option in the panel stays a separate, deliberate choice.
     */
    function stTrimRip(buf) {
        var chans = channelsOf(buf);
        var b = contentBounds(chans, buf.length, buf.sampleRate);
        if (!b) return null;                                   // silence throughout
        var len = b.end - b.start;
        if (len < 1) return null;
        if (b.start === 0 && b.end === buf.length) return buf;
        var out = ctx().createBuffer(buf.numberOfChannels, len, buf.sampleRate);
        for (var ch = 0; ch < buf.numberOfChannels; ch++) {
            out.getChannelData(ch).set(chans[ch].subarray(b.start, b.end));
        }
        return out;
    }

    function stStopRecording() {
        if (!recording) return;
        var r = recording;
        recording = null;
        clearInterval(r.tick);
        if (r.proc) { r.proc.onaudioprocess = null; try { r.proc.disconnect(); } catch (e) {} }
        if (r.src) { try { r.src.disconnect(); } catch (e) {} }
        if (r.sink) { try { r.sink.disconnect(); } catch (e) {} }
        r.stream.getTracks().forEach(function (t) { try { t.stop(); } catch (e) {} });
        $('stRecord').classList.remove('recording');
        $('stRecord').textContent = 'Record what\u2019s playing';

        if (!r.frames || !r.heard) {
            if (r.bound) { r.bound.status = 'needs the tab'; r.bound.armed = false; }
            stRender();
            stStatus.textContent = 'No sound came through. In the picker choose a tab \u2014 not a ' +
                'window, not a screen \u2014 and tick the box that shares that tab\u2019s audio. ' +
                'Then press play in it.';
            return;
        }
        var c = ctx();
        var raw = c.createBuffer(2, r.frames, c.sampleRate);
        var L = raw.getChannelData(0), R = raw.getChannelData(1);
        for (var i = 0, at = 0; i < r.left.length; i++) {
            L.set(r.left[i], at); R.set(r.right[i], at); at += r.left[i].length;
        }
        var buf = stTrimRip(raw);

        // A rip lands back in the row the link made, so it keeps the link's
        // name. A bare recording has no row yet and gets one.
        var item = r.bound;
        if (item) { item.rip = false; item.armed = false; item.status = null; item.error = null; }
        else {
            item = {
                file: null, url: null, name: 'recording-' + (++recCount) + '.wav', status: null,
                error: null, buffer: null, video: false, abort: null, saving: false
            };
            stItems.push(item);
        }
        if (!buf) {
            item.error = 'Only silence came through. Pick the tab that is playing, and tick the ' +
                'box that shares its audio.';
            if (r.bound) item.rip = stOfferRecord();
            item.status = item.rip ? 'needs the tab' : null;
            stRender();
            return;
        }
        stSettled(item, buf);
        stStatus.textContent = (r.auto ? 'Stopped itself when the sound ended. ' : '') +
            (r.bound ? 'Ripped ' : 'Recorded ') + fmtTime(buf.duration) + '.';
    }
    var recCount = 0;

    /** Open the link in its own tab, then wait to be pointed at that tab. */
    function stArmRip(item) {
        var opened = null;
        try { opened = window.open(item.url, '_blank'); } catch (e) { opened = null; }
        item.armed = true;
        item.status = 'waiting for the tab';
        stRender();
        stSay(opened
            ? 'Opened in a new tab. Start it playing there, come back here, then press ' +
              '\u201cPick the tab\u201d and choose that tab \u2014 with its audio shared.'
            : 'Your browser blocked the new tab. Open the link yourself, start it playing, ' +
              'then press \u201cPick the tab\u201d.', !opened);
    }

    function stStartRecording(bound) {
        if (recording) { stStopRecording(); return; }
        var c = ctx();
        if (c.state === 'suspended') { try { c.resume(); } catch (e) {} }

        navigator.mediaDevices.getDisplayMedia({
            video: true, audio: true,
            // there is no audio-only picker; these only narrow what it offers
            selfBrowserSurface: 'exclude', systemAudio: 'include'
        }).then(function (stream) {
            var audio = stream.getAudioTracks();
            if (!audio.length) {
                stream.getTracks().forEach(function (t) { try { t.stop(); } catch (e) {} });
                stStatus.textContent = 'That share had no audio in it. Pick a tab rather than a ' +
                    'window or a screen, and tick the box that shares its sound.';
                return;
            }
            // The video track used to be stopped here, on the reasoning that a
            // rip wants no pictures. A tab share is one capture session, not
            // two streams: stopping its video ends the share, and the audio
            // goes with it. The recording then sat at "recording…" for ever,
            // because nothing was arriving to stop it either. The track stays
            // open and simply goes unread; it is stopped with the rest at the
            // end. The browser's own "Stop sharing" bar is the other way out,
            // so both tracks are watched for it.

            var r = {
                stream: stream, left: [], right: [], frames: 0, started: Date.now(), tick: 0,
                bound: bound || null, heard: false, quiet: 0, auto: false, tickPeak: 0
            };
            r.src = c.createMediaStreamSource(stream);
            r.proc = c.createScriptProcessor(4096, 2, 2);
            r.sink = c.createGain();
            r.sink.gain.value = 0;        // no feedback loop out of the speakers
            r.proc.onaudioprocess = function (ev) {
                if (!recording) return;
                var ib = ev.inputBuffer;
                var left = ib.getChannelData(0);
                var right = ib.getChannelData(ib.numberOfChannels > 1 ? 1 : 0);
                r.left.push(new Float32Array(left));
                r.right.push(new Float32Array(right));
                r.frames += ib.length;

                var peak = 0, a;
                for (var i = 0; i < ib.length; i++) {
                    a = left[i] < 0 ? -left[i] : left[i];   if (a > peak) peak = a;
                    a = right[i] < 0 ? -right[i] : right[i]; if (a > peak) peak = a;
                }
                if (peak > r.tickPeak) r.tickPeak = peak;
                if (peak > LIVE_FLOOR) { r.heard = true; r.quiet = 0; }
                else {
                    r.quiet += ib.length;
                    // Once it has played, a long quiet means it has finished.
                    // Before it has played at all, a long quiet means nothing
                    // is coming — the wrong surface was picked, or the box
                    // that shares the tab's sound was left unticked — and
                    // sitting on "recording…" for ever is the worst answer to
                    // that. Either way it stops and says which happened.
                    var limit = c.sampleRate * (r.heard ? SILENCE_STOP : NEVER_HEARD_STOP);
                    if (r.quiet > limit) { r.auto = true; stStopRecording(); return; }
                }
                if (r.frames > c.sampleRate * CAPTURE_MAX) stStopRecording();
            };
            r.src.connect(r.proc);
            r.proc.connect(r.sink);
            r.sink.connect(c.destination);

            // Stopping the share from the browser's own bar ends it too.
            stream.getTracks().forEach(function (t) {
                t.addEventListener('ended', function () { stStopRecording(); });
            });

            recording = r;
            if (r.bound) r.bound.status = 'recording\u2026';
            $('stRecord').classList.add('recording');
            r.tick = setInterval(function () {
                if (!recording) return;
                var secs = Math.floor((Date.now() - r.started) / 1000);
                var mmss = Math.floor(secs / 60) + ':' + (secs % 60 < 10 ? '0' : '') + (secs % 60);
                $('stRecord').textContent = 'Stop \u00b7 ' + mmss;
                var lvl = r.tickPeak; r.tickPeak = 0;
                stStatus.textContent = 'Recording ' + mmss + '  ' + meterBar(lvl) + '  ' + (r.heard
                    ? 'hearing it \u2014 this stops itself once the sound ends.'
                    : 'no sound yet. Is it playing, and did you tick the box that shares that ' +
                      'tab\u2019s audio?');
            }, 250);
            stRender();
            stStatus.textContent = r.bound
                ? 'Recording. Press play in the other tab if you have not already \u2014 this stops ' +
                  'itself once the sound ends, and trims the quiet off both ends.'
                : 'Recording. Press play in the other tab; this stops itself once the sound ends.';
        }).catch(function (err) {
            if (err && err.name === 'NotAllowedError') {
                stStatus.textContent = 'Nothing was shared.';
            } else {
                stStatus.textContent = 'This browser would not share a tab\u2019s audio. ' +
                    'Chrome and Edge can; Firefox and Safari cannot.';
            }
        });
    }

    function stAdd(fileList) {
        var incoming = Array.prototype.slice.call(fileList).filter(function (f) { return f.size > 0; });
        if (!incoming.length) return;
        incoming.forEach(function (file) {
            var item = {
                file: file, name: file.name, status: 'reading…', error: null, buffer: null,
                video: looksLikeVideo(file), abort: null, saving: false
            };
            stItems.push(item);
            stLoad(item);
        });
        stRender();
    }

    function stLoad(item) {
        item.file.arrayBuffer()
            .then(decode)
            .then(function (buf) { stSettled(item, buf); })
            .catch(function () {
                if (!mightPlay(item.file)) {
                    item.error = 'This browser could not decode that file.';
                    item.status = null; stRender(); return;
                }
                item.status = 'stripping audio…';
                stRender();
                captureFromMedia(item, function (frac) {
                    item.status = 'stripping audio… ' + Math.round(frac * 100) + '%';
                    stRender();
                }).then(function (buf) { stSettled(item, buf); })
                  .catch(function (err) {
                      item.error = (err && err.message) || 'Could not get any audio out of that.';
                      item.status = null; stRender();
                  });
            });
    }

    function stSettled(item, buffer) {
        if (peakOf(channelsOf(buffer), buffer.length) < 1e-7) {
            // Silence that was read is not a soundtrack that was missing, and
            // saying the second when it is the first sends people looking for
            // a problem in the wrong file.
            item.error = item.video
                ? 'That video\u2019s soundtrack came through as silence.'
                : 'That file is silent.';
            item.status = null; stRender(); return;
        }
        item.buffer = buffer; item.status = null; stRender();

        // A link is a request for a file, not for a row with a button on it.
        // Files chosen by hand are left alone: picking six of them and having
        // six downloads start by themselves is a different thing entirely.
        // It says so when it has done it. Without that the save's own redraw
        // replaces whatever the status line was saying — "Got it from your
        // service", "Stopped itself when the sound ended" — with the row
        // count, and the file appears with nothing accounting for it.
        if (item.url && !item.file && autoWav()) {
            stSave(item).then(function (saved) {
                if (saved) stSay('Saved ' + safeName(item.name) + '.');
            });
        }
    }

    /** Remembered, because it is a habit rather than a per-clip decision. */
    function autoWav() {
        var box = $('stAutoWav');
        return !!(box && box.checked);
    }
    function wireAutoWav() {
        var box = $('stAutoWav');
        if (!box) return;
        try {
            var saved = localStorage.getItem('lucid.autowav');
            if (saved === '0') box.checked = false;
            else if (saved === '1') box.checked = true;
        } catch (e) {}
        box.addEventListener('change', function () {
            try { localStorage.setItem('lucid.autowav', box.checked ? '1' : '0'); } catch (e) {}
        });
    }

    /** One clip's audio, as a plain WAV. */
    function stSave(item) {
        if (!item.buffer || item.saving) return Promise.resolve(false);
        var opts = stOpts(), rate = stRateFor(item);
        item.saving = true; stRender();
        return resample(item.buffer, rate, opts.mono).then(function (rendered) {
            var processed = applyOptions(rendered, opts);
            if (!processed) throw new Error('silent');
            var wav = encodeWavPlain(processed.channels, processed.length, rate);
            saveBlob(new Blob([wav.bytes], { type: 'audio/wav' }), safeName(item.name));
            item.saving = false; stRender();
            return true;
        }).catch(function (err) {
            item.saving = false; stRender();
            stStatus.textContent = (err && err.message === 'silent')
                ? safeName(item.name) + ' came out silent, so nothing was saved.'
                : 'Could not write a WAV for ' + item.name + '.';
            return false;
        });
    }

    function stSaveEvery() {
        var ready = stItems.filter(function (it) { return it.buffer; });
        if (!ready.length) return;
        stSaveAll.disabled = true;
        var n = 0;
        // One at a time with a breath in between: browsers treat a burst of
        // downloads as something to ask about, and some drop all but the first.
        var chain = Promise.resolve();
        ready.forEach(function (item, i) {
            chain = chain.then(function () {
                stStatus.textContent = 'Saving ' + (i + 1) + ' of ' + ready.length + '…';
                return stSave(item);
            }).then(function (ok) {
                if (ok) n++;
                return new Promise(function (r) { setTimeout(r, 400); });
            });
        });
        chain.then(function () {
            stStatus.textContent = 'Saved ' + n + ' WAV' + (n === 1 ? '' : 's') + '.';
            stSaveAll.disabled = false;
        });
    }

    /* ------------------------------------------------------------------
       The waveform

       A rip comes in at the length of whatever was playing, and most of it
       is not the part anyone wanted. Listening it back through to find the
       four bars worth keeping is the slow half of sampling, so the clip gets
       drawn instead: drag across the picture, hear only that, save only that.
       The buffer itself is never cut — every selection is a fresh slice off
       it, so you can take ten passes at the same recording.

       Peaks are computed one device pixel wide and cached, because the pass
       is over every sample in the clip and a ten-minute rip is twenty-six
       million of them per channel.
       ------------------------------------------------------------------ */
    var ed = {
        item: null, peaks: null, gain: 1, peak: 0, cols: 0, w: 0, h: 0, dpr: 1,
        sel: null,              // { a, b } in frames, either order while dragging
        drag: null,
        src: null, from: 0, startedAt: 0, raf: 0
    };

    function edEl(id) { return $(id); }
    function edOpen(item) {
        if (!item || !item.buffer) return;
        edStop();
        ed.item = item; ed.sel = null; ed.peaks = null;
        edEl('stEditor').classList.remove('hidden');
        edEl('edName').textContent = item.name;
        edFit();
        edDraw();
        stRender();
    }
    function edClose() {
        edStop();
        ed.item = null; ed.sel = null; ed.peaks = null;
        edEl('stEditor').classList.add('hidden');
        stRender();
    }
    function edOpenFor(item) { if (ed.item === item) edClose(); else edOpen(item); }

    function edFit() {
        var cv = edEl('edCanvas');
        var dpr = Math.min(window.devicePixelRatio || 1, 2);
        var w = Math.max(80, Math.round(cv.clientWidth));
        var h = Math.max(60, Math.round(cv.clientHeight));
        cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
        ed.w = cv.width; ed.h = cv.height; ed.dpr = dpr;
        if (ed.cols !== cv.width) { ed.peaks = null; ed.cols = cv.width; }
    }

    function edBuildPeaks() {
        var buf = ed.item.buffer, n = buf.length, cols = ed.cols;
        var chans = channelsOf(buf);
        var mins = new Float32Array(cols), maxs = new Float32Array(cols);
        for (var x = 0; x < cols; x++) {
            var from = Math.floor(x * n / cols);
            var to = Math.floor((x + 1) * n / cols);
            if (to <= from) to = from + 1;
            if (to > n) to = n;
            var lo = 0, hi = 0;
            for (var c = 0; c < chans.length; c++) {
                var d = chans[c];
                for (var i = from; i < to; i++) {
                    var v = d[i];
                    if (v < lo) lo = v;
                    if (v > hi) hi = v;
                }
            }
            mins[x] = lo; maxs[x] = hi;
        }
        var peak = 0;
        for (var j = 0; j < cols; j++) {
            if (-mins[j] > peak) peak = -mins[j];
            if (maxs[j] > peak) peak = maxs[j];
        }
        ed.peaks = { mins: mins, maxs: maxs };
        // A quiet clip is still a clip worth chopping, so the picture fills the
        // box rather than drawing a flat line at true scale. Capped, or a clip
        // of near-silence would come up looking like a performance.
        ed.gain = peak > 0.0005 ? Math.min(8, 0.98 / peak) : 1;
        ed.peak = peak;
    }

    function edFrames() { return ed.item ? ed.item.buffer.length : 0; }
    function edXToFrame(x) {
        var n = edFrames();
        return Math.max(0, Math.min(n, Math.round(x / ed.w * n)));
    }
    function edFrameToX(f) { return edFrames() ? f / edFrames() * ed.w : 0; }
    function edSel() {
        if (!ed.sel) return null;
        var a = Math.min(ed.sel.a, ed.sel.b), b = Math.max(ed.sel.a, ed.sel.b);
        return b - a > 1 ? { a: a, b: b } : null;
    }

    function edPlayhead() {
        if (!ed.src) return -1;
        var rate = ed.item.buffer.sampleRate;
        return ed.from + (ctx().currentTime - ed.startedAt) * rate;
    }

    function edDraw() {
        var cv = edEl('edCanvas');
        var g = cv.getContext('2d');
        if (!ed.item) { g.clearRect(0, 0, cv.width, cv.height); return; }
        if (!ed.peaks) edBuildPeaks();
        var w = ed.w, h = ed.h, mid = h / 2;
        var sel = edSel();
        var sa = sel ? edFrameToX(sel.a) : 0, sb = sel ? edFrameToX(sel.b) : 0;

        g.clearRect(0, 0, w, h);
        if (sel) {
            g.fillStyle = 'rgba(138, 92, 246,.16)';
            g.fillRect(sa, 0, sb - sa, h);
        }
        g.fillStyle = 'rgba(255,255,255,.1)';
        g.fillRect(0, Math.round(mid), w, Math.max(1, Math.round(ed.dpr)));

        var lit = 'rgba(176, 150, 255,.95)', dim = 'rgba(176, 150, 255,.4)';
        for (var x = 0; x < w; x++) {
            var inSel = !sel || (x >= sa && x <= sb);
            g.fillStyle = inSel ? lit : dim;
            var span = mid - 2;
            var top = mid - Math.max(-1, Math.min(1, ed.peaks.maxs[x] * ed.gain)) * span;
            var bot = mid - Math.max(-1, Math.min(1, ed.peaks.mins[x] * ed.gain)) * span;
            var hgt = Math.max(Math.max(1, ed.dpr), bot - top);
            g.fillRect(x, top, 1, hgt);
        }
        if (sel) {
            g.fillStyle = 'rgba(232, 67, 147,.9)';
            var hw = Math.max(1, Math.round(ed.dpr));
            g.fillRect(sa - hw / 2, 0, hw, h);
            g.fillRect(sb - hw / 2, 0, hw, h);
        }
        var ph = edPlayhead();
        if (ph >= 0) {
            g.fillStyle = 'rgba(46, 196, 182,.95)';
            g.fillRect(edFrameToX(ph), 0, Math.max(1, Math.round(ed.dpr)), h);
        }
        edReadout();
    }

    function edReadout() {
        var sel = edSel(), rate = ed.item.buffer.sampleRate;
        var out = edEl('edRead');
        var scaled = ed.gain > 1.02 ? ' \u00b7 view \u00d7' + ed.gain.toFixed(1) : '';
        if (!sel) {
            out.textContent = fmtTime(ed.item.buffer.duration) + ' \u00b7 nothing selected' + scaled;
            return;
        }
        out.textContent = fmtTime(sel.a / rate) + ' \u2192 ' + fmtTime(sel.b / rate) +
            '  (' + fmtTime((sel.b - sel.a) / rate) + ')' + scaled;
    }

    // ---- pointer ----
    function edPos(e) {
        var r = edEl('edCanvas').getBoundingClientRect();
        return Math.max(0, Math.min(ed.w, (e.clientX - r.left) * ed.w / r.width));
    }
    function edNearEdge(x) {
        var sel = edSel();
        if (!sel) return null;
        var grab = 7 * ed.dpr;
        if (Math.abs(x - edFrameToX(sel.a)) <= grab) return 'a';
        if (Math.abs(x - edFrameToX(sel.b)) <= grab) return 'b';
        return null;
    }

    function edWire() {
        var cv = edEl('edCanvas');
        cv.addEventListener('pointerdown', function (e) {
            if (!ed.item) return;
            e.preventDefault();
            var x = edPos(e), edge = edNearEdge(x);
            if (edge) {
                // dragging an edge moves that one and pins the other
                var sel = edSel();
                ed.sel = edge === 'a' ? { a: sel.b, b: sel.a } : { a: sel.a, b: sel.b };
                ed.drag = 'edge';
            } else {
                ed.sel = { a: edXToFrame(x), b: edXToFrame(x) };
                ed.drag = 'new';
            }
            try { cv.setPointerCapture(e.pointerId); } catch (err) {}
            edDraw();
        });
        cv.addEventListener('pointermove', function (e) {
            if (!ed.item) return;
            if (!ed.drag) {
                cv.style.cursor = edNearEdge(edPos(e)) ? 'col-resize' : 'crosshair';
                return;
            }
            ed.sel.b = edXToFrame(edPos(e));
            edDraw();
        });
        function release() {
            if (!ed.drag) return;
            ed.drag = null;
            if (!edSel()) ed.sel = null;        // a click, not a drag: drop the selection
            edDraw();
        }
        cv.addEventListener('pointerup', release);
        cv.addEventListener('pointercancel', release);

        edEl('edClose').addEventListener('click', edClose);
        edEl('edPlay').addEventListener('click', edPlayToggle);
        edEl('edAll').addEventListener('click', function () {
            if (!ed.item) return;
            ed.sel = null; edStop(); edDraw();
        });
        edEl('edGrab').addEventListener('click', edGrab);

        window.addEventListener('resize', function () {
            if (!ed.item) return;
            edFit(); edDraw();
        });
        document.addEventListener('keydown', function (e) {
            if (!ed.item) return;
            var t = e.target || {};
            if (/^(INPUT|SELECT|TEXTAREA)$/.test(t.tagName || '')) return;
            if (e.code === 'Space' || e.key === ' ') { e.preventDefault(); edPlayToggle(); }
            else if (e.key === 'Escape') edClose();
        });
    }

    // ---- playback ----
    function edStop() {
        if (ed.raf) { cancelAnimationFrame(ed.raf); ed.raf = 0; }
        if (ed.src) {
            var src = ed.src; ed.src = null;
            try { src.onended = null; src.stop(); } catch (e) {}
        }
        var b = edEl('edPlay');
        if (b) b.textContent = 'Play';
        if (ed.item) edDraw();
    }
    function edPlayToggle() {
        if (!ed.item) return;
        if (ed.src) { edStop(); return; }
        if (playing) { try { playing.stop(); } catch (e) {} playing = null; }
        var c = ctx();
        if (c.state === 'suspended') { try { c.resume(); } catch (e) {} }
        var sel = edSel(), buf = ed.item.buffer, rate = buf.sampleRate;
        var from = sel ? sel.a : 0, to = sel ? sel.b : buf.length;
        var src = c.createBufferSource();
        src.buffer = buf;
        src.connect(c.destination);
        src.onended = function () { if (ed.src === src) edStop(); };
        src.start(0, from / rate, (to - from) / rate);
        ed.src = src; ed.from = from; ed.startedAt = c.currentTime;
        edEl('edPlay').textContent = 'Stop';
        (function tick() {
            if (!ed.src) return;
            ed.raf = requestAnimationFrame(tick);
            edDraw();
        })();
    }

    // ---- saving a piece ----
    /** sample.wav + 72s in -> sample-1m12s.wav, so ten grabs do not collide. */
    function edSliceName(name, startSecs) {
        var stem = String(name).replace(/\.[^.]+$/, '');
        var s = Math.max(0, Math.round(startSecs));
        var tag = (s >= 60 ? Math.floor(s / 60) + 'm' : '') + (s % 60) + 's';
        return stem + '-' + tag + '.wav';
    }
    function edGrab() {
        var item = ed.item;
        if (!item || !item.buffer) return;
        var sel = edSel(), buf = item.buffer;
        var from = sel ? sel.a : 0, to = sel ? sel.b : buf.length;
        if (to - from < 2) { stStatus.textContent = 'Nothing selected.'; return; }
        var c = ctx();
        var slice = c.createBuffer(buf.numberOfChannels, to - from, buf.sampleRate);
        for (var ch = 0; ch < buf.numberOfChannels; ch++) {
            slice.getChannelData(ch).set(buf.getChannelData(ch).subarray(from, to));
        }
        var rate = stRateFor(item), opts = stOpts();
        var name = sel ? edSliceName(item.name, from / buf.sampleRate) : safeName(item.name);
        var btn = edEl('edGrab');
        btn.disabled = true;
        resample(slice, rate, opts.mono).then(function (rendered) {
            var processed = applyOptions(rendered, opts);
            if (!processed) throw new Error('silent');
            var wav = encodeWavPlain(processed.channels, processed.length, rate);
            saveBlob(new Blob([wav.bytes], { type: 'audio/wav' }), safeName(name));
            btn.disabled = false;
            stStatus.textContent = 'Saved ' + safeName(name) + ' \u00b7 ' +
                fmtTime((to - from) / buf.sampleRate) + '.';
        }).catch(function (err) {
            btn.disabled = false;
            stStatus.textContent = (err && err.message === 'silent')
                ? 'That selection is silent once the options are applied.'
                : 'That selection could not be saved.';
        });
    }

    function stRender() {
        stWrap.classList.toggle('hidden', stItems.length === 0);
        stRows.innerHTML = '';
        stItems.forEach(function (item, i) {
            var tr = document.createElement('tr');

            var nameCell = document.createElement('td');
            nameCell.className = 'fname';
            nameCell.textContent = item.name;
            if (item.video && item.buffer) {
                var tag = document.createElement('span');
                tag.className = 'from-video';
                tag.textContent = 'audio from video';
                nameCell.appendChild(tag);
            }
            if (item.error) {
                var e = document.createElement('div');
                e.className = 'err';
                e.textContent = item.error;
                nameCell.appendChild(e);
            }

            var outCell = document.createElement('td');
            outCell.className = 'dest';
            outCell.textContent = safeName(item.name);

            var metaCell = document.createElement('td');
            metaCell.className = 'meta';
            metaCell.textContent = item.buffer
                ? fmtTime(item.buffer.duration) + ' · ' +
                  (item.buffer.numberOfChannels > 1 ? 'stereo' : 'mono') + ' · ' +
                  (stRateFor(item) / 1000) + ' kHz out'
                : (item.status || (item.error ? '—' : '…'));

            var actions = document.createElement('td');
            var box = document.createElement('div');
            box.className = 'row-btns';
            if (item.buffer) {
                var play = document.createElement('button');
                play.className = 'row-btn'; play.type = 'button';
                play.textContent = '▶'; play.title = 'Preview';
                play.addEventListener('click', function () { preview(item); });
                box.appendChild(play);

                var chop = document.createElement('button');
                chop.className = 'row-btn wide' + (ed.item === item ? ' on' : '');
                chop.type = 'button';
                chop.textContent = 'Chop';
                chop.title = 'See the waveform and take sections out of it';
                chop.addEventListener('click', function () { edOpenFor(item); });
                box.appendChild(chop);

                var wav = document.createElement('button');
                wav.className = 'row-btn wide'; wav.type = 'button';
                wav.textContent = 'WAV';
                wav.disabled = !!item.saving;
                wav.title = 'Save this clip\u2019s audio as a WAV';
                wav.addEventListener('click', function () { stSave(item); });
                box.appendChild(wav);
            }
            if (item.streaming) {
                var stopIt = document.createElement('button');
                stopIt.className = 'row-btn wide on'; stopIt.type = 'button';
                stopIt.textContent = 'Stop';
                stopIt.title = 'Keep what has come through so far';
                stopIt.addEventListener('click', function () { if (item.stopStream) item.stopStream(); });
                box.appendChild(stopIt);
            }
            if (!item.buffer && item.rip && stOfferRecord()) {
                var rip = document.createElement('button');
                rip.className = 'row-btn wide'; rip.type = 'button';
                if (recording && recording.bound === item) {
                    rip.textContent = 'Stop';
                    rip.title = 'Stop recording now';
                    rip.addEventListener('click', stStopRecording);
                } else if (item.armed) {
                    rip.textContent = 'Pick the tab';
                    rip.title = 'Choose the tab it is playing in, with its audio shared';
                    rip.addEventListener('click', function () { stStartRecording(item); });
                } else {
                    rip.textContent = 'Rip';
                    rip.title = 'Open it in a tab and record it playing';
                    rip.addEventListener('click', function () { stArmRip(item); });
                }
                rip.disabled = !!(recording && recording.bound !== item);
                box.appendChild(rip);
            }
            var del = document.createElement('button');
            del.className = 'row-btn'; del.type = 'button';
            del.textContent = '✕'; del.title = 'Remove';
            del.addEventListener('click', function () {
                if (item.abort) item.abort();
                if (ed.item === item) edClose();
                stItems.splice(i, 1);
                stRender();
            });
            box.appendChild(del);
            actions.appendChild(box);

            tr.appendChild(nameCell); tr.appendChild(outCell);
            tr.appendChild(metaCell); tr.appendChild(actions);
            if (item.fresh) { tr.className = 'fresh'; item.fresh = false; }
            stRows.appendChild(tr);
        });

        stNameTheRate();
        var ready = stItems.filter(function (it) { return it.buffer; }).length;
        var bad = stItems.filter(function (it) { return it.error; }).length;
        stSaveAll.disabled = ready === 0;
        stSaveAll.textContent = ready > 1 ? 'Save all ' + ready + ' as WAV' : 'Save as WAV';
        if (!stItems.length) stStatus.textContent = 'Drop a clip to begin.';
        else {
            var bits = [ready + ' ready'];
            var waiting = stItems.filter(function (it) { return it.rip && !it.buffer; }).length;
            if (waiting) bits.push(waiting + ' to rip');
            if (bad) bits.push(bad + ' could not be read');
            stStatus.textContent = bits.join(' · ');
        }
    }

    (function wireStrip() {
        var sd = $('stDrop'), sp = $('stPicker');
        sd.addEventListener('click', function (e) { if (e.target !== sp) sp.click(); });
        sp.addEventListener('change', function () { stAdd(sp.files); sp.value = ''; });
        ['dragenter', 'dragover'].forEach(function (ev) {
            sd.addEventListener(ev, function (e) { e.preventDefault(); sd.classList.add('over'); });
        });
        ['dragleave', 'drop'].forEach(function (ev) {
            sd.addEventListener(ev, function (e) { e.preventDefault(); sd.classList.remove('over'); });
        });
        sd.addEventListener('drop', function (e) {
            if (e.dataTransfer && e.dataTransfer.files) stAdd(e.dataTransfer.files);
        });
        stSaveAll.addEventListener('click', stSaveEvery);
        edWire();
        svcWire();
        wireAutoWav();

        var urlIn = $('stUrl');
        $('stFetch').addEventListener('click', function () { stAddUrl(urlIn.value); urlIn.value = ''; });
        urlIn.addEventListener('keydown', function (e) {
            if (e.key === 'Enter') { e.preventDefault(); stAddUrl(urlIn.value); urlIn.value = ''; }
        });
        // There was a handler here that took a pasted link, cancelled the
        // paste and fetched it on the spot, on the theory that pasting means
        // "do this one now". What it actually meant was that pasting a link
        // left the box empty — and if the link was one of the walled sites, a
        // message and an empty box is indistinguishable from paste being
        // broken. A paste puts the text in the field. Fetch and Enter are the
        // two things that start anything.

        // Not stStartRecording itself: it takes the row a rip belongs to, and
        // addEventListener would hand it the click event instead.
        if (stCanRecord()) $('stRecord').addEventListener('click', function () { stStartRecording(null); });
        else {
            // Saying this after someone has already tried is too late, and the
            // Record button is not there to hint at it either.
            $('stRecRow').style.display = 'none';
            var note = document.createElement('span');
            note.innerHTML = ' <strong>This browser cannot record a tab</strong>, so links to a page ' +
                '— YouTube, SoundCloud, Bandcamp — cannot be ripped here; that needs ' +
                'Chrome or Edge on a computer. Direct links to a file still work, and so does ' +
                'choosing a file above.';
            $('stUrlHelp').appendChild(note);
        }
        ['stRate', 'stMono', 'stNormalize', 'stTrim', 'stFade', 'stAutoWav'].forEach(function (id) {
            $(id).addEventListener('change', stRender);
        });
    })();

    // ---- mode switch ----
    var MODE_UI = { prepare: 'prepareUI', strip: 'stripUI', extract: 'extractUI' };
    document.querySelectorAll('.mode-btn').forEach(function (btn) {
        btn.addEventListener('click', function () {
            var mode = btn.getAttribute('data-mode');
            document.querySelectorAll('.mode-btn').forEach(function (b) {
                b.classList.toggle('active', b === btn);
            });
            Object.keys(MODE_UI).forEach(function (k) {
                $(MODE_UI[k]).classList.toggle('hidden', k !== mode);
            });
        });
    });

    // Exposed purely so the build can be checked by an automated test.
    window.__sp404 = {
        buildZip: buildZip, crc32: crc32, buildPadInfo: buildPadInfo,
        encodeWavSX: encodeWavSX, encodeWavPlain: encodeWavPlain,
        padName: padName, padLabel: padLabel, safeName: safeName,
        parseWav: parseWav, detectPad: detectPad, parsePadInfo: parsePadInfo, wrapPcm: wrapPcm,
        SX: SX, PAD_RECORD: PAD_RECORD, SX_DATA_OFFSET: SX_DATA_OFFSET
    };
})();
