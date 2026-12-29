// juce_web, the page: shows the plug-in's own editor, takes the pointer, the keys and MIDI, and
// plays the sound. The plug-in itself runs in worker.js; the sound goes through worklet.js.
// The page loads only this site's files. It sends nothing anywhere and keeps nothing.
const V = "20261229b";
// the plug-ins built for the page: slug -> folder under this one
const PLUGINS = window.JUCE_WEB_PLUGINS || {};
const $ = (s) => document.querySelector(s);
const slug = new URLSearchParams(location.search).get("p") || "";
const note = $("#note"), canvas = $("#ed"), wait = $("#wait"), keys = $("#keys");
const ctx = canvas.getContext("2d");

if (!Object.prototype.hasOwnProperty.call(PLUGINS, slug)) {
  wait.textContent = "This plug-in can't run in the page yet.";
  throw new Error("unknown plug-in");
}

let worker = null, ac = null, node = null, info = null, ed = [0, 0], frameCanvas = document.createElement("canvas");
let source = null, sourceKind = "", micStream = null;

// ---------------------------------------------------------------- start
async function boot() {
  ac = new AudioContext({ latencyHint: "interactive" });
  await ac.audioWorklet.addModule("worklet.js?v=" + V);
  node = new AudioWorkletNode(ac, "juce-ring", { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], channelCount: 2, channelCountMode: "explicit" });
  node.connect(ac.destination);
  const ch = new MessageChannel();
  node.port.postMessage({ type: "port", port: ch.port1 }, [ch.port1]);
  worker = new Worker("worker.js?v=" + V);
  worker.onmessage = (e) => fromWorker(e.data);
  worker.postMessage({ type: "load", plugin: PLUGINS[slug], slug, v: V, rate: ac.sampleRate, port: ch.port2 }, [ch.port2]);
  if (ac.state !== "running") note.textContent = "Push \u201cTurn the sound on\u201d to hear it.";
}

function fromWorker(m) {
  if (m.type === "ready") {
    info = m;
    ed = [m.width, m.height];
    wait.hidden = true;
    if (m.editor) { canvas.hidden = false; fit(); } else wait.textContent = "This plug-in has no window.";
    const effect = m.inputs > 0;
    $("#loop").hidden = $("#filelab").hidden = $("#mic").hidden = !effect;
    const playable = m.info.midi;
    $("#midi").hidden = !playable;
    keys.hidden = !playable;
    note.textContent = effect && playable
      ? "Play the keys below or a MIDI keyboard, or give it a sound with the test loop, your own file or your microphone."
      : effect
      ? "It is an effect: give it a sound with the test loop, your own file or your microphone."
      : playable ? "Play the keys below, your computer keys (Z to M, Q to U), or a MIDI keyboard."
      : "Use the plug-in's own buttons. Files you load stay on your computer.";
    if (effect && !playable) keys.hidden = true;
  } else if (m.type === "frame") {
    if (frameCanvas.width !== m.width || frameCanvas.height !== m.height) { frameCanvas.width = m.width; frameCanvas.height = m.height; }
    frameCanvas.getContext("2d").putImageData(new ImageData(new Uint8ClampedArray(m.px.buffer), m.width, m.height), 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(frameCanvas, 0, 0, canvas.width, canvas.height);
  } else if (m.type === "size") {
    ed = [m.width, m.height]; fit();
  } else if (m.type === "cursor") {
    canvas.style.cursor = CURSORS[m.cursor] || "default";
  } else if (m.type === "webview") {
    showWebView(m);
  } else if (m.type === "webrect") {
    placeWebView(m);
  } else if (m.type === "webjs") {
    const f = frames[m.i]; if (f && f.ready) f.el.contentWindow.postMessage({ type: "js", js: m.js }, "*"); else if (f) { f.queue.push(m.js); if (f.queue.length > 4) f.queue.shift(); }
  } else if (m.type === "choose") {
    askFile(m);
  } else if (m.type === "saved") {
    offerSave(m);
  } else if (m.type === "error") {
    wait.hidden = false; wait.textContent = "The plug-in could not start here: " + m.message;
  }
}

// JUCE's MouseCursor::StandardCursorType, in order
const CURSORS = ["none", "default", "default", "wait", "text", "crosshair", "copy", "pointer", "grab", "move",
  "ns-resize", "ew-resize", "n-resize", "s-resize", "w-resize", "e-resize", "nw-resize", "ne-resize", "sw-resize", "se-resize"];

let css = 1;
function fit() {
  if (!ed[0]) return;
  const w = Math.min($("#stage").clientWidth, ed[0]);
  css = w / ed[0];
  canvas.style.width = w + "px";
  canvas.style.height = Math.round(ed[1] * css) + "px";
  const scale = Math.max(1, Math.min(1.5, Math.round(css * (window.devicePixelRatio || 1) * 20) / 20));
  canvas.width = Math.round(ed[0] * scale); canvas.height = Math.round(ed[1] * scale);
  worker.postMessage({ type: "scale", scale });
  for (const f of frames) if (f && f.rect) placeWebView(f.rect);
}
new ResizeObserver(() => fit()).observe($("#stage"));

// ---------------------------------------------------------------- the editor's pointer
const mods = (e) => (e.shiftKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.altKey ? 4 : 0) | (e.metaKey ? 8 : 0);
const at = (e) => { const r = canvas.getBoundingClientRect(); return [(e.clientX - r.left) / css, (e.clientY - r.top) / css]; };
function mouse(kind, e, extra = {}) {
  const [x, y] = at(e);
  worker.postMessage({ type: "mouse", kind, x, y, mods: mods(e), buttons: e.buttons & 7, ...extra });
}
canvas.addEventListener("pointerdown", (e) => { wake(); canvas.setPointerCapture(e.pointerId); mouse(1, e); e.preventDefault(); });
canvas.addEventListener("pointermove", (e) => mouse(0, e));
canvas.addEventListener("pointerup", (e) => mouse(2, e));
canvas.addEventListener("pointercancel", (e) => mouse(2, e));
canvas.addEventListener("pointerleave", (e) => { if (!e.buttons) mouse(4, e); });
canvas.addEventListener("contextmenu", (e) => e.preventDefault());
canvas.addEventListener("wheel", (e) => {
  e.preventDefault();
  const k = e.deltaMode === 1 ? 0.05 : 0.001;
  mouse(3, e, { dx: -e.deltaX * k, dy: -e.deltaY * k });
}, { passive: false });

// ---------------------------------------------------------------- sound on, and sources
async function wake() {
  if (ac && ac.state !== "running") await ac.resume();
  if (ac && ac.state === "running") { $("#wake").hidden = true; }
}
$("#wake").addEventListener("click", wake);

function stopSource() {
  if (source) { try { source.stop && source.stop(); } catch {} source.disconnect(); source = null; }
  if (micStream) { micStream.getTracks().forEach((t) => t.stop()); micStream = null; }
  sourceKind = "";
  for (const id of ["#loop", "#mic"]) $(id).setAttribute("aria-pressed", "false");
}

function playBuffer(buf, kind) {
  stopSource();
  source = new AudioBufferSourceNode(ac, { buffer: buf, loop: true });
  source.connect(node);
  source.start();
  sourceKind = kind;
}

$("#loop").addEventListener("click", async () => {
  await wake();
  if (sourceKind === "loop") { stopSource(); return; }
  playBuffer(await testLoop(ac.sampleRate), "loop");
  $("#loop").setAttribute("aria-pressed", "true");
});

$("#file").addEventListener("change", async (e) => {
  const f = e.target.files && e.target.files[0];
  if (!f) return;
  await wake();
  try { playBuffer(await ac.decodeAudioData(await f.arrayBuffer()), "file"); note.textContent = "Playing your file in a loop. It stays on your computer."; }
  catch { note.textContent = "This browser can't read that file."; }
  e.target.value = "";
});

$("#mic").addEventListener("click", async () => {
  await wake();
  if (sourceKind === "mic") { stopSource(); return; }
  try {
    stopSource();
    micStream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    source = new MediaStreamAudioSourceNode(ac, { mediaStream: micStream });
    source.connect(node);
    sourceKind = "mic";
    $("#mic").setAttribute("aria-pressed", "true");
    note.textContent = "Your microphone goes into the plug-in and out of your speakers only. Use headphones.";
  } catch { note.textContent = "The microphone was not allowed."; }
});

/** Four bars made in the page, tuned to A4 = 432 Hz: a kick, a hat, a bass and a chord. */
async function testLoop(rate) {
  const bpm = 100, beat = 60 / bpm, len = 16 * beat;
  const oc = new OfflineAudioContext(2, Math.ceil(len * rate), rate);
  const hz = (m) => 432 * Math.pow(2, (m - 69) / 12);
  const master = new GainNode(oc, { gain: 0.6 }); master.connect(oc.destination);
  for (let b = 0; b < 16; b++) {
    const t = b * beat;
    // kick
    const k = new OscillatorNode(oc, { frequency: 120 }); const kg = new GainNode(oc, { gain: 0 });
    k.frequency.setValueAtTime(120, t); k.frequency.exponentialRampToValueAtTime(40, t + 0.15);
    kg.gain.setValueAtTime(0.9, t); kg.gain.exponentialRampToValueAtTime(0.001, t + 0.3);
    k.connect(kg).connect(master); k.start(t); k.stop(t + 0.32);
    // hat, off the beat
    const nb = new AudioBuffer({ length: Math.ceil(0.05 * rate), sampleRate: rate });
    const d = nb.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / d.length);
    const h = new AudioBufferSourceNode(oc, { buffer: nb }); const hf = new BiquadFilterNode(oc, { type: "highpass", frequency: 7000 }); const hg = new GainNode(oc, { gain: 0.25 });
    h.connect(hf).connect(hg).connect(master); h.start(t + beat / 2);
    // bass
    const roots = [45, 45, 41, 43];
    const bs = new OscillatorNode(oc, { type: "sawtooth", frequency: hz(roots[Math.floor(b / 4)] - 12 + 12) });
    const bf = new BiquadFilterNode(oc, { type: "lowpass", frequency: 600 }); const bg = new GainNode(oc, { gain: 0 });
    bg.gain.setValueAtTime(0.25, t); bg.gain.exponentialRampToValueAtTime(0.01, t + beat * 0.9);
    bs.connect(bf).connect(bg).connect(master); bs.start(t); bs.stop(t + beat);
  }
  // a chord per bar
  const chords = [[57, 60, 64], [57, 60, 64], [53, 57, 60], [55, 59, 62]];
  chords.forEach((c, bar) => c.forEach((m) => {
    const t = bar * 4 * beat, o = new OscillatorNode(oc, { type: "triangle", frequency: hz(m) }), g = new GainNode(oc, { gain: 0 });
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.07, t + 0.05); g.gain.setValueAtTime(0.07, t + 4 * beat - 0.1); g.gain.linearRampToValueAtTime(0, t + 4 * beat);
    o.connect(g).connect(master); o.start(t); o.stop(t + 4 * beat);
  }));
  return oc.startRendering();
}

// ---------------------------------------------------------------- web views
// A plug-in whose window is a web page: its own page, in a sandboxed frame over its place in the
// window. The frame can only talk to the plug-in; it has no network and can't see this page.
const frames = [];
function showWebView(m) {
  let f = frames[m.i];
  if (f) f.el.remove();
  const el = document.createElement("iframe");
  el.setAttribute("sandbox", "allow-scripts");
  el.setAttribute("referrerpolicy", "no-referrer");
  el.title = "The plug-in's window";
  el.className = "webview";
  f = frames[m.i] = { el, ready: false, queue: [], page: m, rect: f && f.rect };
  el.src = "webview.html?v=" + V;
  $("#stage").append(el);
  if (f.rect) placeWebView(f.rect);
}
function placeWebView(m) {
  const f = frames[m.i]; if (!f) return;
  f.rect = m;
  const s = f.el.style;
  s.display = m.w > 0 && m.h > 0 ? "block" : "none";
  s.left = canvas.offsetLeft + m.x * css + "px"; s.top = canvas.offsetTop + m.y * css + "px";
  s.width = m.w + "px"; s.height = m.h + "px"; s.transform = "scale(" + css + ")";
}
window.addEventListener("message", (e) => {
  const i = frames.findIndex((f) => f && e.source === f.el.contentWindow);
  if (i < 0 || !e.data) return;
  const f = frames[i];
  if (e.data.juceFrame === "ready" && !f.ready) {
    f.el.contentWindow.postMessage({ type: "page", html: f.page.html, scripts: f.page.scripts }, "*");
    f.ready = true;
    for (const js of f.queue.splice(0)) f.el.contentWindow.postMessage({ type: "js", js }, "*");
  } else if (typeof e.data.juce === "string") {
    wake();
    worker.postMessage({ type: "webmsg", i, json: e.data.juce });
  }
});

// ---------------------------------------------------------------- the plug-in's file dialogs
// A page can open a file picker only on a click, so the plug-in's ask shows as a bar with buttons.
const ask = $("#ask"), askText = $("#asktext"), pick = $("#pick");
let askMode = 0;
function askFile(m) {
  askMode = m.mode;
  const exts = String(m.filters || "").split(/[;,\s]+/).map((f) => f.replace(/^\*/, "")).filter((f) => /^\.[\w-]+$/.test(f));
  pick.accept = m.mode === 2 ? "" : exts.join(",");
  pick.multiple = m.mode === 2;
  if (m.mode === 2) pick.setAttribute("webkitdirectory", ""); else pick.removeAttribute("webkitdirectory");
  askText.textContent = m.mode === 2 ? "The plug-in asks for a folder." : "The plug-in asks for a file" + (exts.length ? " (" + exts.join(" ") + ")." : ".");
  $("#pickbtn").textContent = m.mode === 2 ? "Choose a folder" : "Choose a file";
  ask.hidden = false;
}
function answer(list) { ask.hidden = true; worker.postMessage({ type: "chosen", mode: askMode, files: list }, list.map((f) => f.data)); }
$("#pickbtn").addEventListener("click", () => pick.click());
$("#nopick").addEventListener("click", () => answer([]));
pick.addEventListener("cancel", () => answer([]));
pick.addEventListener("change", async () => {
  const fs = [...(pick.files || [])].slice(0, 500);
  const list = [];
  for (const f of fs) list.push({ name: f.name, path: f.webkitRelativePath || f.name, data: await f.arrayBuffer() });
  pick.value = "";
  answer(list);
});
function offerSave(m) {
  const url = URL.createObjectURL(new Blob([m.data]));
  const a = $("#savelink");
  if (a.dataset.url) URL.revokeObjectURL(a.dataset.url);
  a.href = url; a.dataset.url = url; a.download = m.name;
  a.textContent = "Save \u201c" + m.name + "\u201d to my computer";
  a.hidden = false;
}

// ---------------------------------------------------------------- notes
const LOW = 48, KEYMAP = "zsxdcvgbhnjmq2w3er5t6y7u", held = new Set();
function play(m, on, vel = 100) {
  if (!worker || !info || !info.info.midi) return;
  if (on) { if (held.has(m)) return; held.add(m); wake(); } else if (!held.delete(m)) return;
  worker.postMessage({ type: "midi", s: on ? 0x90 : 0x80, d1: m, d2: on ? vel : 0 });
  const k = keys.querySelector(`[data-m="${m}"]`); if (k) k.classList.toggle("down", on);
}
for (let i = 0; i < 24; i++) {
  const m = LOW + i, black = [1, 3, 6, 8, 10].includes(i % 12), k = document.createElement("button");
  k.type = "button"; k.className = black ? "k b" : "k"; k.dataset.m = m; k.setAttribute("aria-label", "note " + m);
  k.addEventListener("pointerdown", (e) => { k.setPointerCapture(e.pointerId); play(m, true); });
  k.addEventListener("pointerup", () => play(m, false));
  k.addEventListener("pointercancel", () => play(m, false));
  keys.append(k);
}
window.addEventListener("keydown", (e) => {
  if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
  const i = KEYMAP.indexOf(e.key.toLowerCase()); if (i >= 0) { e.preventDefault(); play(LOW + i, true); }
});
window.addEventListener("keyup", (e) => { const i = KEYMAP.indexOf(e.key.toLowerCase()); if (i >= 0) play(LOW + i, false); });
window.addEventListener("blur", () => { for (const m of [...held]) play(m, false); });

$("#midi").addEventListener("click", async (e) => {
  const b = e.currentTarget;
  if (!navigator.requestMIDIAccess) { b.textContent = "No Web MIDI in this browser"; b.disabled = true; return; }
  try {
    const access = await navigator.requestMIDIAccess({ sysex: false });
    const hook = () => { for (const input of access.inputs.values()) input.onmidimessage = (ev) => {
      const [s, d1, d2] = ev.data; if (s >= 0xf0) return;
      worker.postMessage({ type: "midi", s, d1: d1 || 0, d2: d2 || 0 }); wake();
    }; };
    access.onstatechange = hook; hook();
    b.textContent = "MIDI keyboard on"; b.disabled = true;
  } catch { b.textContent = "MIDI was not allowed"; }
});

document.addEventListener("visibilitychange", () => { if (ac) document.hidden ? ac.suspend() : ac.resume(); });
boot().catch((e) => { wait.textContent = "The plug-in could not start in this browser: " + e.message; });

// in the store, tell the store page how tall this page is (to this site only)
function tell() {
  if (parent === window) return;
  const last = $("#keys").hidden ? $("#note") : $("#keys");
  parent.postMessage({ tryHeight: last.getBoundingClientRect().bottom + window.scrollY + 16 }, location.origin);
}
new ResizeObserver(tell).observe(document.body);
for (const id of ["#keys", "#note", "#bar", "#stage"]) new ResizeObserver(tell).observe($(id));
