/* A Spout or NDI picture as a MediaStream. The helper sends picture after picture in one long
   answer: "SVF1", width, height, time (four little-endian 32-bit numbers), then the RGBA pixels;
   0 x 0 only says that it is still there. Each one is put on a canvas, and the canvas is the stream. */

const MARK = 0x31465653, MOST = 1920 * 4096 * 4;

/** Cuts the long answer into pictures: feed it pieces of any length. onPicture(w, h, pixels) must use the pixels at once. */
export function cutter(onPicture) {
    const head = new Uint8Array(16), hv = new DataView(head.buffer);
    let at = 0, w = 0, h = 0, body = null, got = 0;
    return part => {
        for (let i = 0; i < part.length;) {
            if (at < 16) {
                const n = Math.min(16 - at, part.length - i);
                head.set(part.subarray(i, i + n), at);
                at += n; i += n;
                if (at < 16) return;
                w = hv.getUint32(4, true); h = hv.getUint32(8, true); got = 0;
                const size = w * h * 4;
                if (hv.getUint32(0, true) !== MARK || size > MOST) throw new Error('The helper sent something unexpected');
                if (!size) { at = 0; continue; }
                if (!body || body.length !== size) body = new Uint8ClampedArray(size);
            }
            const n = Math.min(body.length - got, part.length - i);
            body.set(part.subarray(i, i + n), got);
            got += n; i += n;
            if (got === body.length) { at = 0; onPicture(w, h, body); }
        }
    };
}

/** Resolves with the first picture: { stream, stop(), done }. done resolves when it ended by itself, with a reason or ''. */
export async function openFeed(helper, id, width) {
    const off = new AbortController(), canvas = document.createElement('canvas'), g = canvas.getContext('2d', { alpha: false, desynchronized: true });
    const body = await helper.picture(id, width, off.signal), reader = body.getReader();
    let first, fail, stopped = false;
    const ready = new Promise((r, j) => { first = r; fail = j; });
    const cut = cutter((w, h, px) => {
        if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
        g.putImageData(new ImageData(px, w, h), 0, 0);
        first();
    });
    const slow = setTimeout(() => fail(new Error('This picture is there, but nothing comes. Is it running?')), 12000);
    const done = (async () => {
        try { for (;;) { const { done: end, value } = await reader.read(); if (end) return ''; cut(value); } } catch (e) { return stopped ? '' : 'SoupTV lost the picture: ' + e.message; }
    })();
    done.then(why => fail(new Error(why || 'That picture ended.')));
    try { await ready; } catch (e) { stopped = true; off.abort(); throw e; } finally { clearTimeout(slow); }
    const stream = canvas.captureStream(30);
    return { stream, done: done.then(why => (stopped ? new Promise(() => {}) : why)), stop() { stopped = true; off.abort(); stream.getTracks().forEach(t => t.stop()); } };
}
