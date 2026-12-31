// BassBoY in the page: its own head (face.rs) drawn by bassboy.wasm on this canvas, its own engine
// in the AudioWorklet (worklet.js). Nothing is loaded from anywhere else, and nothing is sent or
// stored: the page keeps no record of what you play.
const V = "20261228a";
const $ = (s) => document.querySelector(s);
const canvas = $("#head"), ctx = canvas.getContext("2d");
const stage = $("#stage"), menu = $("#menu"), words = $("#words"), keys = $("#keys"), wake = $("#wake"), note = $("#note");
let ex = null, ui = 0, img = null, ac = null, node = null, ready = false, pending = [];
const enc = new TextEncoder(), dec = new TextDecoder();

function str(p) { return dec.decode(new Uint8Array(ex.memory.buffer, p, ex.bb_reply_len())); }
function put(s) { const b = enc.encode(s), p = ex.bb_alloc(b.length); new Uint8Array(ex.memory.buffer, p, b.length).set(b); return [p, b.length]; }
function send(m) { if (node && ready) node.port.postMessage(m); else pending.push(m); }

function drain() {
  const out = str(ex.bb_ui_drain(ui));
  for (const line of out.split("\n")) {
    if (!line) continue;
    const m = JSON.parse(line);
    if ("p" in m) send({ type: "p", i: m.p, v: m.v });
    else if (m.cmd) send({ type: "cmd", cmd: m.cmd });
    else if (m.tongue) send({ type: "tongue", v: m.tongue });
  }
}

// ---------------------------------------------------------------- drawing
let css = [960, 720], last = 0;
function fit() {
  const w = Math.min(stage.clientWidth, 960), h = Math.round(w * 0.75);
  canvas.style.width = w + "px"; canvas.style.height = h + "px";
  const k = Math.min(window.devicePixelRatio || 1, 1.5);
  canvas.width = Math.round(w * k); canvas.height = Math.round(h * k);
  css = [w, h]; img = null;
}
function frame(t) {
  requestAnimationFrame(frame);
  if (document.hidden || t - last < 30) return;
  last = t;
  const p = ex.bb_ui_render(ui, css[0], css[1], canvas.width, canvas.height, t / 1000);
  const w = ex.bb_ui_width(ui), h = ex.bb_ui_height(ui);
  if (!img || img.width !== w || img.height !== h) img = new ImageData(w, h);
  img.data.set(new Uint8ClampedArray(ex.memory.buffer, p, w * h * 4));
  if (w === canvas.width && h === canvas.height) ctx.putImageData(img, 0, 0);
  else createImageBitmap(img).then((b) => { ctx.clearRect(0, 0, canvas.width, canvas.height); ctx.drawImage(b, 0, 0, canvas.width, canvas.height); });
  drain();
  canvas.style.cursor = ["default", "pointer", "ns-resize"][ex.bb_ui_cursor(ui)] || "default";
}

// ---------------------------------------------------------------- sound
async function start() {
  if (ac) { if (ac.state !== "running") await ac.resume(); return; }
  if (!window.AudioContext || !("audioWorklet" in AudioContext.prototype)) {
    note.textContent = "This browser has no AudioWorklet, so BassBoY can't sing here.";
    return;
  }
  wake.disabled = true; wake.textContent = "Waking BassBoY…";
  ac = new AudioContext({ latencyHint: "interactive" });
  const [wasm] = await Promise.all([fetch("bassboy.wasm?v=" + V).then((r) => r.arrayBuffer()), ac.audioWorklet.addModule("worklet.js?v=" + V)]);
  node = new AudioWorkletNode(ac, "bassboy", { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] });
  node.connect(ac.destination);
  node.port.onmessage = (e) => {
    const m = e.data;
    if (m.type === "ready") {
      ready = true;
      for (const q of pending.splice(0)) node.port.postMessage(q);
      wake.hidden = true;
      note.textContent = "Play the keys below, your computer keys (Z to M, Q to U), or a MIDI keyboard.";
    } else if (m.type === "face") new Float32Array(ex.memory.buffer, ex.bb_ui_face(ui), m.v.length).set(m.v);
  };
  node.port.postMessage({ type: "load", wasm }, [wasm]);
  await ac.resume();
}
document.addEventListener("visibilitychange", () => { if (ac) document.hidden ? ac.suspend() : ac.resume(); });

// ---------------------------------------------------------------- the head's own controls
const pos = (e) => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
canvas.addEventListener("pointerdown", (e) => {
  if (e.button !== 0) return;
  start();
  closeMenu();
  canvas.setPointerCapture(e.pointerId);
  const [x, y] = pos(e);
  act(e.detail >= 2 ? ex.bb_ui_double(ui, x, y) : ex.bb_ui_down(ui, x, y));
});
canvas.addEventListener("pointermove", (e) => { const [x, y] = pos(e); ex.bb_ui_move(ui, x, y, e.shiftKey ? 1 : 0); });
canvas.addEventListener("pointerup", () => ex.bb_ui_up(ui));
canvas.addEventListener("pointercancel", () => ex.bb_ui_up(ui));
canvas.addEventListener("pointerleave", () => ex.bb_ui_leave(ui));
canvas.addEventListener("wheel", (e) => {
  e.preventDefault();
  const [x, y] = pos(e);
  ex.bb_ui_wheel(ui, x, y, -Math.sign(e.deltaY), e.shiftKey ? 1 : 0);
}, { passive: false });

function act(a) {
  if (a === 1 || a === 2 || a === 3) openMenu(a);
  else if (a === 4) type();
  else if (a === 5) stage.classList.toggle("cutout", ex.bb_ui_toggle_floating(ui) === 1);
}

function anchor(which) {
  const f = ex.bb_alloc(8);
  ex.bb_ui_anchor(ui, which, f);
  const [x, y] = new Float32Array(ex.memory.buffer, f, 2);
  ex.bb_free(f, 8);
  return [x, y];
}

function openMenu(which) {
  const m = JSON.parse(str(ex.bb_ui_menu(ui, which)));
  menu.replaceChildren();
  const t = document.createElement("div"); t.className = "title"; t.textContent = m.title; menu.append(t);
  m.items.forEach(([name, on], i) => {
    const b = document.createElement("button");
    b.type = "button"; b.textContent = name; if (on) b.className = "on";
    b.addEventListener("click", () => { ex.bb_ui_menu_pick(ui, which, i); closeMenu(); });
    menu.append(b);
  });
  const [x, y] = anchor(which);
  menu.style.left = Math.min(x, css[0] - 180) + "px"; menu.style.top = y + 4 + "px";
  menu.hidden = false;
}
function closeMenu() { menu.hidden = true; }
document.addEventListener("pointerdown", (e) => { if (!menu.hidden && !menu.contains(e.target) && e.target !== canvas) closeMenu(); });

function type() {
  const [x, y] = anchor(0);
  words.value = str(ex.bb_ui_words(ui));
  words.style.left = x + "px"; words.style.top = y + "px";
  words.hidden = false; words.focus(); words.select();
  ex.bb_ui_editing(ui, 1); mirror();
}
function mirror() {
  const [p, n] = put(words.value);
  ex.bb_ui_set_edit(ui, p, n, [...words.value.slice(0, words.selectionStart)].length, [...words.value.slice(0, words.selectionEnd)].length);
  ex.bb_free(p, n);
}
function endTyping(keep) {
  if (words.hidden) return;
  if (keep) { const [p, n] = put(words.value); ex.bb_ui_commit(ui, p, n); ex.bb_free(p, n); }
  words.hidden = true; ex.bb_ui_editing(ui, 0);
}
words.addEventListener("input", mirror);
words.addEventListener("select", mirror);
words.addEventListener("keyup", mirror);
words.addEventListener("keydown", (e) => {
  e.stopPropagation();
  if (e.key === "Enter") { e.preventDefault(); endTyping(true); }
  else if (e.key === "Escape") { e.preventDefault(); endTyping(false); }
});
words.addEventListener("blur", () => endTyping(true));

// ---------------------------------------------------------------- the keys
const LOW = 36; // C2, where the plug-in's bass sits
const KEYMAP = "zsxdcvgbhnjmq2w3er5t6y7u";
const held = new Set();
function play(midi, on, velocity = 100) {
  if (on) { if (held.has(midi)) return; held.add(midi); start(); }
  else if (!held.delete(midi)) return;
  send({ type: "note", midi, velocity, on });
  const k = keys.querySelector(`[data-m="${midi}"]`);
  if (k) k.classList.toggle("down", on);
}
for (let i = 0; i < 24; i++) {
  const m = LOW + i, black = [1, 3, 6, 8, 10].includes(i % 12);
  const k = document.createElement("button");
  k.type = "button"; k.className = black ? "k b" : "k"; k.dataset.m = m;
  k.setAttribute("aria-label", "note " + m);
  k.addEventListener("pointerdown", (e) => { k.setPointerCapture(e.pointerId); play(m, true); });
  k.addEventListener("pointerup", () => play(m, false));
  k.addEventListener("pointercancel", () => play(m, false));
  keys.append(k);
}
window.addEventListener("keydown", (e) => {
  if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
  const i = KEYMAP.indexOf(e.key.toLowerCase());
  if (i >= 0) { e.preventDefault(); play(LOW + i, true); }
});
window.addEventListener("keyup", (e) => { const i = KEYMAP.indexOf(e.key.toLowerCase()); if (i >= 0) play(LOW + i, false); });
window.addEventListener("blur", () => { for (const m of [...held]) play(m, false); });

$("#midi").addEventListener("click", async (e) => {
  const b = e.currentTarget;
  if (!navigator.requestMIDIAccess) { b.textContent = "No Web MIDI in this browser"; b.disabled = true; return; }
  try {
    const access = await navigator.requestMIDIAccess({ sysex: false });
    const hook = () => { for (const input of access.inputs.values()) input.onmidimessage = midi; };
    access.onstatechange = hook; hook();
    b.textContent = "MIDI keyboard on"; b.disabled = true;
    start();
  } catch { b.textContent = "MIDI was not allowed"; }
});
function midi(e) {
  const [s, d1, d2] = e.data, t = s & 0xf0;
  if (t === 0x90 && d2 > 0) play(d1, true, d2);
  else if (t === 0x80 || (t === 0x90 && d2 === 0)) play(d1, false);
  else if (t === 0xb0 && (d1 === 120 || d1 === 123)) { held.clear(); send({ type: "off" }); }
}
wake.addEventListener("click", start);

// ---------------------------------------------------------------- go
(async () => {
  const bytes = await (await fetch("bassboy.wasm?v=" + V)).arrayBuffer();
  const { instance } = await WebAssembly.instantiate(bytes, {});
  ex = instance.exports; ui = ex.bb_ui_new();
  fit(); new ResizeObserver(fit).observe(stage);
  requestAnimationFrame(frame);
})().catch((e) => { note.textContent = "BassBoY could not start in this browser: " + e.message; });
