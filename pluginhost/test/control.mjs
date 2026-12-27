// The parts of the host that are not plugins: the site it serves, the threads
// that keep one slow render from stalling everything else, and remote control.
//
// Remote control is checked for real, not mocked. Under Xvfb (started here if
// there is no DISPLAY) the host's XTest calls move a real X pointer and press
// real X keys, and xev, listening on the root window, reports what arrived. So
// "a move to the middle lands in the middle" is measured where it matters: in
// the X server.
//
// Anything this machine cannot run is reported as SKIP with the reason, never
// counted as a pass.

import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import net from "node:net";

const HERE = dirname(fileURLToPath(import.meta.url));
const CMD = (process.env.PLUGINHOST_CMD || join(HERE, "..", "pluginhost")).split(/\s+/).filter(Boolean);
const SCAN = process.env.PLUGINHOST_SCAN || HERE;
const START_MS = Number(process.env.PLUGINHOST_START_MS || 8000);
const UNDER_WINE = !!process.env.PLUGINHOST_CMD && /wine/.test(process.env.PLUGINHOST_CMD);
const TOKEN = "controltoken000000000000000000000000000000000000";
const OFF_MSG = "Remote control is off. Start the helper with --allow-control.";

let pass = 0, fail = 0, skip = 0;
const ok = (name, cond, extra = "") => {
   if (cond) { pass++; console.log(`  ok   ${name}`); }
   else { fail++; console.log(`  FAIL ${name}${extra ? "  — " + extra : ""}`); }
};
const skipped = (name, why) => { skip++; console.log(`  SKIP ${name}  — ${why}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const has = (prog) => spawnSync("sh", ["-c", `command -v ${prog}`]).status === 0;

// ------------------------------------------------------------------ a host

const hosts = [];
function startHost(port, args = [], env = {}) {
   const child = spawn(CMD[0], [...CMD.slice(1), "--no-open", "--token", TOKEN, "--port", String(port),
      "--scan", SCAN, ...args], { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ...env } });
   const h = { port, child, log: "", base: `http://127.0.0.1:${port}` };
   child.stdout.on("data", (d) => (h.log += d));
   child.stderr.on("data", (d) => (h.log += d));
   hosts.push(h);
   h.api = (path, init = {}) =>
      fetch(h.base + path, { ...init, headers: { "x-pluginhost-token": TOKEN, ...(init.headers || {}) } });
   h.up = async () => {
      const until = Date.now() + START_MS;
      while (Date.now() < until) {
         try { if ((await h.api("/api/health")).ok) return true; } catch {}
         await sleep(100);
      }
      return false;
   };
   h.stop = async () => {
      if (h.child.exitCode !== null) return;
      const gone = new Promise((r) => h.child.once("exit", r));
      h.child.kill("SIGTERM");
      await Promise.race([gone, sleep(3000)]);
   };
   return h;
}

// fetch() tidies a URL before it sends it ("/../x" becomes "/x"), which is the
// very thing a traversal test must not have done for it. So: a raw socket.
function raw(port, target, headers = {}, host = `127.0.0.1:${port}`) {
   return new Promise((resolve, reject) => {
      const s = net.connect(port, "127.0.0.1");
      let data = Buffer.alloc(0);
      s.on("data", (d) => (data = Buffer.concat([data, d])));
      s.on("error", reject);
      s.on("end", () => {
         const text = data.toString("latin1");
         const split = text.indexOf("\r\n\r\n");
         const lines = text.slice(0, split).split("\r\n");
         const status = Number(lines[0].split(" ")[1]);
         const hdrs = {};
         for (const l of lines.slice(1)) {
            const i = l.indexOf(":");
            hdrs[l.slice(0, i).toLowerCase()] = l.slice(i + 1).trim();
         }
         resolve({ status, headers: hdrs, body: text.slice(split + 4) });
      });
      const extra = Object.entries(headers).map(([k, v]) => `${k}: ${v}\r\n`).join("");
      s.write(`GET ${target} HTTP/1.1\r\n${host ? `Host: ${host}\r\n` : ""}${extra}\r\n`);
   });
}

// --------------------------------------------------- binary input records

const KIND = { move: 1, down: 2, up: 3, wheel: 4, keydown: 5, keyup: 6 };
function rec(kind, { button = 0, key = 0, a = 0, b = 0 } = {}) {
   const x = Buffer.alloc(12);
   x[0] = KIND[kind];
   x[1] = button;
   x.writeUInt16LE(key, 2);
   x.writeFloatLE(a, 4);
   x.writeFloatLE(b, 8);
   return x;
}
const input = (h, records) =>
   h.api("/api/input", { method: "POST", body: Buffer.concat(records) });

// ------------------------------------------------------------ render request

function buildRender({ id, frames, channels = 0 }) {
   const idBytes = Buffer.from(id, "utf8");
   const idPad = (idBytes.length + 3) & ~3;
   const buf = Buffer.alloc(28 + idPad + channels * frames * 4);
   buf.writeUInt32LE(0x3148504c, 0);
   buf.writeUInt32LE(48000, 4);
   buf.writeUInt32LE(channels, 8);
   buf.writeUInt32LE(frames, 12);
   buf.writeUInt32LE(idBytes.length, 24);
   idBytes.copy(buf, 28);
   return buf;
}

// ------------------------------------------------------------- the checks

async function siteChecks(h) {
   const health = await (await h.api("/api/health")).json();
   ok("health says version 2", health.version === 2, JSON.stringify(health));
   ok("health names the platform", ["windows", "linux", "mac"].includes(health.platform), health.platform);
   ok("health: control is off without --allow-control", health.control === false);
   ok("health: the site was found next to the binary", health.site === true);

   let r = await raw(h.port, "/soupjam");
   ok("/soupjam redirects to /soupjam/", r.status === 302 && r.headers.location === "/soupjam/",
      `${r.status} ${r.headers.location}`);
   r = await raw(h.port, "/soupjam/");
   ok("/soupjam/ serves SoupJam's index.html", r.status === 200 && /<html/i.test(r.body), String(r.status));
   ok("index.html is served as HTML", (r.headers["content-type"] || "").startsWith("text/html"));
   ok("no SoupJam marker is left in the served index", !r.body.includes("__SOUPJAM_HELPER_TOKEN__"));
   ok("static: cross-origin-opener-policy same-origin", r.headers["cross-origin-opener-policy"] === "same-origin");
   ok("static: referrer-policy no-referrer", r.headers["referrer-policy"] === "no-referrer");
   ok("static: nosniff and DENY kept",
      r.headers["x-content-type-options"] === "nosniff" && r.headers["x-frame-options"] === "DENY");
   ok("static: no CORS header at all", !Object.keys(r.headers).some((k) => k.startsWith("access-control-")));
   r = await raw(h.port, "/soupjam/style.css");
   ok("a stylesheet is served as CSS", r.status === 200 && r.headers["content-type"].startsWith("text/css"));
   r = await raw(h.port, "/soupjam/main.js?v=2");
   ok("a query string does not stop a file being served", r.status === 200 &&
      r.headers["content-type"].startsWith("text/javascript"), String(r.status));

   // Every one of these names something real that must not be served.
   const refused = [
      ["/../host.c", "plain ../"],
      ["/soupjam/../pluginhost/host.c", "../ in the middle"],
      ["/soupjam/%2e%2e/pluginhost/host.c", "%2e%2e"],
      ["/soupjam/%2E%2E/pluginhost/host.c", "%2E%2E"],
      ["/soupjam%2f..%2fpluginhost%2fhost.c", "%2f"],
      ["/soupjam/..%5cpluginhost%5chost.c", "%5c"],
      ["/soupjam/%252e%252e/pluginhost/page.html", "double encoding"],
      ["/pluginhost\\host.c", "a backslash"],
      ["/.git/config", "/.git/config"],
      ["/.git", "/.git itself"],
      ["/pluginhost/host.c", "a .c file"],
      ["/pluginhost/Makefile", "a file with no extension"],
      ["/pluginhost/README.md", "a .md file"],
      ["/soupjam/index.html%00.txt", "a NUL byte"],
      ["/soupjam//index.html", "an empty segment"],
      ["/soupjam/index.html.", "a trailing dot"],
      ["/aux.html", "a Windows device name"],
      ["/soupjam/x:y.html", "a ':' (a Windows data stream)"],
      ["/" + "a/".repeat(300) + "x.html", "a path over 512 characters"],
   ];
   for (const [target, what] of refused) {
      r = await raw(h.port, target);
      ok(`refused: ${what}`, r.status !== 200 && !r.body.includes("#include"), `${r.status}`);
   }

   // The token-bearing index must not be handed to another site's subresource
   // load, but a plain navigation to it from anywhere is fine.
   r = await raw(h.port, "/soupjam/", { "sec-fetch-site": "cross-site", "sec-fetch-mode": "no-cors",
                                        "sec-fetch-dest": "script" });
   ok("token page refused to a cross-site script load", r.status === 403, String(r.status));
   r = await raw(h.port, "/pluginhost/page.js", { "sec-fetch-site": "cross-site", "sec-fetch-mode": "no-cors",
                                                  "sec-fetch-dest": "script" });
   ok("token script refused to a cross-site script load", r.status === 403, String(r.status));
   r = await raw(h.port, "/soupjam/", { "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate",
                                        "sec-fetch-dest": "document" });
   ok("token page allowed to a top-level navigation", r.status === 200, String(r.status));
   r = await raw(h.port, "/soupjam/", { "sec-fetch-site": "same-origin", "sec-fetch-mode": "navigate",
                                        "sec-fetch-dest": "document" });
   ok("token page allowed to its own origin", r.status === 200, String(r.status));
   r = await raw(h.port, "/soupjam/", { origin: "https://evil.example" });
   ok("a foreign Origin is refused for files too", r.status === 403, String(r.status));
   // DNS rebinding: the browser thinks it is talking to evil.example, and says so.
   r = await raw(h.port, "/soupjam/", {}, `evil.example:${h.port}`);
   ok("another Host (DNS rebinding) is refused", r.status === 403 && !r.body.includes(TOKEN), String(r.status));
   r = await raw(h.port, "/api/health", { "x-pluginhost-token": TOKEN }, `evil.example:${h.port}`);
   ok("another Host is refused on the API too", r.status === 403, String(r.status));
   r = await raw(h.port, "/soupjam/", {}, null);
   ok("no Host at all is refused", r.status === 403, String(r.status));
   r = await raw(h.port, "/soupjam/", {}, `localhost:${h.port}`);
   ok("localhost as the Host is fine", r.status === 200, String(r.status));

   // Remote control is off: every route says so, but only to the right caller.
   for (const [method, path] of [["GET", "/api/control/screens"], ["GET", "/api/control/keys"],
                                 ["POST", "/api/control/arm?screen=0&keys=1"],
                                 ["POST", "/api/control/disarm"], ["POST", "/api/input"]]) {
      const res = await h.api(path, { method, body: method === "POST" ? Buffer.alloc(0) : undefined });
      const body = await res.json().catch(() => ({}));
      ok(`control off: ${method} ${path.split("?")[0]} is 403`, res.status === 403 && body.error === OFF_MSG,
         `${res.status} ${JSON.stringify(body)}`);
   }
   let res = await fetch(h.base + "/api/control/screens");
   ok("control routes still need the token", res.status === 401, String(res.status));
   res = await h.api("/api/control/screens", { headers: { origin: "https://evil.example" } });
   ok("control routes still check the origin", res.status === 403, String(res.status));
}

async function tokenChecks() {
   // A site of our own, so the injection can be checked exactly without
   // depending on what soupjam/index.html holds today.
   const dir = mkdtempSync(join(tmpdir(), "phsite-"));
   mkdirSync(join(dir, "soupjam"));
   mkdirSync(join(dir, ".git"));
   mkdirSync(join(dir, "other"));
   writeFileSync(join(dir, "soupjam", "index.html"),
      '<!doctype html><html><meta name="t" content="__SOUPJAM_HELPER_TOKEN__"><p>__SOUPJAM_HELPER_TOKEN__</p></html>');
   writeFileSync(join(dir, "soupjam", "app.js"), 'const T = "__SOUPJAM_HELPER_TOKEN__";');
   writeFileSync(join(dir, "other", "index.html"), "<html>__SOUPJAM_HELPER_TOKEN__</html>");
   writeFileSync(join(dir, ".git", "config"), "[core] secret");
   let links = true;
   try {
      symlinkSync(join(dir, ".git", "config"), join(dir, "soupjam", "config.txt"));
      symlinkSync("/etc/hostname", join(dir, "soupjam", "outside.txt"));
   } catch { links = false; }

   const h = startHost(7795, ["--site", dir]);
   try {
      if (!(await h.up())) throw new Error("the --site host never answered\n" + h.log);
      let r = await raw(h.port, "/soupjam/");
      const count = r.body.split(TOKEN).length - 1;
      ok("--site: index.html has the token in every marker", count === 2, `${count} found`);
      ok("--site: no marker left in index.html", !r.body.includes("__SOUPJAM_HELPER_TOKEN__"));
      r = await raw(h.port, "/soupjam/index.html");
      ok("--site: /soupjam/index.html is the same file, token and all", r.body.includes(TOKEN));
      r = await raw(h.port, "/soupjam/app.js");
      ok("--site: no other file gets the token", r.status === 200 && !r.body.includes(TOKEN) &&
         r.body.includes("__SOUPJAM_HELPER_TOKEN__"));
      r = await raw(h.port, "/other/");
      ok("--site: not even another index.html", r.status === 200 && !r.body.includes(TOKEN));
      if (links && process.platform !== "win32" && !UNDER_WINE) {
         r = await raw(h.port, "/soupjam/config.txt");
         ok("--site: a link into a hidden folder is refused", r.status === 404 && !r.body.includes("secret"),
            String(r.status));
         r = await raw(h.port, "/soupjam/outside.txt");
         ok("--site: a link out of the site is refused", r.status === 404, String(r.status));
      } else {
         skipped("--site: links out of the site", "symbolic links cannot be checked here");
      }
   } finally {
      await h.stop();
      rmSync(dir, { recursive: true, force: true });
   }
}

async function renderDoesNotBlock(h) {
   const list = await (await h.api("/api/plugins")).json();
   const clap = list.plugins.find((p) => p.name === "Gainplug");
   if (!clap) { ok("the CLAP fixture is there for the threading test", false); return; }
   // GAINPLUG_SLOW_MS=20 makes each 512-frame block take 20 ms: about two seconds.
   const t0 = Date.now();
   const render = h.api("/api/render", { method: "POST", body: buildRender({ id: clap.id, frames: 512 * 100 }) });
   await sleep(400);
   const t1 = Date.now();
   const health = await h.api("/api/health");
   const healthMs = Date.now() - t1;
   const t2 = Date.now();
   const file = await raw(h.port, "/soupjam/");
   const fileMs = Date.now() - t2;
   const res = await render;
   await res.arrayBuffer();
   const renderMs = Date.now() - t0;
   ok("the slow render really was slow", renderMs > 1500, `${renderMs} ms`);
   ok("health answers during a render", health.ok && healthMs < 500, `${healthMs} ms`);
   ok("files are served during a render", file.status === 200 && fileMs < 500, `${fileMs} ms`);
   ok("health came back before the render did", t1 + healthMs < t0 + renderMs);
   ok("the render still completes", res.status === 200, String(res.status));
}

// --allow-control on a machine where control cannot work must say so, not
// pretend: health reports control:false and the routes answer 503 with why.
async function controlUnavailable() {
   const h = startHost(7797, ["--allow-control"], { DISPLAY: "", WAYLAND_DISPLAY: "" });
   try {
      if (!(await h.up())) throw new Error("the no-display host never answered\n" + h.log);
      const health = await (await h.api("/api/health")).json();
      ok("no X display: health says control:false even with the flag", health.control === false,
         JSON.stringify(health));
      const r = await h.api("/api/control/screens");
      const j = await r.json().catch(() => ({}));
      ok("no X display: control routes answer 503 with the reason", r.status === 503 && /display/i.test(j.error),
         `${r.status} ${JSON.stringify(j)}`);
   } finally {
      await h.stop();
   }
}

// ---------------------------------------------------------- X11, for real

function xevWatcher(display) {
   const p = spawn("xev", ["-root", "-event", "keyboard", "-event", "button"],
      { env: { ...process.env, DISPLAY: display }, stdio: ["ignore", "pipe", "ignore"] });
   const w = { text: "", p };
   p.stdout.on("data", (d) => (w.text += d));
   // [{type:"KeyPress", keysym:"a"}, {type:"ButtonPress", button:1}, …]
   w.events = () => {
      const out = [];
      const blocks = w.text.split(/\n(?=\S)/);
      for (const b of blocks) {
         const t = b.match(/^(KeyPress|KeyRelease|ButtonPress|ButtonRelease) event/);
         if (!t) continue;
         const ks = b.match(/\(keysym 0x[0-9a-f]+, ([^)]+)\)/);
         const bt = b.match(/button (\d+)/);
         out.push({ type: t[1], keysym: ks ? ks[1] : null, button: bt ? Number(bt[1]) : null });
      }
      return out;
   };
   w.clear = () => (w.text = "");
   w.stop = () => p.kill();
   return w;
}
const where = (display) => {
   const r = spawnSync("xdotool", ["getmouselocation"], { env: { ...process.env, DISPLAY: display } });
   const m = String(r.stdout).match(/x:(-?\d+) y:(-?\d+)/);
   return m ? { x: Number(m[1]), y: Number(m[2]) } : null;
};

async function controlChecks(display) {
   const h = startHost(7796, ["--allow-control"], { DISPLAY: display });
   const xev = xevWatcher(display);
   try {
      if (!(await h.up())) throw new Error("the control host never answered\n" + h.log);
      ok("a warning is printed when control is on", /WARNING: remote control is ON/.test(h.log), h.log);
      const health = await (await h.api("/api/health")).json();
      ok("health: control is on with --allow-control and X", health.control === true, JSON.stringify(health));

      const screens = await (await h.api("/api/control/screens")).json();
      ok("screens: a list comes back", screens.ok && screens.screens.length >= 1, JSON.stringify(screens));
      const s0 = screens.screens[0];
      ok("screens: the primary one comes first", s0.primary === true && s0.index === 0);
      ok("screens: Xinerama's two monitors are both listed", screens.screens.length === 2,
         String(screens.screens.length));
      ok("screens: sizes are the real ones", s0.w === 1280 && s0.h === 720, `${s0.w}x${s0.h}`);

      const keys = (await (await h.api("/api/control/keys")).json()).keys;
      ok("keys: the list is long and starts with KeyA", keys.length > 90 && keys[0] === "KeyA", String(keys.length));
      for (const k of ["ShiftLeft", "ArrowUp", "NumpadEnter", "ContextMenu", "F12", "Backquote"])
         ok(`keys: ${k} is supported`, keys.includes(k));
      const K = (code) => keys.indexOf(code);

      let r = await input(h, [rec("move", { a: 0.5, b: 0.5 })]);
      ok("input before arming is 409", r.status === 409, String(r.status));
      r = await h.api("/api/control/arm?screen=9&keys=0", { method: "POST" });
      ok("arming a monitor that does not exist is 400", r.status === 400, String(r.status));
      r = await h.api("/api/control/arm?screen=0&keys=2", { method: "POST" });
      ok("keys=2 is refused", r.status === 400, String(r.status));
      r = await h.api("/api/control/arm?screen=0&keys=0");
      ok("arming with GET is refused", r.status === 405, String(r.status));

      r = await h.api("/api/control/arm?screen=0&keys=1", { method: "POST" });
      let j = await r.json();
      ok("arm answers armed, not paused", j.ok && j.armed === true && j.paused === false, JSON.stringify(j));

      r = await input(h, [rec("move", { a: 0.5, b: 0.5 })]);
      j = await r.json();
      ok("a move is applied", j.ok && j.applied === 1, JSON.stringify(j));
      let at = where(display);
      ok("a move to (0.5, 0.5) lands on the centre pixel", at && at.x === 640 && at.y === 360, JSON.stringify(at));
      await input(h, [rec("move", { a: 7, b: -3 })]);
      at = where(display);
      ok("out-of-range positions are clamped to the monitor", at && at.x === 1279 && at.y === 0, JSON.stringify(at));

      r = await input(h, [rec("move", { a: NaN, b: 0.5 })]);
      ok("a NaN is refused", r.status === 400, String(r.status));
      r = await h.api("/api/input", { method: "POST", body: Buffer.alloc(13) });
      ok("a body that is not whole records is refused", r.status === 400, String(r.status));
      r = await h.api("/api/input", { method: "POST", body: Buffer.alloc(12 * 65) });
      ok("more than 64 records is refused", r.status === 413, String(r.status));
      r = await input(h, [rec("keydown", { key: 9999 })]);
      ok("a key index past the list is refused", r.status === 400, String(r.status));

      xev.clear();
      await input(h, [rec("keydown", { key: K("KeyA") }), rec("keyup", { key: K("KeyA") })]);
      await sleep(300);
      let ev = xev.events();
      ok("a key press reaches X as 'a'", ev.some((e) => e.type === "KeyPress" && e.keysym === "a"),
         JSON.stringify(ev));
      ok("and its release", ev.some((e) => e.type === "KeyRelease" && e.keysym === "a"));

      xev.clear();
      await input(h, [rec("down", { button: 2, a: 0.25, b: 0.25 }), rec("up", { button: 2, a: 0.25, b: 0.25 })]);
      await sleep(300);
      ev = xev.events();
      ok("a right click reaches X as button 3", ev.some((e) => e.type === "ButtonPress" && e.button === 3) &&
         ev.some((e) => e.type === "ButtonRelease" && e.button === 3), JSON.stringify(ev));
      xev.clear();
      await input(h, [rec("wheel", { a: 0, b: 2 })]);
      await sleep(300);
      ev = xev.events();
      ok("two lines of wheel down are two clicks of button 5",
         ev.filter((e) => e.type === "ButtonPress" && e.button === 5).length === 2, JSON.stringify(ev));

      // Disarming lets go of whatever remote input was holding.
      xev.clear();
      await input(h, [rec("keydown", { key: K("ShiftLeft") }), rec("down", { button: 0, a: 0.5, b: 0.5 })]);
      r = await h.api("/api/control/disarm", { method: "POST" });
      j = await r.json();
      ok("disarm answers armed:false", j.ok && j.armed === false, JSON.stringify(j));
      await sleep(300);
      ev = xev.events();
      ok("disarm released the held Shift", ev.some((e) => e.type === "KeyRelease" && /Shift_L/.test(e.keysym)),
         JSON.stringify(ev));
      ok("disarm released the held mouse button", ev.some((e) => e.type === "ButtonRelease" && e.button === 1));
      r = await input(h, [rec("move", { a: 0.1, b: 0.1 })]);
      ok("input after disarm is 409", r.status === 409, String(r.status));

      // Mouse-only grant: keys are dropped, the mouse still works.
      await h.api("/api/control/arm?screen=0&keys=0", { method: "POST" });
      xev.clear();
      r = await input(h, [rec("keydown", { key: K("KeyB") }), rec("keyup", { key: K("KeyB") }),
                          rec("move", { a: 0.75, b: 0.75 })]);
      j = await r.json();
      await sleep(300);
      ok("mouse-only grant ignores keys", j.applied === 1 && !xev.events().some((e) => e.keysym === "b"),
         JSON.stringify(j));
      at = where(display);
      ok("mouse-only grant still moves the mouse", at && at.x === 960 && at.y === 540, JSON.stringify(at));

      // The second monitor: Xvfb puts both at 0,0, so check the size is its own.
      await h.api("/api/control/arm?screen=1&keys=0", { method: "POST" });
      await input(h, [rec("move", { a: 1, b: 1 })]);
      at = where(display);
      ok("a move on monitor 1 uses monitor 1's size", at && at.x === 799 && at.y === 599, JSON.stringify(at));

      // No heartbeat for 3 s: it disarms by itself and lets go.
      await h.api("/api/control/arm?screen=0&keys=1", { method: "POST" });
      xev.clear();
      await input(h, [rec("keydown", { key: K("ControlLeft") })]);
      await sleep(3700);
      ev = xev.events();
      ok("no heartbeat: the held key was released by itself",
         ev.some((e) => e.type === "KeyRelease" && /Control_L/.test(e.keysym)), JSON.stringify(ev));
      r = await input(h, [rec("move", { a: 0.5, b: 0.5 })]);
      ok("no heartbeat: control disarmed by itself", r.status === 409, String(r.status));

      // Heartbeats keep it alive past 3 s.
      await h.api("/api/control/arm?screen=0&keys=0", { method: "POST" });
      for (let i = 0; i < 4; i++) {
         await sleep(1000);
         await h.api("/api/control/arm?screen=0&keys=0", { method: "POST" });
      }
      r = await input(h, [rec("move", { a: 0.5, b: 0.5 })]);
      ok("a heartbeat every second keeps it armed past 3 s", r.status === 200, String(r.status));

      // Rate limit: 240 a second, extras dropped.
      await h.api("/api/control/disarm", { method: "POST" });
      await h.api("/api/control/arm?screen=0&keys=0", { method: "POST" });
      let applied = 0;
      const batch = Array.from({ length: 64 }, (_, i) => rec("move", { a: (i % 10) / 10, b: 0.5 }));
      const t0 = Date.now();
      for (let i = 0; i < 6; i++) applied += (await (await input(h, batch)).json()).applied;
      const took = Date.now() - t0;
      // 384 sent; at most 240 plus what refills while they are being sent.
      const allowance = 240 + Math.ceil((took / 1000) * 240) + 1;
      ok("the rate limit drops records past 240 a second", applied < 384 && applied <= allowance && applied >= 200,
         `${applied} applied in ${took} ms (allowance ${allowance})`);
      await h.api("/api/control/disarm", { method: "POST" });

      // Stopping the helper while a key is held must not leave it held.
      await h.api("/api/control/arm?screen=0&keys=1", { method: "POST" });
      await input(h, [rec("keydown", { key: K("ShiftRight") })]);
      xev.clear();
      await h.stop();
      await sleep(300);
      ev = xev.events();
      ok("quitting the helper released the held key", ev.some((e) => e.type === "KeyRelease" && /Shift_R/.test(e.keysym)),
         JSON.stringify(ev));
   } finally {
      xev.stop();
      await h.stop();
   }
}

// ------------------------------------------- the Windows backend, under Wine
//
// Wine keeps its cursor and key state to itself rather than passing them to X,
// so here a small Windows program (winprobe.exe, built by make win-test-plugins)
// reads them back the way any Windows program would.

function probe(display, ...vks) {
   const r = spawnSync(CMD[0], [join(SCAN, "winprobe.exe"), ...vks.map(String)],
      { env: { ...process.env, DISPLAY: display } });
   const n = String(r.stdout).trim().split(/\s+/).map(Number);
   return { x: n[0], y: n[1], held: n.slice(2) };
}

async function wineControlChecks(display) {
   const h = startHost(7798, ["--allow-control"], { DISPLAY: display });
   const VK_LBUTTON = 0x01, VK_LSHIFT = 0xa0, VK_A = 0x41;
   try {
      if (!(await h.up())) throw new Error("the Wine control host never answered\n" + h.log);
      const health = await (await h.api("/api/health")).json();
      ok("wine: health says windows, control on", health.platform === "windows" && health.control === true,
         JSON.stringify(health));
      const screens = (await (await h.api("/api/control/screens")).json()).screens;
      // Wine's desktop size is whatever its wineserver started with, which may
      // be an earlier run's, so the expected pixels come from what it reports.
      const S = screens[0] || { w: 0, h: 0 };
      ok("wine: EnumDisplayMonitors finds a primary monitor",
         screens.length >= 1 && S.primary && S.w > 0 && S.h > 0, JSON.stringify(screens));
      const keys = (await (await h.api("/api/control/keys")).json()).keys;
      const K = (code) => keys.indexOf(code);

      let r = await input(h, [rec("move", { a: 0.5, b: 0.5 })]);
      ok("wine: input before arming is 409", r.status === 409, String(r.status));
      await h.api("/api/control/arm?screen=0&keys=1", { method: "POST" });
      const px = (t, size) => Math.min(size - 1, Math.floor(Math.fround(t) * size));
      for (const [a, b] of [[0.5, 0.5], [1, 1], [0, 0], [0.333, 0.777]]) {
         const x = S.x + px(a, S.w), y = S.y + px(b, S.h);
         await input(h, [rec("move", { a, b })]);
         const p = probe(display);
         ok(`wine: SendInput lands (${a}, ${b}) on pixel (${x}, ${y})`, p.x === x && p.y === y,
            `${p.x}, ${p.y}`);
      }

      await input(h, [rec("keydown", { key: K("ShiftLeft") }), rec("keydown", { key: K("KeyA") }),
                      rec("down", { button: 0, a: 0.5, b: 0.5 })]);
      let p = probe(display, VK_LSHIFT, VK_A, VK_LBUTTON);
      ok("wine: scan-code keys and the button are held", p.held.join() === "1,1,1", p.held.join());
      await h.api("/api/control/disarm", { method: "POST" });
      p = probe(display, VK_LSHIFT, VK_A, VK_LBUTTON);
      ok("wine: disarm let go of all three", p.held.join() === "0,0,0", p.held.join());

      await h.api("/api/control/arm?screen=0&keys=0", { method: "POST" });
      await input(h, [rec("keydown", { key: K("KeyA") })]);
      p = probe(display, VK_A);
      ok("wine: a mouse-only grant does not press keys", p.held.join() === "0", p.held.join());

      await h.api("/api/control/arm?screen=0&keys=1", { method: "POST" });
      await input(h, [rec("keydown", { key: K("KeyA") })]);
      ok("wine: the key is down before the timeout", probe(display, VK_A).held.join() === "1");
      await sleep(3700);
      p = probe(display, VK_A);
      ok("wine: no heartbeat released the key by itself", p.held.join() === "0", p.held.join());
      r = await input(h, [rec("move", { a: 0.5, b: 0.5 })]);
      ok("wine: no heartbeat disarmed by itself", r.status === 409, String(r.status));
   } finally {
      await h.stop();
   }
}

async function startXvfb(screens) {
   const display = ":" + (90 + Math.floor(Math.random() * 9));
   const proc = spawn("Xvfb", [display, ...screens.flatMap((s, i) => ["-screen", String(i), s]),
      "+xinerama", "-nolisten", "tcp"], { stdio: "ignore" });
   for (let i = 0; i < 50; i++) {
      await sleep(100);
      if (where(display)) return { display, proc };
   }
   proc.kill();
   return null;
}

// --------------------------------------------------------------------- run

let xvfb = null;
try {
   const h = startHost(7794, [], { GAINPLUG_SLOW_MS: "20" });
   try {
      if (!(await h.up())) throw new Error("host never answered\n" + h.log);
      await siteChecks(h);
      await renderDoesNotBlock(h);
   } finally {
      await h.stop();
   }
   await tokenChecks();

   if (UNDER_WINE) {
      if (!has("Xvfb") || !has("xdotool")) {
         skipped("remote control under Wine", "needs Xvfb and xdotool");
      } else if (!(xvfb = await startXvfb(["1280x720x24"]))) {
         skipped("remote control under Wine", "Xvfb did not start");
      } else {
         await wineControlChecks(xvfb.display);
      }
   } else if (process.platform !== "linux") {
      skipped("remote control", "these checks are for Linux, or for Windows under Wine");
   } else {
      await controlUnavailable();
      if (!has("Xvfb") || !has("xdotool") || !has("xev")) {
         skipped("remote control under X", "needs Xvfb, xdotool and xev (apt install xvfb xdotool x11-utils)");
      } else if (!(xvfb = await startXvfb(["1280x720x24", "800x600x24"]))) {
         // A private Xvfb, never the desktop the tests run on: these checks move
         // the pointer and press keys.
         skipped("remote control under X", "Xvfb did not start");
      } else {
         await controlChecks(xvfb.display);
      }
   }
} catch (e) {
   fail++;
   console.log("  FAIL  " + (e && e.message ? e.message : String(e)));
} finally {
   for (const h of hosts) await h.stop();
   if (xvfb) xvfb.proc.kill();
}

console.log(`\n  ${pass} passed, ${fail} failed${skip ? `, ${skip} skipped` : ""}`);
if (fail) for (const h of hosts) if (h.log.trim()) console.log(`\n--- host ${h.port} output ---\n` + h.log);
process.exit(fail ? 1 : 0);
