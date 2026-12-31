// juce_web, the plug-in side: one plug-in, its processor and its editor, in this worker.
// The page sends the plug-in to load and the pointer, keys and notes; the audio worklet asks
// for sound through its own port. The editor's frames go back to the page as pixels.
// Nothing is fetched but this site's own files, and nothing is sent anywhere else.
let M = null, ready = false, scale = 1, size = [0, 0], audioPort = null, pending = [];

const FONTS = ["LiberationSans-Regular.ttf", "LiberationSans-Bold.ttf", "LiberationSans-Italic.ttf", "LiberationSans-BoldItalic.ttf",
  "LiberationSerif-Regular.ttf", "DejaVuSansMono.ttf", "DejaVuSansMono-Bold.ttf"];

async function load(m) {
  const base = new URL(m.plugin, self.location.href);
  const [wasm, fonts] = await Promise.all([
    fetch(new URL(m.slug + ".wasm?v=" + m.v, base)).then((r) => { if (!r.ok) throw new Error("no plug-in file"); return r.arrayBuffer(); }),
    Promise.all(FONTS.map((f) => fetch(new URL("../fonts/" + f, self.location.href)).then((r) => (r.ok ? r.arrayBuffer() : null)).then((b) => [f, b]))),
  ]);
  importScripts(new URL(m.slug + ".js?v=" + m.v, base).href);
  M = await self.JuceWeb({ wasmBinary: wasm, print: () => {}, printErr: () => {} });
  M.FS.mkdir("/fonts");
  for (const [f, b] of fonts) if (b) M.FS.writeFile("/fonts/" + f, new Uint8Array(b));
  const inputs = M._jw_init(m.rate, 512);
  const info = JSON.parse(M.UTF8ToString(M._jw_describe()));
  const editor = M._jw_open_editor() === 1;
  size = editor ? [M._jw_editor_width(), M._jw_editor_height()] : [0, 0];
  ready = true;
  postMessage({ type: "ready", info, inputs, editor, width: size[0], height: size[1] });
  for (const q of pending.splice(0)) render(q);
  webviews();
  setInterval(frame, 33);
}

function render(q) {
  if (!ready) { pending.push(q); return; }
  const n = q.n, p = M._jw_input();
  M.HEAPF32.set(q.input, p >> 2);
  const out = M._jw_process(n);
  const data = M.HEAPF32.slice(out >> 2, (out >> 2) + 2 * n);
  audioPort.postMessage({ type: "audio", n, data }, [data.buffer]);
}

let lastCursor = -1;
function frame() {
  M._jw_pump();
  const w = M._jw_editor_width(), h = M._jw_editor_height();
  if (w !== size[0] || h !== size[1]) { size = [w, h]; postMessage({ type: "size", width: w, height: h }); }
  if (M._jw_paint(scale)) {
    const fw = M._jw_frame_width(), fh = M._jw_frame_height(), p = M._jw_frame();
    const px = M.HEAPU8.slice(p, p + fw * fh * 4);
    postMessage({ type: "frame", width: fw, height: fh, px }, [px.buffer]);
  }
  files();
  webviews();
  const c = M._jw_cursor();
  if (c !== lastCursor) { lastCursor = c; postMessage({ type: "cursor", cursor: c }); }
}

// ---------------------------------------------------------------- file dialogs
// The plug-in asks for a file; the page shows its own picker and sends back only what the user picks.
// A save goes to the in-memory files, then the page offers it as a download.
const UP = "/home/web/Uploads", DOWN = "/home/web/Downloads";
let asked = 0, watch = null;
const safe = (n) => String(n || "untitled").replace(/[\/\\\0]/g, "_").replace(/^\.+/, "_").slice(0, 120) || "untitled";
function mkdirs(path) { let cur = ""; for (const part of path.split("/").filter(Boolean)) { cur += "/" + part; try { M.FS.mkdir(cur); } catch {} } }
function files() {
  const mode = M._jw_chooser_mode();
  if (mode !== asked) {
    asked = mode;
    if (mode === 3) {   // save: the plug-in writes in an empty folder, the page then offers the file
      mkdirs(DOWN);
      for (const f of M.FS.readdir(DOWN)) if (f !== "." && f !== "..") { try { M.FS.unlink(DOWN + "/" + f); } catch {} }
      const name = safe(M.UTF8ToString(M._jw_chooser_name()) || "untitled");
      watch = { size: -1, still: 0, missing: 0 };
      done(DOWN + "/" + name);
    } else if (mode) {
      postMessage({ type: "choose", mode, filters: M.UTF8ToString(M._jw_chooser_filters()) });
    }
  }
  if (watch) {   // offer the saved file when it stops growing (the plug-in may change its extension)
    const list = M.FS.readdir(DOWN).filter((f) => f !== "." && f !== "..");
    const name = list[0], size = name ? M.FS.stat(DOWN + "/" + name).size : -1;
    if (size >= 0 && size === watch.size) {
      if (++watch.still >= 3) { const data = M.FS.readFile(DOWN + "/" + name); postMessage({ type: "saved", name, data }, [data.buffer]); watch = null; }
    } else { watch.size = size; watch.still = 0; if (size < 0 && ++watch.missing > 300) watch = null; }
  }
}
// ---------------------------------------------------------------- web views
// A plug-in whose window is a web page (JUCE's WebBrowserComponent): the page shows that page in a
// sandboxed frame. Its files come from the plug-in itself and go into the page as data.
const views = [];
const cstr = (str) => { const n = M.lengthBytesUTF8(str) + 1, p = M._malloc(n); M.stringToUTF8(str, p, n); return p; };
function resource(i, path) {
  const p = cstr(path), n = M._jw_webview_resource(i, p); M._free(p);
  if (n < 0) return null;
  const d = M._jw_webview_data();
  return { bytes: M.HEAPU8.slice(d, d + n), mime: M.UTF8ToString(M._jw_webview_mime()) || "application/octet-stream" };
}
function dataUrl(r) {
  let bin = ""; for (let i = 0; i < r.bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, r.bytes.subarray(i, i + 0x8000));
  return "data:" + r.mime + ";base64," + btoa(bin);
}
function pageOf(i, url) {
  const root = "juce://juce.backend/";
  const path = url.startsWith(root) ? "/" + url.slice(root.length) : "/";
  const r = resource(i, path);
  if (!r) return "";
  let html = new TextDecoder().decode(r.bytes);
  // the page's own files (fonts, pictures, scripts) come from the plug-in, as data
  const local = (u) => u && !/^(data:|blob:|https?:|#|javascript:|mailto:|\/\/)/i.test(u);
  const inline = (u) => { const f = resource(i, "/" + u.replace(/^\.?\//, "").replace(new RegExp("^" + root), "")); return f ? dataUrl(f) : "data:,"; };   // a file the plug-in does not have: nothing
  html = html.replace(/url\(\s*(["']?)([^"')]+)\1\s*\)/g, (m, q, u) => (local(u) ? "url(" + q + inline(u) + q + ")" : m));
  html = html.replace(/\b(src|href)=(["'])([^"']+)\2/g, (m, a, q, u) => (local(u) ? a + "=" + q + inline(u) + q : m));
  return html;
}
function webviews() {
  const n = M._jw_webviews();
  for (let i = 0; i < n; i++) {
    const info = JSON.parse(M.UTF8ToString(M._jw_webview_info(i, 0)));
    let v = views[i];
    if (!v || v.gen !== info.gen) {
      const full = JSON.parse(M.UTF8ToString(M._jw_webview_info(i, 1)));
      v = views[i] = { gen: info.gen, rect: "" };
      postMessage({ type: "webview", i, html: pageOf(i, full.url), scripts: full.scripts || [] });
    }
    const rect = [info.x, info.y, info.w, info.h].join(",");
    if (rect !== v.rect) { v.rect = rect; postMessage({ type: "webrect", i, x: info.x, y: info.y, w: info.w, h: info.h }); }
    const js = M.UTF8ToString(M._jw_webview_take(i));
    if (js) postMessage({ type: "webjs", i, js: lastState(js) });
  }
}
// the plug-in sends its state many times a second: pass on only the newest "state" event
function lastState(js) {
  const lines = js.split("\n"), seen = new Set(), keep = [];
  for (let k = lines.length - 1; k >= 0; k--) {
    const m = /^window\.__JUCE__\.backend\.emitByBackend\("(state)"/.exec(lines[k]);
    if (m) { if (seen.has(m[1])) continue; seen.add(m[1]); }
    keep.push(lines[k]);
  }
  return keep.reverse().join("\n");
}

function done(path) {
  const len = M.lengthBytesUTF8 ? M.lengthBytesUTF8(path) + 1 : path.length * 4 + 1;
  const p = M._malloc(len); M.stringToUTF8(path, p, len); M._jw_chooser_done(p); M._free(p);
  asked = M._jw_chooser_mode();
}
function chosen(m) {
  if (!m.files || !m.files.length) { done(""); return; }
  const base = UP + "/" + Date.now().toString(36);
  for (const f of m.files) {
    const rel = String(f.path || f.name).split("/").map(safe).join("/");
    mkdirs((base + "/" + rel).split("/").slice(0, -1).join("/"));
    M.FS.writeFile(base + "/" + rel, new Uint8Array(f.data));
  }
  done(m.mode === 2 ? base + "/" + String(m.files[0].path || "").split("/").map(safe)[0] : base + "/" + safe(m.files[0].name));
}

onmessage = (e) => {
  const m = e.data;
  if (m.type === "load") { audioPort = m.port; audioPort.onmessage = (a) => render(a.data); load(m).catch((err) => postMessage({ type: "error", message: String(err && err.message || err) })); return; }
  if (!ready) return;
  switch (m.type) {
    case "mouse": M._jw_mouse(m.kind, m.x, m.y, m.mods, m.buttons, m.dx || 0, m.dy || 0); break;
    case "key": M._jw_key(m.code, m.ch, m.down ? 1 : 0, m.mods); break;
    case "midi": M._jw_midi(m.s, m.d1, m.d2); break;
    case "scale": scale = m.scale; break;
    case "chosen": chosen(m); break;
    case "webmsg": { const p = cstr(String(m.json)); M._jw_webview_message(m.i, p); M._free(p); break; }
  }
};
