"use strict";
// Soup Pantry storefront. Plain DOM, no framework. Every piece of data is put on
// the page as text (never innerHTML), so catalog content can't inject markup.

const CFG = Object.assign({
  supabaseUrl: "", supabaseAnonKey: "", brand: "LucidSoup Drops", tagline: "", legalName: "",
  contactEmail: "", refundDays: 14,
}, window.SHOP_CONFIG || {});
const LIVE = !!(CFG.supabaseUrl && CFG.supabaseAnonKey);
const API = CFG.supabaseUrl.replace(/\/+$/, "");
const HEADERS = { "Content-Type": "application/json", apikey: CFG.supabaseAnonKey, Authorization: `Bearer ${CFG.supabaseAnonKey}` };
const REDUCED = matchMedia("(prefers-reduced-motion: reduce)").matches;
const SVG = "http://www.w3.org/2000/svg";

// ---------------------------------------------------------------- tiny DOM helpers
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  return fill(el, attrs, kids);
}
function s(tag, attrs, ...kids) {
  const el = document.createElementNS(SVG, tag);
  return fill(el, attrs, kids);
}
function fill(el, attrs, kids) {
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.setAttribute("class", v);
    else if (k === "style" && typeof v === "object") for (const [p, val] of Object.entries(v)) el.style.setProperty(p, val);
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid instanceof Node ? kid : String(kid));
  return el;
}
const $ = (q) => document.querySelector(q);
const money = (c) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(c / 100);
const size = (b) => !b ? "" : b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : b >= 1e6 ? `${Math.round(b / 1e6)} MB` : `${Math.max(1, Math.round(b / 1e3))} KB`;
const PLATFORM = { mac: "🍎", windows: "🪟", linux: "🐧", any: "" };
const fileLabel = (f) => (PLATFORM[f.platform] ? PLATFORM[f.platform] + " " : "") + f.label;
const KIND = { plugin: "Plugin", sample_pack: "Sample pack", tool: "Tool", firmware: "Firmware", max_device: "Max for Live", drambo_rack: "Drambo rack", bundle: "Everything" };
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } },
};
async function api(path, init = {}) {
  const res = await fetch(`${API}/functions/v1/${path}`, { ...init, headers: { ...HEADERS, ...init.headers } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || "Something went wrong — please try again.");
  return body;
}
/* What a thing used to cost, when it is a bundle of things that still sell
   one at a time. Only shown when the catalogue says so and the saving is
   real — a struck-through number that is not actually higher is a lie, and
   the one check that stops it is cheaper than the apology. */
const saving = (v) => (v.compare_at_cents && v.compare_at_cents > v.price_cents ? v.compare_at_cents - v.price_cents : 0);

const head = (title, dlg) => h("div", { class: "dlg-head" }, h("h2", {}, title), h("button", { class: "x", "aria-label": "Close", onclick: () => dlg.close() }, "×"));

// ---------------------------------------------------------------- classes (categories) and their colours
const CLASSES = [
  // White, and first: a bundle is not one class beside the others, it is all
  // of them in one box.
  ["Bundles", "#ffffff"],
  ["Instruments", "#E84393"],
  // Green: the shop had no class for an effect, and four of these are
  // nothing else. Lime is next door and cyan is one over, so this sits
  // between them — the one hue the table was not already using.
  ["Effects", "#00e676"],
  ["DJ & Performance", "#2EC4B6"],
  ["Utilities", "#2EC4B6"],
  ["Sample Packs", "#ff6a3d"],
  ["Drambo Racks", "#c77dff"],
  ["Bridges & Max for Live", "#7b9bff"],
  ["Hardware Lab", "#ffb000"],
];
const classColor = (c) => (CLASSES.find(([n]) => n === c) || [null, "#ebe8ff"])[1];
const classOrder = (c) => { const i = CLASSES.findIndex(([n]) => n === c); return i < 0 ? 99 : i; };

// ---------------------------------------------------------------- demo catalog (until Supabase is configured)
const DEMO = [
  ["SoupLoop", "Sl", "Instruments", "plugin", 3900, "Looper · sampler · sequencer with a dubstep bass lab", ["VST3", "AU", "Standalone"]],
  ["Kelp", "Kp", "Instruments", "plugin", 3500, "Modular synth and tracker on a cable canvas", ["VST3", "AU", "Standalone"]],
  ["BassBoY", "Bb", "Instruments", "plugin", 2900, "A screaming robot head that sings dubstep bass", ["VST3", "CLAP", "AU"]],
  ["ScratchSoup", "Sc", "DJ & Performance", "plugin", 2500, "Two psychedelic turntables you can actually scratch", ["VST3", "AU", "Standalone"]],
  ["Snap to C", "C", "Utilities", "plugin", 0, "Tunes any sample to the nearest C for chromatic play", ["VST3", "AU", "CLI"]],
  ["SoupLoop Bridge", "Br", "Bridges & Max for Live", "max_device", 0, "Locks SoupLoop's video lab to Ableton Live's clock", ["Max for Live"]],
  ["DarkEffectFX", "Df", "Hardware Lab", "tool", 0, "An everything-effects engine for a pocket pedal", ["CLI", "C library"]],
  ["SynthSoup", "Ss", "Hardware Lab", "firmware", 0, "Psychedelic custom firmware for a pocket FM synth", ["Firmware"]],
  ["Drambo Instruments", "Di", "Drambo Racks", "drambo_rack", 1200, "Five Code-module synth voices for Drambo, tuned to 432 Hz", ["Drambo Code"]],
  ["Drambo FX Racks", "Dx", "Drambo Racks", "drambo_rack", 1500, "Nine Code-module effects: granular, tape, resonators, reverb", ["Drambo Code"]],
  ["Drambo Utilities", "Du", "Drambo Racks", "drambo_rack", 0, "Sample Stepper and Video Slicer for Drambo, free", ["Drambo Code"]],
].map(([title, symbol, category, kind, price, tagline, formats], i) => ({
  id: "demo-" + i, slug: "demo-" + i, title, symbol, category, kind, tagline, formats, status: "soon", sort: i + 1,
  images: [], preview_url: null, product_files: [], specs: { Status: "Demo listing" },
  description: "Sample listing — the live catalog appears here once the shop is connected to Supabase.",
  variants: [{ id: `demo-${i}`, name: "Default", price_cents: price, image: null }],
}));

let PRODUCTS = [];
let filter = "All";
const isFree = (p) => p.variants[0].price_cents === 0;
const buyable = (p) => p.status === "active";
/* Things that stay off the site, whatever the catalogue says. A row's status
   can be changed by hand in the admin page; this list is the second lock, so
   a product that is meant to stay off cannot come back by one click. Listed
   by catalogue slug and by simulation id. */
const OFF = { slugs: new Set(["ether-radio"]), demos: new Set(["etherradio"]) };
/* A real picture of each plugin: its own window, drawn by the plugin's own
   code from the very build that is for sale (each plugin's snapshot tool, or
   BassBoY's face renderer). No mockups, no stock art. A jar with a shot shows
   the shot and nothing else; a jar without one keeps its painted jar.
   store/shots/README.md says which build each one comes from. */
const SHOTS = window.LUCID_SHOTS || {};
const shotOf = (p) => SHOTS[p.slug] || null;
const symbolOf = (p) => p.symbol || (p.title.replace(/[^A-Za-z]/g, "").slice(0, 2).replace(/^(.)(.?)/, (_, a, b) => a.toUpperCase() + b.toLowerCase()) || "?");
const atomic = (p) => String(PRODUCTS.indexOf(p) + 1).padStart(3, "0");
// A fixed, per-product tilt: chaos that stays put between visits.
function tiltOf(slug) {
  let x = 0;
  for (const ch of slug) x = (x * 31 + ch.charCodeAt(0)) | 0;
  return ((x % 17) / 17) * 1.6 - 0.8;
}

async function loadCatalog() {
  if (!LIVE) return DEMO;
  const url = `${API}/rest/v1/products?select=id,slug,title,tagline,description,images,category,kind,formats,preview_url,sort,status,symbol,specs,` +
    `variants(id,name,image,price_cents,compare_at_cents),product_files(id,label,platform,bytes,sort)&status=in.(active,soon)&kind=neq.physical&order=sort.asc,created_at.desc`;
  const res = await fetch(url, { headers: { apikey: CFG.supabaseAnonKey, Authorization: `Bearer ${CFG.supabaseAnonKey}` } });
  if (!res.ok) throw new Error(`catalog ${res.status}`);
  const rows = await res.json();
  return rows.filter((p) => p.variants?.length && !OFF.slugs.has(p.slug)).map((p) => ({
    ...p,
    variants: p.variants.sort((a, b) => a.price_cents - b.price_cents),
    product_files: (p.product_files || []).sort((a, b) => a.sort - b.sort),
  })).sort((a, b) => classOrder(a.category) - classOrder(b.category) || a.sort - b.sort);
}

// ---------------------------------------------------------------- the pantry: spice jars and soup ingredients
// Every product sits in a spice jar on the rack. Each jar holds one soup
// ingredient, picked by the product's place in the catalogue, so a jar keeps
// its ingredient between visits and no two jars on a short rack hold the same.
const PANTRY = [
  ["Saffron", "threads", "#ff9a1f"], ["Star Anise", "star", "#d0693c"], ["Black Pepper", "corns", "#7a6a8c"],
  ["Bay Leaf", "leaf", "#7fcf52"], ["Garlic", "clove", "#f3e6c8"], ["Chili Flakes", "chili", "#ff2d55"],
  ["Cumin", "seed", "#d0913f"], ["Turmeric", "powder", "#ffc21a"], ["Smoked Paprika", "powder", "#ec4a32"],
  ["Thyme", "leaf", "#8fe09a"], ["Rosemary", "needle", "#6fc28c"], ["Ginger", "chunk", "#f0c070"],
  ["Cardamom", "pod", "#a6dd70"], ["Fennel Seed", "seed", "#c2dc70"], ["Coriander", "corns", "#e0bb80"],
  ["Sea Salt", "crystal", "#e8f4ff"], ["Lemongrass", "needle", "#dcf57e"], ["Dried Mushroom", "chunk", "#b08868"],
  ["Kombu", "leaf", "#38b089"], ["Clove", "pod", "#a0553a"], ["Nutmeg", "corns", "#b8703f"],
  ["Sumac", "powder", "#c8304a"], ["Dill", "needle", "#9ef08a"], ["Miso", "powder", "#e0a452"],
];
const ingredientAt = (i) => PANTRY[((i % PANTRY.length) + PANTRY.length) % PANTRY.length];
const ingredientOf = (p) => ingredientAt(Math.max(0, PRODUCTS.indexOf(p)));
// Category names are catalogue data and stay as they are; only the shelf
// sign changes where a name still says "lab".
const shelfName = (c) => String(c || "").replace(/\bLab\b/g, "Pantry");

// A small seeded random, so the bits in a jar sit in the same place each visit.
function seeded(seed) {
  let x = (seed * 2654435761) >>> 0 || 1;
  return () => ((x = (x ^ (x << 13)) >>> 0, x = (x ^ (x >>> 17)) >>> 0, x = (x ^ (x << 5)) >>> 0) % 10000) / 10000;
}
// The bits of one ingredient, drawn into the jar's contents (jar units: 100 x 130).
function ingredientBits(kind, col, seed, n = 14) {
  const r = seeded(seed + 7), g = s("g", {});
  const dark = "rgba(10,4,18,.45)", lite = "rgba(255,255,255,.55)";
  for (let i = 0; i < n; i++) {
    const x = 20 + r() * 60, y = 64 + r() * 54, a = Math.round(r() * 360);
    const t = `translate(${x.toFixed(1)} ${y.toFixed(1)}) rotate(${a})`;
    switch (kind) {
      case "corns": g.append(s("g", { transform: t }, s("circle", { r: 2.6 + r() * 1.2, fill: col, stroke: dark, "stroke-width": ".8" }), s("circle", { cx: "-.8", cy: "-.9", r: ".8", fill: lite }))); break;
      case "seed": g.append(s("ellipse", { transform: t, rx: "1.5", ry: "3.6", fill: col, stroke: dark, "stroke-width": ".7" })); break;
      case "leaf": g.append(s("path", { transform: t, d: "M-7 0 Q 0 -5 7 0 Q 0 5 -7 0 Z M-6 0 H 6", fill: col, stroke: dark, "stroke-width": ".7" })); break;
      case "needle": g.append(s("line", { transform: t, x1: "-5", x2: "5", y1: "0", y2: "0", stroke: col, "stroke-width": "1.6", "stroke-linecap": "round" })); break;
      case "threads": g.append(s("path", { transform: t, d: "M-6 2 Q -2 -3 2 1 T 7 -1", fill: "none", stroke: col, "stroke-width": "1.3", "stroke-linecap": "round" })); break;
      case "star": if (i % 2) break; g.append(s("path", { transform: t, d: starPath(6.5, 2.4, 8), fill: col, stroke: dark, "stroke-width": ".8" })); break;
      case "clove": if (i % 2) break; g.append(s("path", { transform: t, d: "M0 -6 C 4 -4, 5 3, 0 6 C -5 3, -4 -4, 0 -6 Z", fill: col, stroke: dark, "stroke-width": ".8" })); break;
      case "chili": g.append(s("path", { transform: t, d: "M-5 -2 Q 0 4 6 -1", fill: "none", stroke: col, "stroke-width": "2.6", "stroke-linecap": "round" })); break;
      case "pod": g.append(s("g", { transform: t }, s("ellipse", { rx: "5", ry: "2.4", fill: col, stroke: dark, "stroke-width": ".7" }), s("line", { x1: "-4", x2: "4", y1: "0", y2: "0", stroke: dark, "stroke-width": ".5" }))); break;
      case "chunk": g.append(s("path", { transform: t, d: "M-4 -3 L 3 -4 L 5 1 L 1 4 L -4 2 Z", fill: col, stroke: dark, "stroke-width": ".7" })); break;
      case "crystal": g.append(s("rect", { transform: t, x: "-2", y: "-2", width: "4", height: "4", fill: col, opacity: ".85", stroke: "rgba(160,220,255,.6)", "stroke-width": ".5" })); break;
      default: /* powder */
        for (let k = 0; k < 4; k++) g.append(s("circle", { cx: (x + (r() - .5) * 10).toFixed(1), cy: (y + (r() - .5) * 8).toFixed(1), r: ".9", fill: i % 3 ? lite : dark, opacity: ".6" }));
    }
  }
  return g;
}
function starPath(ro, ri, n) {
  const pts = [];
  for (let i = 0; i < n * 2; i++) {
    const a = (i * Math.PI) / n - Math.PI / 2, rad = i % 2 ? ri : ro;
    pts.push(`${(Math.cos(a) * rad).toFixed(2)},${(Math.sin(a) * rad).toFixed(2)}`);
  }
  return `M${pts.join("L")}Z`;
}
// One spice jar as SVG elements in jar units (100 x 130): lid, glass, contents.
let jarSeq = 0;
const JAR_BODY = "M24 30 H 76 Q 88 32 88 46 V 114 Q 88 127 74 127 H 26 Q 12 127 12 114 V 46 Q 12 32 24 30 Z";
function jarParts(ing, lidCol, seed, fill = 0.68, icon = null) {
  const [, kind, col] = ing, id = `jar${++jarSeq}`;
  if (icon) {
    // the item's own icon fills the bottle, under the glass
    return [
      s("defs", {}, s("clipPath", { id: id + "c" }, s("path", { d: JAR_BODY }))),
      s("path", { class: "jar-back", d: JAR_BODY }),
      s("g", { "clip-path": `url(#${id}c)` },
        s("rect", { x: "0", y: "28", width: "100", height: "102", fill: "#07040d" }),
        s("image", { href: icon, x: "6", y: "36", width: "88", height: "88", preserveAspectRatio: "xMidYMid slice" })),
      s("path", { class: "jar-glass", d: JAR_BODY }),
      s("path", { class: "jar-shine", d: "M20 50 Q 18 80 21 108" }),
      s("rect", { class: "jar-neck", x: "27", y: "22", width: "46", height: "9", rx: "2" }),
      s("rect", { class: "jar-lid", x: "20", y: "4", width: "60", height: "19", rx: "5", fill: lidCol }),
      s("path", { class: "jar-ridges", d: "M28 8 V 19 M36 8 V 19 M44 8 V 19 M52 8 V 19 M60 8 V 19 M68 8 V 19" }),
    ];
  }
  const top = 127 - 97 * fill;
  const surface = `M10 ${top} Q 30 ${top - 3} 50 ${top} T 90 ${top} V 130 H 10 Z`;
  return [
    s("defs", {},
      s("clipPath", { id: id + "c" }, s("path", { d: JAR_BODY })),
      s("linearGradient", { id: id + "g", x1: "0", y1: "0", x2: "0", y2: "1" },
        s("stop", { offset: "0", "stop-color": col, "stop-opacity": ".95" }), s("stop", { offset: "1", "stop-color": col, "stop-opacity": ".55" }))),
    s("path", { class: "jar-back", d: JAR_BODY }),
    s("g", { "clip-path": `url(#${id}c)` },
      s("path", { class: "jar-fill", d: surface, fill: `url(#${id}g)` }),
      ingredientBits(kind, col, seed)),
    s("path", { class: "jar-glass", d: JAR_BODY }),
    s("path", { class: "jar-shine", d: "M20 50 Q 18 80 21 108" }),
    s("rect", { class: "jar-neck", x: "27", y: "22", width: "46", height: "9", rx: "2" }),
    s("rect", { class: "jar-lid", x: "20", y: "4", width: "60", height: "19", rx: "5", fill: lidCol }),
    s("path", { class: "jar-ridges", d: "M28 8 V 19 M36 8 V 19 M44 8 V 19 M52 8 V 19 M60 8 V 19 M68 8 V 19" }),
  ];
}
function jarSvg(ing, lidCol, seed, icon = null) {
  return s("svg", { class: "jar", viewBox: "0 0 100 130", "aria-hidden": "true", focusable: "false" }, ...jarParts(ing, lidCol, seed, 0.68, icon));
}
// Each item's own icon (icons/icons.js). An item without one shows its symbol on the bottle.
const ICONS = window.LUCID_ICONS || {};
const iconOf = (p) => (Object.prototype.hasOwnProperty.call(ICONS, p.slug) ? ICONS[p.slug] : null);

// ---------------------------------------------------------------- the hero: a spice rack over a simmering pot
function buildPantry() {
  const svgEl = $("#apparatus");
  const defs = s("defs", {},
    s("linearGradient", { id: "soupGrad", x1: "0", y1: "0", x2: "1", y2: "1" },
      s("stop", { offset: "0", "stop-color": "#E84393" }), s("stop", { offset: ".45", "stop-color": "#8A5CF6" }),
      s("stop", { offset: ".75", "stop-color": "#2EC4B6" }), s("stop", { offset: "1", "stop-color": "#2EC4B6" })),
    s("linearGradient", { id: "plankGrad", x1: "0", y1: "0", x2: "0", y2: "1" },
      s("stop", { offset: "0", "stop-color": "#6b3f5e" }), s("stop", { offset: "1", "stop-color": "#24132a" })),
    s("linearGradient", { id: "potGrad", x1: "0", y1: "0", x2: "1", y2: "0" },
      s("stop", { offset: "0", "stop-color": "#1a0f24" }), s("stop", { offset: ".35", "stop-color": "#4a2c5c" }), s("stop", { offset: "1", "stop-color": "#120a1a" })),
    s("filter", { id: "swirl", x: "-10%", y: "-10%", width: "120%", height: "120%" },
      s("feTurbulence", { type: "fractalNoise", baseFrequency: "0.03", numOctaves: "2", seed: "7", result: "n" },
        REDUCED ? null : s("animate", { attributeName: "baseFrequency", dur: "18s", values: "0.03;0.05;0.03", repeatCount: "indefinite" })),
      s("feDisplacementMap", { in: "SourceGraphic", in2: "n", scale: "18" })),
    s("filter", { id: "goo" },
      s("feGaussianBlur", { in: "SourceGraphic", stdDeviation: "4", result: "b" }),
      s("feColorMatrix", { in: "b", values: "1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 22 -9" })),
    s("clipPath", { id: "potClip" }, s("ellipse", { cx: "130", cy: "246", rx: "98", ry: "20" })));

  // the rack: two side rails and two shelves of jars
  const lids = ["#E84393", "#2EC4B6", "#8A5CF6", "#ffb000", "#00e676"];
  const rack = s("g", {},
    s("rect", { class: "rail", x: "238", y: "14", width: "8", height: "236", rx: "3" }),
    s("rect", { class: "rail", x: "504", y: "14", width: "8", height: "236", rx: "3" }));
  [[118, 0], [236, 5]].forEach(([y, off]) => {
    for (let i = 0; i < 5; i++) {
      const ing = ingredientAt(off + i * 3 + (off ? 1 : 0));
      const wob = REDUCED ? null : s("animateTransform", { attributeName: "transform", type: "rotate", values: "0 50 130;1.6 50 130;0 50 130;-1.2 50 130;0 50 130", dur: `${5 + i}s`, repeatCount: "indefinite", begin: `${(i * .7).toFixed(1)}s` });
      rack.append(s("g", { transform: `translate(${252 + i * 50} ${y - 64}) scale(.48)` },
        s("g", {}, ...jarParts(ing, lids[(i + off) % lids.length], off * 10 + i, .55 + (i % 3) * .12), wob)));
    }
    rack.append(s("rect", { class: "plank", x: "232", y: y, width: "286", height: "12", rx: "3", fill: "url(#plankGrad)" }));
  });

  // the pot: dark enamel, swirling soup, bubbles, steam
  const bubbles = s("g", {});
  for (let i = 0; i < 9; i++) {
    bubbles.append(s("circle", { class: "bubble", cx: 52 + ((i * 41) % 156), cy: 252 + (i % 3) * 4, r: 2.5 + (i % 4),
      fill: "rgba(255,255,255,.55)", style: { "--t": `${1.8 + (i % 5) * .4}s`, "--d": `${(i * .37).toFixed(2)}s` } }));
  }
  const steam = s("g", { class: "steam-wrap" }, ...[70, 125, 180].map((x, i) =>
    s("path", { class: "steam", d: `M${x} 220 C ${x - 14} 196, ${x + 14} 176, ${x} 150 C ${x - 12} 130, ${x + 10} 112, ${x} 92`, style: { "--d": `${(i * 1.3).toFixed(1)}s` } })));
  const pot = s("g", {},
    s("path", { class: "handle", d: "M30 262 Q 6 262 8 282 Q 10 296 34 292" }),
    s("path", { class: "handle", d: "M230 262 Q 254 262 252 282 Q 250 296 226 292" }),
    s("path", { d: "M32 246 V 330 Q 32 352 60 352 H 200 Q 228 352 228 330 V 246 Z", fill: "url(#potGrad)", stroke: "rgba(232,67,147,.55)", "stroke-width": "2" }),
    s("g", { "clip-path": "url(#potClip)" },
      s("rect", { x: "30", y: "224", width: "200", height: "44", fill: "url(#soupGrad)", filter: "url(#swirl)", class: "liquid" }), bubbles),
    s("ellipse", { cx: "130", cy: "246", rx: "98", ry: "20", fill: "none", stroke: "rgba(200,255,250,.55)", "stroke-width": "2.5" }),
    s("text", { x: "68", y: "372" }, "POT Nº 432 · SOUP OF THE DAY"));

  // the ladle: dips into the pot and drips back
  const ladle = s("g", { class: "ladle" },
    s("path", { d: "M214 30 L 176 176", stroke: "#c7b8e8", "stroke-width": "5", "stroke-linecap": "round", fill: "none" }),
    s("path", { d: "M152 172 Q 152 200 176 200 Q 200 200 200 172 Z", fill: "#2A1F36", stroke: "#c7b8e8", "stroke-width": "2.5" }),
    s("rect", { x: "155", y: "174", width: "42", height: "8", rx: "3", fill: "url(#soupGrad)" }));
  const falling = s("g", { filter: "url(#goo)" },
    ...[0, .65, 1.3].map((d) => s("ellipse", { class: "fall", cx: "176", cy: "202", rx: "4.5", ry: "6.5", fill: "#E84393", style: { "--d": `${d}s` } })));

  // the simmer dial
  const needle = s("line", { x1: "0", y1: "0", x2: "0", y2: "-24", stroke: "#2EC4B6", "stroke-width": "2", "stroke-linecap": "round" });
  const dial = s("g", { transform: "translate(470 312)" },
    s("circle", { r: "32", fill: "rgba(0,0,0,.6)", stroke: "rgba(200,255,250,.55)", "stroke-width": "2" }),
    ...Array.from({ length: 11 }, (_, i) => {
      const a = (-135 + i * 27) * Math.PI / 180;
      return s("line", { class: "tick", x1: (Math.sin(a) * 24).toFixed(1), y1: (-Math.cos(a) * 24).toFixed(1), x2: (Math.sin(a) * 29).toFixed(1), y2: (-Math.cos(a) * 29).toFixed(1) });
    }),
    needle, s("circle", { r: "3", fill: "#fff" }),
    s("text", { x: "-17", y: "19" }, "SIMMER"));
  const sign = s("text", { x: "300", y: "300" }, "SPICE RACK · 432Hz");

  svgEl.replaceChildren(defs, rack, steam, pot, falling, ladle, dial, sign);

  let speed = 1;
  svgEl.addEventListener("pointerenter", () => { speed = 2.4; });
  svgEl.addEventListener("pointerleave", () => { speed = 1; });
  let t = 0, last = performance.now();
  function frame(now) {
    t += speed * Math.min(0.05, (now - last) / 1000);
    last = now;
    needle.setAttribute("transform", `rotate(${(Math.sin(t * 1.1) * 30 + Math.sin(t * 4.2) * 6 + 20).toFixed(1)})`);
    ladle.setAttribute("transform", `rotate(${(Math.sin(t * .8) * 4).toFixed(2)} 214 30)`);
    if (!REDUCED) requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

function buildDrips() {
  const svgEl = $("#drips");
  const w = 1200;
  svgEl.setAttribute("viewBox", `0 0 ${w} 46`);
  const grad = s("linearGradient", { id: "dripGrad", x1: "0", x2: "1" },
    s("stop", { offset: "0", "stop-color": "#E84393" }), s("stop", { offset: ".5", "stop-color": "#2EC4B6" }), s("stop", { offset: "1", "stop-color": "#2EC4B6" }));
  const g = s("g", { filter: "url(#hgoo)", fill: "url(#dripGrad)" }, s("rect", { x: "0", y: "0", width: w, height: "5" }));
  for (let i = 0; i < 22; i++) {
    const x = (i * 211) % w + 20;
    g.append(s("ellipse", { class: "drop", cx: x, cy: "4", rx: 4 + (i % 3) * 2, ry: 6 + (i % 4) * 2,
      style: { "--t": `${4 + (i % 5) * 1.3}s`, "--d": `${((i * 0.83) % 6).toFixed(2)}s` } }));
  }
  svgEl.replaceChildren(s("defs", {}, grad,
    s("filter", { id: "hgoo" }, s("feGaussianBlur", { in: "SourceGraphic", stdDeviation: "3", result: "b" }),
      s("feColorMatrix", { in: "b", values: "1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 18 -7" }))), g);
}

// ---------------------------------------------------------------- audio previews (one at a time)
const player = new Audio();
player.preload = "none";
let playing = null;
function togglePreview(p, btn) {
  if (playing === p.id) { player.pause(); return; }
  player.src = p.preview_url;
  player.play().catch(() => {});
  playing = p.id;
  document.querySelectorAll(".play").forEach((b) => b.setAttribute("aria-pressed", String(b === btn)));
}
player.addEventListener("pause", () => { playing = null; document.querySelectorAll(".play").forEach((b) => b.setAttribute("aria-pressed", "false")); });

// ---------------------------------------------------------------- the periodic table
function renderLegend() {
  const classes = [...new Set(PRODUCTS.map((p) => p.category).filter(Boolean))].sort((a, b) => classOrder(a) - classOrder(b));
  const opts = [["All", null], ...classes.map((c) => [c, classColor(c)])];
  if (PRODUCTS.some(isFree)) opts.push(["Free", "#2EC4B6"]);
  if (PRODUCTS.some((p) => !buyable(p)) && PRODUCTS.some(buyable)) opts.push(["Available now", "#2EC4B6"]);
  $("#legend").replaceChildren(...opts.map(([c, col]) =>
    h("button", { class: "chip", style: col ? { "--c": col } : null, "aria-pressed": String(c === filter), onclick: () => { filter = c; renderLegend(); renderTable(); } },
      col ? h("i", { "aria-hidden": "true" }) : null, shelfName(c))));
}
function shown(p) {
  return filter === "All" || p.category === filter || (filter === "Free" && isFree(p)) || (filter === "Available now" && buyable(p));
}
function element(p) {
  const c = classColor(p.category);
  const v = p.variants[0];
  const ing = ingredientOf(p);
  const tile = h("button", { class: "el", style: { "--ing": ing[2] }, "aria-label": `${p.title}, ${shelfName(p.category) || KIND[p.kind] || ""}, ${v.price_cents ? money(v.price_cents) : "free"}${saving(v) ? `, down from ${money(v.compare_at_cents)}` : ""}${buyable(p) ? "" : ", still simmering"}`,
    onclick: () => openProduct(p.slug, true) },
    h("div", { class: "el-top" }, h("span", {}, `Nº ${atomic(p)}`),
      h("b", {}, saving(v) ? h("s", { class: "was" }, money(v.compare_at_cents)) : null, v.price_cents ? money(v.price_cents) : "FREE")),
    h("div", { class: "jarbox", "aria-hidden": "true" }, jarSvg(ing, c, PRODUCTS.indexOf(p) + 1, iconOf(p)),
      iconOf(p) ? null : h("div", { class: "jar-label" }, h("div", { class: "el-sym" }, symbolOf(p)))),
    h("div", { class: "el-name" }, p.title),
    h("div", { class: "el-sub" }, h("span", {}, KIND[p.kind] || ""),
      h("span", {}, (p.formats || []).filter((f) => f !== KIND[p.kind]).slice(0, 2).join(" · "))),
    buyable(p) ? null : h("span", { class: "stamp" }, "STILL SIMMERING"),
    h("span", { class: "goo" }), h("span", { class: "goo" }));
  return h("div", { class: "cell", style: { "--c": c, "--tilt": `${tiltOf(p.slug).toFixed(2)}deg` } }, tile,
    p.preview_url ? h("button", { class: "play", "aria-pressed": "false", "aria-label": `Play preview of ${p.title}`, onclick: (e) => togglePreview(p, e.currentTarget) }, "▶") : null);
}
function renderTable() {
  const list = PRODUCTS.filter(shown);
  const groups = new Map();
  for (const p of list) {
    const k = p.category || KIND[p.kind] || "Other";
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(p);
  }
  $("#table").replaceChildren(...(list.length ? [...groups].map(([name, items]) =>
    h("section", { class: "group", style: { "--c": classColor(name), "--n": String(Math.min(items.length, 3)) }, "aria-label": `${shelfName(name)} shelf` },
      h("h3", {}, `${shelfName(name)} · ${items.length}`),
      h("div", { class: "elements" }, items.map(element))))
    : [h("div", { class: "empty" }, "Nothing on this shelf yet. The pot is still simmering ✦")]));
  const live = PRODUCTS.filter(buyable).length;
  $("#table-meta").textContent = `${PRODUCTS.length} jars · ${live} on sale now`;
  $("#r-count").textContent = String(PRODUCTS.length).padStart(2, "0");
  $("#r-classes").textContent = String(new Set(PRODUCTS.map((p) => p.category)).size).padStart(2, "0");
  $("#r-free").textContent = String(PRODUCTS.filter(isFree).length).padStart(2, "0");
}

// ---------------------------------------------------------------- jar sheet (deep-linkable: ?p=slug)
const baseTitle = document.title;
function setSeo(p) {
  document.title = p ? `${p.title} — ${CFG.brand}` : baseTitle;
  $('meta[name="description"]').setAttribute("content", p ? (p.tagline || p.description || p.title).slice(0, 155) : CFG.tagline || "");
  document.getElementById("ld")?.remove();
  if (!p) return;
  const ld = h("script", { type: "application/ld+json", id: "ld" });
  ld.textContent = JSON.stringify({
    "@context": "https://schema.org", "@type": "Product", name: p.title, image: p.images, description: p.tagline || p.description,
    brand: { "@type": "Brand", name: CFG.brand },
    ...(buyable(p) ? { offers: p.variants.map((x) => ({ "@type": "Offer", price: (x.price_cents / 100).toFixed(2), priceCurrency: "USD", availability: "https://schema.org/InStock", url: location.href })) } : {}),
  });
  document.head.append(ld);
}

function freeForm(p) {
  const email = h("input", { type: "email", required: true, placeholder: "Your email", autocomplete: "email", "aria-label": "Email" });
  const consent = h("input", { type: "checkbox" });
  const out = h("div", { role: "status", class: "small" });
  const go = h("button", { class: "btn primary", type: "submit" }, "Scoop it free →");
  return h("form", { class: "free", onsubmit: async (e) => {
    e.preventDefault();
    if (!LIVE) { out.textContent = "Demo mode — connect Supabase in config.js to give packs away."; return; }
    go.disabled = true; out.textContent = "Scooping…";
    try {
      const r = await api("claim-free", { method: "POST", body: JSON.stringify({ product_id: p.id, email: email.value, consent: consent.checked }) });
      if (r.token) { $("#pdp").close(); openDownloads({ token: r.token }); return; }
      out.textContent = `✦ Sent! Check ${email.value} for your download link (and your spam folder, just in case).`;
    } catch (err) {
      out.textContent = err.message; go.disabled = false;
    }
  } }, email, h("label", { class: "chk" }, consent, "Email me when new jars arrive. Unsubscribe any time."), go, out);
}

function openProduct(slug, push) {
  const p = PRODUCTS.find((x) => x.slug === slug);
  if (!p) return;
  if (push) history.pushState({ p: slug }, "", `?p=${encodeURIComponent(slug)}`);
  let v = p.variants[0];
  const dlg = $("#pdp");
  const c = classColor(p.category);
  dlg.style.setProperty("--c", c);

  function draw() {
    // Picking a different format rebuilds the sheet, which throws away the
    // "Try it" button but not the audio behind it.
    stopSimulation();
    const inCart = cart.some((l) => l.variant_id === v.id);
    const free = v.price_cents === 0;
    // with the simulations off, a recipe card line that sends people to one would point at nothing
    const specs = Object.entries(p.specs || {}).filter(([k]) => OFFER_SIMULATIONS || !["Simulation", "Try before"].includes(k));
    let action;
    if (!buyable(p)) {
      // Two different "not yet": nothing has been built, or it is built and
      // sitting right there in the Contents list below. Telling somebody the
      // files do not exist while naming two of them reads as a shop that does
      // not know what it has.
      action = h("div", { class: "notice" }, p.product_files?.length
        ? "◉ STILL SIMMERING — the build is finished and listed below; this jar just isn't on sale yet. Check back soon."
        : "◉ STILL SIMMERING — this jar is on the shelf but its files aren't released yet. Check back soon.");
    } else if (free) {
      action = freeForm(p);
    } else {
      action = h("div", { class: "buy" },
        h("button", { class: "btn primary", disabled: inCart, onclick: () => { addToCart(p, v); dlg.close(); openCart(); } }, inCart ? "In your cart ✓" : "Add to cart"),
        inCart ? h("button", { class: "btn", onclick: () => { dlg.close(); openCart(); } }, "Go to cart") : null);
    }
    dlg.replaceChildren(
      head(`Jar Nº ${atomic(p)} · ${shelfName(p.category) || KIND[p.kind] || ""} · ${buyable(p) ? "ready" : "still simmering"}`, dlg),
      h("div", { class: "dlg-body sheet" },
        h("div", {},
          shotOf(p)
            ? h("figure", { class: "bigshot" },
                h("img", { src: shotOf(p).src, width: shotOf(p).w, height: shotOf(p).h, alt: `${p.title}'s window` }),
                h("figcaption", {}, "The plugin's own window, from the build for sale"))
            : h("div", { class: "big", style: { "--ing": ingredientOf(p)[2] } }, jarSvg(ingredientOf(p), c, PRODUCTS.indexOf(p) + 1, iconOf(p)),
                iconOf(p) ? null : h("div", { class: "jar-label" }, h("small", {}, `Nº ${atomic(p)}`), h("span", { "aria-hidden": "true" }, symbolOf(p))),
                h("em", { class: "kind" }, KIND[p.kind] || "")),
          ...(p.images || []).slice(0, 3).map((src) => h("img", { src, alt: p.title, loading: "lazy" })),
          p.preview_url ? h("audio", { controls: true, preload: "none", src: p.preview_url, "aria-label": "Preview" }) : null),
        h("div", {},
          h("h3", {}, p.title),
          p.tagline ? h("p", { class: "tagline" }, p.tagline) : null,
          free ? h("div", { class: "price free" }, "FREE")
               : h("div", { class: "price" }, money(v.price_cents),
                   saving(v) ? h("span", { class: "save" }, h("s", {}, money(v.compare_at_cents)),
                     " \u00b7 save " + money(saving(v))) : null),
          p.variants.length > 1 ? h("div", { class: "fmts", role: "group", "aria-label": "Options" }, p.variants.map((x) =>
            h("button", { class: "chip", "aria-pressed": String(x.id === v.id), onclick: () => { v = x; draw(); } }, `${x.name} · ${x.price_cents ? money(x.price_cents) : "free"}`))) : null,
          p.formats?.length ? h("div", { class: "fmts" }, p.formats.map((f) => h("span", { class: "fmt" }, f))) : null,
          action,
          buyable(p) ? h("p", { class: "small" }, free ? "Free download · no account needed" : "Instant download after payment · yours to keep") : null,
          simulation(p),
          liveDevice(p),
          specs.length ? h("table", { class: "labdata" }, h("caption", {}, "Recipe card"),
            h("tbody", {}, specs.map(([k, val]) => h("tr", {}, h("th", { scope: "row" }, k), h("td", {}, String(val)))))) : null,
          p.product_files?.length ? [h("div", { class: "cap" }, "Contents"), h("ul", { class: "files" }, p.product_files.map((f) =>
            h("li", {}, h("span", {}, fileLabel(f)), h("span", { class: "sz" }, size(f.bytes)))))] : null,
          h("div", { class: "desc" }, p.description || ""))));
  }
  draw();
  setSeo(p);
  if (!dlg.open) dlg.showModal();
}

// The order they were built in, which is also the order they make sense in:
// the measuring tools, then the effects, then the instruments and the links.
const BENCH = ["spectraeye", "looprepeat", "syrupvox", "grainstorm", "mischief",
               "mindbloom", "blackwidow", "hydra", "bassboy", "euclidrings", "kelp", "snaptoc", "osclink"];

/* A few products do not need simulating because the real thing already runs
   in a browser. SynthSoup is the instrument's own firmware compiled to
   WebAssembly — not a model of it, the code off the device — so the pantry
   frames that rather than pretending to be it. Same origin, which is why
   frame-src 'self' is enough. */
const LIVE_DEVICE = {
  "SynthSoup": {
    src: "/synthsoup/webapp/play/",
    height: 980,
    label: "\u25b6 Run the firmware here",
    tag: "the real firmware \u00b7 nothing is downloaded",
    note: "This is not a simulation. It is the instrument's own firmware, compiled to WebAssembly and running in this page.",
  },
  "BassBoY": {
    src: "try/bassboy/",
    // the head is 4:3, with the wake button and the keys under it
    aspect: 0.75, extra: 190,
    label: "\u25b6 Play the real BassBoY here",
    tag: "the real plug-in \u00b7 nothing is installed",
    note: "This is not a simulation. It is BassBoY's own engine and its own head, built from the source of the build for sale to WebAssembly, running in this page. It sends and keeps nothing.",
  },
};

// ---------------------------------------------------------------- the simulation
/* Every plugin in here has a simulation built in demos.js: the real signal
   path, in Web Audio, in the page — not a video of one. It is wired by name
   (lucidDemos.find), so a jar only offers one if a simulation for it
   actually exists.

   It mounts on a click rather than with the sheet. Two reasons: an AudioContext
   started without a gesture is suspended by every browser, and opening a
   jar sheet should not start making noise at somebody. */
/* Whatever is playing, anywhere on the page. A simulation holds an oscillator
   bank and a requestAnimationFrame loop; hiding the dialog it lives in stops
   neither, so closing a sheet with a running simulation left it playing to an
   empty screen. One at a time, and it is stopped before the next starts. */
let running = null;
function stopSimulation() {
  if (!running) return;
  try { running.dispose(); } catch (err) { /* already gone */ }
  running = null;
}

/* The real device, framed. Mounted on a click like the simulations: it is a
   megabyte of WebAssembly and it makes noise, and neither should happen
   because somebody opened a jar sheet. */
/* The JUCE plug-ins, each built from the source of its build for sale to WebAssembly
   (try/plugin/, listed in try/plugin/plugins.js). One player page runs any of them. */
const JUCE_WEB = window.JUCE_WEB_PLUGINS || {};
const JUCE_WEB_LIMITS = window.JUCE_WEB_LIMITS || {};
function liveOf(p) {
  if (LIVE_DEVICE[p.title]) return LIVE_DEVICE[p.title];
  if (!Object.prototype.hasOwnProperty.call(JUCE_WEB, p.slug)) return null;
  return {
    src: "try/plugin/?p=" + encodeURIComponent(p.slug),
    fit: true,
    label: `\u25b6 Play the real ${p.title} here`,
    tag: "the real plug-in \u00b7 nothing is installed",
    note: `This is not a simulation. It is ${p.title}'s own code and its own window, built from the source of the build for sale to WebAssembly, running in this page. It sends and keeps nothing.`
      + (JUCE_WEB_LIMITS[p.slug] ? " " + JUCE_WEB_LIMITS[p.slug] : ""),
  };
}

function liveDevice(p) {
  const d = liveOf(p);
  if (!d) return null;
  const slot = h("div", { class: "demo-host" });
  const panel = h("div", { class: "demo", hidden: true },
    h("div", { class: "demo-bar" }, h("h3", {}, "The instrument",
      h("small", {}, d.tag))),
    h("p", { class: "demo-blurb" }, d.note),
    slot);
  const open = h("button", { class: "btn", type: "button" }, d.label);
  open.addEventListener("click", () => {
    open.remove();
    panel.hidden = false;
    const frame = h("iframe", {
      src: d.src,
      title: `${p.title}, running`,
      loading: "lazy",
      style: { width: "100%", height: (d.height || 600) + "px", border: "0", "border-radius": "6px" },
      allow: d.fit ? "midi; autoplay; microphone" : "midi; autoplay",
    });
    slot.replaceChildren(frame);
    if (d.fit) {
      // the player page says how tall it is
      const fromPlayer = (e) => {
        if (e.source !== frame.contentWindow || e.origin !== location.origin || !e.data) return;
        const n = Number(e.data.tryHeight);
        if (n > 100 && n < 4000) frame.style.height = Math.ceil(n) + "px";
      };
      window.addEventListener("message", fromPlayer);
    }
    if (d.aspect) {
      const size = () => { frame.style.height = Math.round(Math.min(slot.clientWidth, 960) * d.aspect + d.extra) + "px"; };
      size();
      new ResizeObserver(size).observe(slot);
    }
  });
  return h("div", { class: "demo-wrap" }, open, panel);
}

/* "Try it" offers the real plugin or nothing. The Web Audio simulations in
   demos.js are stand-ins written for the page, not the plugins' own code, so
   the shop no longer offers them as a way to try a plugin. They stay in
   demos.js (the demos page uses them); set this to true to bring them back. */
const OFFER_SIMULATIONS = false;

function simulation(p) {
  if (!OFFER_SIMULATIONS) return null;
  const D = window.lucidDemos;
  const id = D && D.find ? (D.find(p.title) || D.find(p.slug)) : null;
  if (!id || OFF.demos.has(id)) return null;

  const host = h("div", { class: "demo-host" });
  const panel = h("div", { class: "demo", hidden: true },
    h("div", { class: "demo-bar" }, h("h3", {}, "Simulation", h("small", {}, "runs in this page \u00b7 nothing is downloaded"))),
    host);
  const open = h("button", { class: "btn", type: "button" }, "\u25b6 Try it in the page");
  open.addEventListener("click", () => {
    open.remove();
    panel.hidden = false;
    host.replaceChildren(h("p", { class: "demo-none" }, "Starting the simulation\u2026"));
    try {
      running = D.mount(id, host);
    } catch (err) {
      // A simulation that will not start is a broken toy, not a broken shop:
      // say so here and leave the rest of the sheet alone.
      host.replaceChildren(h("p", { class: "demo-none" }, "The simulation could not start in this browser. The plugin itself is unaffected."));
    }
  });
  return h("div", { class: "demo-wrap" }, open, panel);
}

// ---------------------------------------------------------------- cart (one of each: they're downloads)
let cart = store.get("lib-cart", []);
function saveCart() {
  store.set("lib-cart", cart);
  $("#cart-count").textContent = cart.length;
  $("#cart-count").dataset.n = cart.length;
}
function addToCart(p, v) {
  if (cart.some((l) => l.variant_id === v.id)) return;
  cart.push({ variant_id: v.id, slug: p.slug, title: p.title, name: v.name, price_cents: v.price_cents, symbol: symbolOf(p), category: p.category || "" });
  saveCart();
}
// Re-price the saved cart against the live catalog; drop anything gone, free, or not released.
function reconcileCart() {
  const live = new Map(PRODUCTS.filter(buyable).flatMap((p) => p.variants.map((v) => [v.id, v])));
  cart = cart.filter((l) => live.get(l.variant_id)?.price_cents > 0).map((l) => ({ ...l, price_cents: live.get(l.variant_id).price_cents }));
  saveCart();
}

function openCart() {
  const dlg = $("#cart");
  const err = h("div", { class: "err", role: "alert" });
  const total = cart.reduce((a, l) => a + l.price_cents, 0);
  const checkout = h("button", { class: "btn primary", style: { width: "100%", "justify-content": "center" }, disabled: !cart.length, onclick: go }, "Checkout securely →");

  async function go() {
    if (!LIVE) { err.textContent = "Demo mode — connect Supabase in config.js to take real orders."; return; }
    checkout.disabled = true; checkout.textContent = "Opening Stripe…";
    try {
      const body = await api("checkout", { method: "POST", body: JSON.stringify({ items: cart.map((l) => ({ variant_id: l.variant_id })) }) });
      const url = new URL(body.url);
      if (url.protocol !== "https:" || !/(^|\.)stripe\.com$/.test(url.hostname)) throw new Error("Unexpected checkout address.");
      location.href = url.href;
    } catch (e) {
      err.textContent = e.message;
      checkout.disabled = false; checkout.textContent = "Checkout securely →";
    }
  }

  dlg.replaceChildren(
    head("Your cart", dlg),
    h("div", { class: "dlg-body" },
      cart.length ? cart.map((l) => h("div", { class: "line" },
        h("div", { class: "sym", style: { "--c": classColor(l.category) } }, l.symbol || "?"),
        h("div", {},
          h("div", { class: "t" }, l.title + (l.name && l.name !== "Default" ? ` — ${l.name}` : "")),
          h("button", { class: "rm", onclick: () => { cart = cart.filter((x) => x !== l); saveCart(); openCart(); } }, "remove")),
        h("div", { class: "price", style: { "font-size": "15px" } }, money(l.price_cents))))
        : h("p", { class: "small" }, "The pot is empty."),
      h("div", { class: "total" }, h("span", {}, "Total"), h("span", {}, money(total))),
      h("p", { class: "small" }, "Downloads unlock the moment payment goes through. Taxes, if any, are shown at checkout."),
      checkout, err));
  if (!dlg.open) dlg.showModal();
}

// ---------------------------------------------------------------- downloads page (?dl=token, or right after checkout)
async function openDownloads({ token, session, number }) {
  const dlg = $("#downloads");
  const body = h("div", { class: "dlg-body" }, h("p", { class: "small" }, "Fetching your files…"));
  dlg.replaceChildren(head(number ? `Order ${number}` : "Your downloads", dlg), body);
  if (!dlg.open) dlg.showModal();
  if (!LIVE) { body.replaceChildren(h("p", { class: "small" }, "Demo mode — no downloads yet.")); return; }

  let r;
  try {
    // Right after checkout the payment webhook can take a few seconds to land.
    for (let i = 0; i < 15; i++) {
      r = await api(`download?${token ? "token=" + encodeURIComponent(token) : "session=" + encodeURIComponent(session)}`);
      if (!r.pending) break;
      body.replaceChildren(h("p", { class: "small" }, "Payment received — unlocking your downloads…"));
      await new Promise((ok) => setTimeout(ok, 2000));
    }
  } catch (e) {
    body.replaceChildren(h("p", { class: "err" }, e.message), h("p", { class: "small" }, "Use My downloads to get your links by email."));
    return;
  }
  if (r.pending) {
    body.replaceChildren(h("p", {}, "Your payment went through. The download link is on its way by email — it can take a minute."));
    return;
  }
  token = token || r.token;
  // Make the address bar the permanent link, so a bookmark brings them back.
  history.replaceState({}, "", `?dl=${encodeURIComponent(token)}`);
  const fileUrl = (id) => `${API}/functions/v1/download?token=${encodeURIComponent(token)}&file=${encodeURIComponent(id)}`;
  body.replaceChildren(
    r.free ? h("p", {}, "✦ Extraction complete. Enjoy!") : h("p", {}, `✦ Thank you! Order ${r.number} is paid and ready.`),
    ...r.items.map((it) => h("div", { class: "dl" },
      h("h3", {}, it.title),
      it.files.length ? it.files.map((f) => h("a", { class: "btn", href: fileUrl(f.id), rel: "nofollow noreferrer" },
        h("span", {}, "⬇ ", fileLabel(f)), h("span", { class: "small" }, size(f.bytes))))
        : h("p", { class: "small" }, "Files are being prepared — we'll email you when they're ready."))),
    h("p", { class: "small" }, `Bookmark this page: it's your personal download link. ${r.downloads_left} downloads left on this order.`));
}

// ---------------------------------------------------------------- "My downloads": links by email
function openLibrary() {
  const dlg = $("#library");
  const out = h("div", { role: "status", style: { "margin-top": "12px" } });
  const email = h("input", { type: "email", placeholder: "Email used at checkout", required: true, autocomplete: "email", "aria-label": "Email" });
  const go = h("button", { class: "btn primary", type: "submit" }, "Email me my links");
  const form = h("form", { class: "track", onsubmit: async (e) => {
    e.preventDefault();
    if (!LIVE) { out.replaceChildren(h("p", { class: "small" }, "Demo mode — no orders yet.")); return; }
    go.disabled = true;
    try {
      const r = await api("resend-downloads", { method: "POST", body: JSON.stringify({ email: email.value }) });
      out.replaceChildren(h("p", {}, "✦ " + r.message));
    } catch (err) {
      out.replaceChildren(h("p", { class: "err" }, err.message));
      go.disabled = false;
    }
  } }, h("p", { class: "small", style: { margin: "0" } }, "Bought something or scooped a free jar? We'll email you fresh download links."), email, go);
  dlg.replaceChildren(head("My downloads", dlg), h("div", { class: "dlg-body" }, form, out));
  dlg.showModal();
}

// ---------------------------------------------------------------- policies (review these with your own situation in mind)
function policies() {
  const who = CFG.legalName || CFG.brand;
  const mail = CFG.contactEmail;
  // A function, not one element: a DOM node can only live in one place.
  const contact = () => mail ? h("a", { href: `mailto:${mail}` }, mail) : "the email address your download link came from";
  const P = (...t) => h("p", {}, ...t);
  return {
    license: ["License", [
      P(h("b", {}, "Sample packs. "), "Use the sounds royalty-free in your own music and audio productions, including commercial releases, streams, sync and client work. No credit needed (though it's appreciated)."),
      P("You may not resell, share, or redistribute the samples themselves, alone or in another sample pack, sound library, or instrument, or upload them to sample-sharing sites."),
      P(h("b", {}, "Plugins and tools. "), "A license for one person, installable on all of your own computers. Anything you make with them is yours. Don't share the installers or your download link."),
      P(h("b", {}, "Open-source jars. "), "Some items (marked on their recipe card) include open-source components or are open source themselves; their own licences come in the download and take precedence for those parts."),
      P(`All rights not granted here are reserved by ${who}.`),
    ]],
    refunds: ["Refunds", [
      P("Downloads are delivered instantly and can't be returned, so all sales are final once a file has been downloaded."),
      P("But if something doesn't work (a corrupt file, or a plugin that won't run on a supported system), email ", contact(), ` within ${CFG.refundDays} days. We'll fix it, or refund you in full if we can't.`),
      P("Bought the same thing twice by accident? Email us and we'll refund the duplicate."),
    ]],
    privacy: ["Privacy", [
      P(`${who} collects only what's needed to deliver your downloads: your email address, plus your name if you pay by card.`),
      P("Payments are processed by Stripe; we never see or store your card details."),
      P("We email you your download links and anything about your order. If you ticked the box, we also email you about new releases, and you can unsubscribe any time. We never sell your data."),
      P("To stop abuse, we keep a scrambled (hashed) form of your IP address with checkout and download requests for a limited time. This site stores your cart in your browser only."),
      P("To see or delete your data, email ", contact(), "."),
    ]],
    terms: ["Terms", [
      P(`By buying or downloading from ${who} you agree to these terms and the License. Prices are in USD; the price you pay is the one shown at checkout.`),
      P("Each order's download link allows a limited number of downloads. If you run out, email us and we'll reset it."),
      P("Plugins, tools and firmware are provided as-is: check the requirements on each item's recipe card before buying. Firmware marked untested on hardware is installed at your own risk. Our liability is limited to the amount you paid."),
    ]],
    contact: ["Contact", [
      P("Questions, download problems, or license questions? Email ", contact(), ". We answer within 1–2 business days."),
      P("Include your order number (it starts with SL) to speed things up."),
    ]],
  };
}

/* ---- the bench ----
   Every simulation, whether or not a product in the catalogue is named after
   it. Thirteen of these are on the bench (Ether Radio is kept off); at the time of writing the catalogue names two
   of them, so without this the other eleven would be built, working and
   unreachable. A jar sheet is still the better place to meet one — this
   is the way in for the rest. */
function openBench(pick) {
  const D = window.lucidDemos;
  const dlg = $("#bench");
  if (!D || !D.find) {
    dlg.replaceChildren(head("The bench", dlg),
      h("div", { class: "dlg-body" }, h("p", { class: "demo-none" }, "The simulations could not be loaded.")));
    return void dlg.showModal();
  }
  const ids = BENCH.filter((id) => D.has(id) && !OFF.demos.has(id));
  let current = pick && ids.includes(pick) ? pick : ids[0];

  function draw() {
    stopSimulation();
    const host = h("div", { class: "demo-host" });
    dlg.replaceChildren(head("The bench", dlg),
      h("div", { class: "dlg-body" },
        h("p", { class: "small" }, "The real signal path of each plugin, running in this page. Nothing is downloaded and nothing is bought."),
        h("div", { class: "fmts", role: "group", "aria-label": "Choose a simulation" }, ids.map((id) =>
          h("button", { class: "chip", "aria-pressed": String(id === current), onclick: () => { current = id; draw(); } }, D.titleOf(id)))),
        h("div", { class: "demo" }, host)));
    try {
      running = D.mount(current, host);
    } catch (err) {
      host.replaceChildren(h("p", { class: "demo-none" }, "That simulation could not start in this browser."));
    }
  }
  draw();
  if (!dlg.open) dlg.showModal();
}

// ---------------------------------------------------------------- wiring
function wire() {
  document.querySelectorAll("[data-policy]").forEach((b) => b.addEventListener("click", () => {
    const [title, body] = policies()[b.dataset.policy];
    const dlg = $("#policy");
    dlg.replaceChildren(head(title, dlg), h("div", { class: "dlg-body policy" }, body));
    dlg.showModal();
  }));
  // Close dialogs by clicking the backdrop.
  document.querySelectorAll("dialog").forEach((d) => d.addEventListener("click", (e) => { if (e.target === d) d.close(); }));
  // the bench is every simulation in one place: off with them
  document.querySelectorAll("[data-bench]").forEach((b) => OFFER_SIMULATIONS ? b.addEventListener("click", () => openBench()) : b.remove());
  $("#btn-cart").addEventListener("click", openCart);
  $("#btn-library").addEventListener("click", openLibrary);
  // A dialog closing is the only signal that the thing inside it is finished.
  $("#bench").addEventListener("close", stopSimulation);
  $("#pdp").addEventListener("close", stopSimulation);
  $("#pdp").addEventListener("close", () => {
    if (new URLSearchParams(location.search).has("p")) history.pushState({}, "", location.pathname);
    setSeo(null);
  });
  $("#downloads").addEventListener("close", () => {
    if (new URLSearchParams(location.search).has("dl")) history.replaceState({}, "", location.pathname);
  });
  addEventListener("popstate", () => {
    const slug = new URLSearchParams(location.search).get("p");
    if (slug) openProduct(slug, false);
    else if ($("#pdp").open) $("#pdp").close();
  });
}

(async function boot() {
  wire();
  buildDrips();
  buildPantry();
  $("#brand").textContent = CFG.brand;
  if (CFG.tagline) $("#hero-tag").textContent = CFG.tagline;
  $("#copy").textContent = `© ${new Date().getFullYear()} ${CFG.legalName || CFG.brand}`;

  const q = new URLSearchParams(location.search);
  const banners = $("#banners");
  if (q.has("cancelled")) {
    banners.append(h("div", { class: "banner info" }, "Checkout cancelled — your cart is saved."));
    history.replaceState({}, "", location.pathname);
  }
  if (!LIVE) banners.append(h("div", { class: "banner info" }, "Demo mode: sample catalog. Fill in config.js to go live."));
  // A download link that failed comes back here with the reason.
  if (q.get("err")) banners.append(h("div", { class: "banner info", role: "alert" }, q.get("err")));
  if (q.has("paid")) { cart = []; }
  saveCart();

  // The downloads page doesn't need the catalog: open it straight away.
  if (q.get("dl")) openDownloads({ token: q.get("dl") });
  else if (q.get("session")) openDownloads({ session: q.get("session"), number: q.get("paid") });

  try {
    PRODUCTS = await loadCatalog();
  } catch (e) {
    console.error(e);
    $("#table").replaceChildren(h("div", { class: "empty" }, "The pantry is closed for a moment — try again in a minute."));
    return;
  }
  if (LIVE) reconcileCart();
  renderLegend();
  renderTable();
  if (q.get("p")) openProduct(q.get("p"), false);
})();
