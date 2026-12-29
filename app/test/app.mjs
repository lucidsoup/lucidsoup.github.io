// The packaged app, driven through its debugging port: it starts its helper,
// shows the page with a plug-in, shares a screen, survives a helper crash, and
// leaves nothing behind when it is killed.
import { spawn, execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url)), OS = process.platform, dist = join(HERE, "..", "dist");
const exe = process.env.APP_EXE || (OS === "win32" ? join(dist, "win-unpacked", "SoupJam.exe")
   : OS === "darwin" ? join(dist, process.arch === "arm64" ? "mac-arm64" : "mac", "SoupJam.app", "Contents", "MacOS", "SoupJam")
   : join(dist, "linux-unpacked", "soupjam"));
const scan = OS === "win32" ? join(HERE, "..", "..", "pluginhost", "wintest") : join(HERE, "..", "..", "pluginhost", "test");
const box = mkdtempSync(join(tmpdir(), "soupjam-app-")), PORT = 9341;
const sleep = ms => new Promise(r => setTimeout(r, ms));
let fail = 0, log = "";
const ok = (name, cond, extra = "") => { const l = (cond ? "  ok   " : "  FAIL ") + name + (cond ? "" : "  " + extra); console.log(l); log += l + "\n"; if (!cond) fail++; };

async function page(part, ms = 60000) {
   for (const t = Date.now(); Date.now() - t < ms; await sleep(200)) {
      let list = [];
      try { list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); } catch (e) { continue; }
      const x = list.find(x => x.type === "page" && x.url.includes(part));
      if (!x) continue;
      const ws = new WebSocket(x.webSocketDebuggerUrl), waits = new Map();
      await new Promise(r => { ws.onopen = r; });
      ws.onmessage = e => { const m = JSON.parse(e.data), w = waits.get(m.id); if (w) { waits.delete(m.id); w(m); } };
      let n = 0;
      return async body => {
         const id = ++n;
         const m = await new Promise(r => { waits.set(id, r); setTimeout(() => r({ late: true }), 30000); ws.send(JSON.stringify({ id, method: "Runtime.evaluate", params: { awaitPromise: true, userGesture: true, returnByValue: true, expression: `(async () => { const J = window.soupjam, q = s => document.querySelector(s), sl = ms => new Promise(r => setTimeout(r, ms)); const until = async (f, ms) => { const t = Date.now(); while (!f() && Date.now() - t < ms) await sl(100); return !!f(); }; ${body} })()` } })); });
         if (!m.result || m.result.exceptionDetails) throw new Error(JSON.stringify(m).slice(0, 600));
         return m.result.result.value;
      };
   }
   throw new Error("no page " + part);
}
const helpers = () => {
   try {
      return OS === "win32"
         ? execFileSync("powershell", ["-NoProfile", "-Command", "(Get-CimInstance Win32_Process -Filter \"name='pluginhost.exe'\" | ? CommandLine -match 'with-parent').ProcessId"], { encoding: "utf8" }).trim().split(/\s+/).filter(Boolean)
         : execFileSync("pgrep", ["-f", "pluginhost.*--with-parent"], { encoding: "utf8" }).trim().split(/\s+/).filter(Boolean);
   } catch (e) { return []; }
};

ok("the app was built", existsSync(exe), exe + " in " + (existsSync(dist) ? readdirSync(dist).join() : "nothing"));
if (OS === "darwin") {
   let why = "";
   try { execFileSync("codesign", ["--verify", "--deep", "--strict", exe.replace(/\/Contents\/.*/, "")], { stdio: "pipe" }); } catch (e) { why = String(e.stderr); }
   ok("its seal is whole (macOS refuses a broken one)", !why, why);
}
const before = helpers();
const INVITE = "soupjam://join?room=ABCDEF#k=" + "0123456789abcdef".repeat(2);
const app = spawn(exe, ["--remote-debugging-port=" + PORT, ...(OS === "linux" ? ["--no-sandbox"] : []), INVITE], {
   env: { ...process.env, SOUPJAM_DATA: box, SOUPJAM_UPDATE_URL: "off", SOUPJAM_HOST_ARGS: JSON.stringify(["--only-scan", "--scan", scan]) }, stdio: ["ignore", "pipe", "pipe"] });
let said = ""; for (const s of [app.stdout, app.stderr]) s.on("data", d => { said += d; });
try {
   const main = await page("/soupjam/");
   for (let i = 0; i < 100 && !(await main("return !!(J && J.app.plugins && J.app.plugins.list)")); i++) await sleep(200);
   ok("SoupJam runs in it, with a plug-in", await main("return J.app.plugins.list.length") > 0);
   ok("the page has no powers of its own", await main("return typeof require + typeof process") === "undefinedundefined");
   ok("an invite link opens the right room", await main("return q('#code').value") === "ABCDEF");
   ok("a song would keep its place", await main("return location.port") === "17877");
   const state = await main("J.app.audio(); await until(() => J.app.audio && true, 100); return navigator.userAgent.includes('SoupJamApp/')");
   ok("the page knows it is the app", state);
   if (OS === "darwin") console.log("  skip sharing: a build Mac has nobody to allow screen recording");
   else {
      const shared = await main("let r; const p = navigator.mediaDevices.getDisplayMedia({ video: true }).then(s => { const v = s.getVideoTracks()[0]; const o = v.getSettings().displaySurface; v.stop(); return o; }, e => 'no: ' + e.name); window.t_share = p; return true");
      const pick = await page("picker.html", 20000);
      await sleep(500);
      ok("the picker shows a screen", shared && await pick("return document.querySelectorAll('#screens .src').length") > 0);
      await pick("q('.src').click(); setTimeout(() => q('#go').click(), 100); return 1");
      const got = await main("return await window.t_share");
      ok("and shares the one that was picked", got === "monitor", got);
      await main("window.t_share = navigator.mediaDevices.getDisplayMedia({ video: true }).then(() => 'shared', e => e.name); return 1");
      const again = await page("picker.html", 20000);
      await sleep(500);
      again("window.picker.pick(null); return 1").catch(() => {});
      const no = await main("return await window.t_share");
      ok("Cancel shares nothing", /^(NotAllowed|Abort)Error$/.test(no), no);
   }
   const mine = helpers().filter(p => !before.includes(p));
   ok("one helper runs", mine.length === 1, mine.join());
   if (OS === "win32") execFileSync("taskkill", ["/F", "/PID", mine[0]]); else process.kill(+mine[0], "SIGKILL");
   await sleep(5000);
   ok("after a crash the helper is back, for the same page", await main("const l = await J.app.plugins.scan(); return l.length") > 0);
} catch (e) { ok("ran to the end", false, String(e.stack || e)); }
if (OS === "win32") { try { execFileSync("taskkill", ["/F", "/PID", String(app.pid)]); } catch (e) { /* ended */ } } else app.kill("SIGKILL");
await sleep(2500);
ok("no helper is left when the app is gone", helpers().every(p => before.includes(p)));
if (fail && process.env.GITHUB_ACTIONS) console.log("::error::" + (log + "\n" + said.split("\n").filter(l => !/mtime|dbus/.test(l)).join("\n").slice(-2500)).replaceAll("%", "%25").replaceAll("\r", "").replaceAll("\n", "%0A"));
try { rmSync(box, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch (e) { /* a file is still held */ }
process.exit(fail ? 1 : 0);
