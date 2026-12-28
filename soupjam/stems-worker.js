/* Splits music into drums, bass, vocals and the rest, on this computer.

   The model is HTDemucs (Meta, MIT licence) as one ONNX file: 7.8 s of stereo
   sound in, four stems out. It runs on the graphics card (WebGPU) when there is
   one that can, else on the processor. The song never leaves the computer; the
   only thing fetched is the model, once, from one fixed revision, and it is used
   only when its checksum is right. */

const MODEL = 'https://huggingface.co/StemSplitio/htdemucs-onnx/resolve/d54ed9eb60e258ea82131c6ee14578628816456a/htdemucs_fp16weights.onnx';
const SUM = 'd05c269d0178d2a72ad484b10b11dd370193fc923201c3b27a99f848745db70a';
const SIZE = 165612636;
const CACHE = 'soupjam-stems-1';
const N = 343980;                    // the model's piece: 7.8 s at 44.1 kHz
const OVER = N / 4 | 0;

let ort = null, session = null, how = '';

async function model() {
    let cache = null;
    try { cache = await caches.open(CACHE); } catch (e) { /* no storage: it is fetched each time */ }
    const kept = cache && await cache.match(MODEL);
    if (kept) return new Uint8Array(await kept.arrayBuffer());      // checked before it was kept
    const r = await fetch(MODEL, { credentials: 'omit', referrerPolicy: 'no-referrer' }).catch(() => null);
    if (!r || !r.ok) throw new Error('Could not download the splitter. Check your connection and try again.');
    const total = +r.headers.get('content-length') || SIZE, reader = r.body.getReader(), parts = [];
    let got = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        parts.push(value);
        got += value.length;
        postMessage({ t: 'download', got, total });
    }
    const blob = new Blob(parts), data = await blob.arrayBuffer();
    const sum = [...new Uint8Array(await crypto.subtle.digest('SHA-256', data))].map(b => b.toString(16).padStart(2, '0')).join('');
    if (sum !== SUM) throw new Error('The download arrived damaged. Try again.');
    if (cache) try { await cache.put(MODEL, new Response(blob)); } catch (e) { /* storage full: next time again */ }
    return new Uint8Array(data);
}

async function open(ep, bytes) {
    // Rewriting the graph first needs more memory than a page may have.
    session = await ort.InferenceSession.create(bytes, { executionProviders: [ep], graphOptimizationLevel: 'disabled', enableMemPattern: false, enableCpuMemArena: false });
    how = ep;
}

async function start() {
    if (session) return;
    ort = ort || await import('/vendor/ort/ort.min.mjs');
    ort.env.wasm.wasmPaths = '/vendor/ort/';
    ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(8, navigator.hardwareConcurrency || 1) : 1;
    ort.env.logLevel = 'error';
    const bytes = await model();
    const card = navigator.gpu && await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' }).catch(() => null);
    postMessage({ t: 'load', gpu: !!card });
    if (card) try { return await open('webgpu', bytes); } catch (e) { console.warn('SoupJam: the graphics card cannot split', e); postMessage({ t: 'load', gpu: false }); }
    await open('wasm', bytes);
}

async function run(mix) {
    const feed = () => ({ mix: new ort.Tensor('float32', mix, [1, 2, N]) });
    try { return (await session.run(feed())).stems.data; } catch (e) {
        if (how !== 'webgpu') throw e;
        // The card gave up (too little memory, a lost device): the processor can do it.
        console.warn('SoupJam: the graphics card stopped', e);
        session = null;
        postMessage({ t: 'load', gpu: false });
        await open('wasm', await model());
        return (await session.run(feed())).stems.data;
    }
}

/** Left and right at 44.1 kHz → [drums, bass, other, vocals], each { l, r } of the same length. */
async function split(l, r) {
    const n = l.length, step = N - OVER, count = Math.max(1, Math.ceil((n - OVER) / step));
    const out = [0, 1, 2, 3].map(() => [new Float32Array(n), new Float32Array(n)]), sum = new Float32Array(n);
    for (let i = 0; i < count; i++) {
        postMessage({ t: 'piece', i, count, gpu: how === 'webgpu' });
        const at = i * step, len = Math.min(N, n - at), mix = new Float32Array(2 * N);
        mix.set(l.subarray(at, at + len), 0);
        mix.set(r.subarray(at, at + len), N);
        const stems = await run(mix);
        for (let k = 0; k < len; k++) {
            // Neighbours fade into each other where they overlap.
            const w = Math.min(1, (k + 1) / OVER, (N - k) / OVER);
            sum[at + k] += w;
            for (let s = 0; s < 4; s++) for (let c = 0; c < 2; c++) out[s][c][at + k] += w * stems[(s * 2 + c) * N + k];
        }
    }
    for (const s of out) for (const c of s) for (let k = 0; k < n; k++) c[k] /= sum[k];
    return out;
}

onmessage = async e => {
    try {
        await start();
        const stems = await split(e.data.l, e.data.r);
        postMessage({ t: 'done', stems }, stems.flat().map(c => c.buffer));
    } catch (err) {
        const text = String(err && err.message || err);
        postMessage({ t: 'error', text: /bad_alloc|memory/i.test(text) ? 'This device has too little free memory for the splitter. Close other programs and try again.' : text.slice(0, 200) });
    }
};
