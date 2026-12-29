// The packaged app updates itself: from a stand-in for the release on this computer it
// takes a good update, refuses a damaged one, goes back from one that does not work,
// and gets one ready while it runs.
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { makeUpdate } from "../pack.mjs";

const HERE = dirname(fileURLToPath(import.meta.url)), OS = process.platform, dist = join(HERE, "..", "dist");
const exe = process.env.APP_EXE || (OS === "win32" ? join(dist, "win-unpacked", "SoupJam.exe")
   : OS === "darwin" ? join(dist, process.arch === "arm64" ? "mac-arm64" : "mac", "SoupJam.app", "Contents", "MacOS", "SoupJam")
   : join(dist, "linux-unpacked", "soupjam"));
const bundle = join(HERE, "..", "bundle", "SoupJam"), N = JSON.parse(readFileSync(join(bundle, "version.json"), "utf8")).build;
const box = mkdtempSync(join(tmpdir(), "soupjam-update-")), PORT = 9342;
const sleep = ms => new Promise(r => setTimeout(r, ms));
let fail = 0, log = "", said = "";
const ok = (name, cond, extra = "") => { const l = (cond ? "  ok   " : "  FAIL ") + name + (cond ? "" : "  " + extra); console.log(l); log += l + "\n"; if (!cond) fail++; };

let offer = null, asked = 0;
const srv = createServer((q, r) => {
   if (offer && /^\/update-\w+\.json$/.test(q.url)) { asked++; return r.end(JSON.stringify(offer.manifest)); }
   if (offer && q.url === "/" + offer.manifest.file) return r.end(offer.data);
   r.writeHead(404); r.end();
});
await new Promise(r => srv.listen(0, "127.0.0.1", r));

const start = (env = {}) => {
   const a = spawn(exe, ["--remote-debugging-port=" + PORT, ...(OS === "linux" ? ["--no-sandbox"] : []), "soupjam://join?room=ABCDEF#k=" + "0123456789abcdef".repeat(2)],
      { env: { ...process.env, SOUPJAM_DATA: box, SOUPJAM_UPDATE_URL: `http://127.0.0.1:${srv.address().port}/`, SOUPJAM_HOST_ARGS: '["--only-scan"]', ...env }, stdio: ["ignore", "pipe", "pipe"] });
   for (const s of [a.stdout, a.stderr]) s.on("data", d => { said += d; });
};
const json = async p => { try { return await (await fetch(`http://127.0.0.1:${PORT}/json${p}`)).json(); } catch (e) { return null; } };
async function call(url, method, params) {
   const ws = new WebSocket(url);
   await new Promise((r, j) => { ws.onopen = r; ws.onerror = () => j(new Error("closed")); });
   const m = await new Promise(r => { ws.onmessage = e => r(JSON.parse(e.data)); ws.onclose = () => r(null); setTimeout(() => r(null), 8000); ws.send(JSON.stringify({ id: 1, method, params })); });
   ws.close();
   return m;
}
/** Runs body in the SoupJam page once it is there. */
async function page(body, ms = 45000) {
   for (const t = Date.now(); Date.now() - t < ms; await sleep(250)) {
      const x = (await json("") || []).find(x => x.type === "page" && x.url.includes("/soupjam/"));
      if (!x) continue;
      const m = await call(x.webSocketDebuggerUrl, "Runtime.evaluate", { awaitPromise: true, returnByValue: true, expression: `(async () => { if (!window.soupjam) return null; ${body} })()` }).catch(() => null);
      const v = m && m.result && m.result.result.value;
      if (v !== null && v !== undefined) return v;
   }
   return null;
}
const build = () => page("return (await (await fetch('/version.json')).json()).build");
const state = () => { try { return JSON.parse(readFileSync(join(box, "updates", "state.json"), "utf8")); } catch (e) { return {}; } };
async function stop() {
   const v = await json("/version");
   if (v) await call(v.webSocketDebuggerUrl, "Browser.close").catch(() => {});
   for (let i = 0; i < 60 && await json("/version"); i++) await sleep(200);
   await sleep(1200);
}

try {
   offer = makeUpdate(bundle, N + 1);
   start();
   let b = await build();
   ok("a new version is there at the start", b === N + 1, b + " " + JSON.stringify(state()));
   ok("and it still opens the invite", await page("return document.querySelector('#code').value") === "ABCDEF");
   await stop();

   offer = makeUpdate(bundle, N + 2); offer.data[offer.data.length >> 1] ^= 1; asked = 0;
   start(); b = await build();
   ok("a damaged download is refused", b === N + 1 && asked > 0, String(b));
   await stop();

   offer = makeUpdate(bundle, N + 3, { "app/shell.js": Buffer.from("throw new Error('broken on purpose')") });
   start(); b = await build();
   ok("a version that crashes is undone", b === N && state().bad.includes(N + 3), b + " " + JSON.stringify(state()));
   await stop();

   offer = null;
   start({ SOUPJAM_UPDATE_MS: "1000" }); b = await build();
   ok("without a connection the app starts as it is", b === N, String(b));
   offer = makeUpdate(bundle, N + 4);
   const told = await page("const t = Date.now(); while (Date.now() - t < 7000) { if (/new version is ready/.test(document.querySelector('#toast').textContent)) return true; await new Promise(r => setTimeout(r, 100)); } return null", 30000);
   ok("a new version during a jam is announced, not forced", told && await build() === N && state().build === N + 4, JSON.stringify(state()));
   ok("and the page lights the Update button", await page("return document.querySelector('#update-btn').classList.contains('hot')", 5000));
   await stop();
   start(); b = await build();
   ok("and starts the next time", b === N + 4, String(b));

   // One push on Update, with a song open: looks, gets it, starts it, and the song is back.
   offer = makeUpdate(bundle, N + 6);
   await page("document.querySelector('#solo').click(); window.soupjam.app.op({ t: 'set', path: 'bpm', v: 137 }); document.querySelector('#update-btn').click(); return true");
   const t = Date.now();
   for (b = 0; b !== N + 6 && Date.now() - t < 60000; await sleep(300)) b = await build();
   ok("one push on Update restarts with the new version", b === N + 6, b + " " + JSON.stringify(state()));
   console.log("       in " + ((Date.now() - t) / 1000).toFixed(1) + " s");
   ok("and the song is back", await page("await new Promise(r => setTimeout(r, 500)); return window.soupjam.project.bpm === 137 && document.querySelector('#lobby').hidden", 5000));
   await page("document.querySelector('#update-btn').click(); return true");
   ok("with nothing newer it says so", await page("const t = Date.now(); while (Date.now() - t < 7000) { if (/newest version/.test(document.querySelector('#toast').textContent)) return !document.querySelector('#update-btn').disabled || null; await new Promise(r => setTimeout(r, 100)); } return null", 20000));
   await stop();

   offer = makeUpdate(bundle, N + 7, { ["pluginhost/pluginhost" + (OS === "win32" ? ".exe" : "")]: Buffer.from("not a program") });
   start(); b = await build();
   ok("a version whose helper does not start is undone", b === N && state().bad.includes(N + 7), b + " " + JSON.stringify(state()));
} catch (e) { ok("ran to the end", false, String(e.stack || e)); }
await stop();
srv.close();
if (fail && process.env.GITHUB_ACTIONS) console.log("::error::" + (log + "\n" + said.slice(-2500)).replaceAll("%", "%25").replaceAll("\r", "").replaceAll("\n", "%0A"));
try { rmSync(box, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch (e) { /* a file is still held */ }
process.exit(fail ? 1 : 0);
