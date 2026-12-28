// Connecting from the website: the real question window, both answers, the key
// that comes out of it, and what that key may and may not do.
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, chmodSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

if (!process.env.CI && process.env.ALLOW_TEST !== "1") { console.log("  skip: this opens windows; set ALLOW_TEST=1"); process.exit(0); }
const HERE = dirname(fileURLToPath(import.meta.url)), OS = process.platform;
const exe = join(HERE, "..", OS === "win32" ? "pluginhost.exe" : "pluginhost");
const box = mkdtempSync(join(tmpdir(), "connect-")), TOKEN = "connecttoken000000000000000000000000000000000000", PORT = 7792;
const SITE = "https://www.lucidsoup.com", OLDKEY = "0123456789abcdef".repeat(3);
const sleep = ms => new Promise(r => setTimeout(r, ms));
let fail = 0, log = "", out = "";
const ok = (name, cond, extra = "") => { log += `${cond ? "ok" : "FAIL"} ${name} ${cond ? "" : extra}\n`; console.log((cond ? "  ok   " : "  FAIL ") + name + (cond ? "" : "  " + extra)); if (!cond) fail++; };

// A notes folder of its own, so the real one is left alone.
const env = { ...process.env, LOCALAPPDATA: box, HOME: box };
const notes = OS === "win32" ? join(box, "SoupJamHelper") : OS === "darwin" ? join(box, "Library", "Application Support", "SoupJamHelper") : join(box, ".cache", "SoupJamHelper");
const keyFile = join(notes, "website-key.txt");
const answer = join(box, "answer");
if (OS === "linux") {      // the desktop's question program, played by a script
   writeFileSync(join(box, "zenity"), `#!/bin/sh\nwhile [ ! -f "${answer}" ]; do sleep 0.1; done\ncode=$(cat "${answer}"); rm "${answer}"; exit $code\n`);
   chmodSync(join(box, "zenity"), 0o755);
   env.PATH = box + ":" + env.PATH;
}
// Windows: find the window by its title and push one of its real buttons.
const PS = `
Add-Type @'
using System; using System.Runtime.InteropServices;
public class W {
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindow(string c, string t);
  [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out P p);
  [DllImport("user32.dll")] public static extern int GetSystemMetrics(int i);
  public struct P { public int X; public int Y; }
}
'@
`;
const ps = code => spawnSync("powershell", ["-NoProfile", "-Command", PS + code], { encoding: "utf8" }).stdout.trim();
const push = yes => {
   if (OS === "linux") writeFileSync(answer, yes ? "0" : "1");
   if (OS === "win32") return ps(`$h=[IntPtr]::Zero; for($i=0;$i -lt 50 -and $h -eq [IntPtr]::Zero;$i++){Start-Sleep -m 100; $h=[W]::FindWindow('#32770','SoupJam helper')}; "$h"; [void][W]::SendMessage($h,0x111,[IntPtr]${yes ? 6 : 7},[IntPtr]::Zero)`);
   if (OS === "darwin") spawnSync("pkill", ["osascript"]);
};

let host;
const start = async () => {
   out = "";
   host = spawn(exe, ["--no-open", "--only-scan", "--token", TOKEN, "--port", String(PORT), "--scan", HERE], { env, stdio: ["ignore", "pipe", "pipe"] });
   for (const s of [host.stdout, host.stderr]) s.on("data", d => { out += d; });
   for (let i = 0; i < 300 && !out.includes("Ctrl-C"); i++) await sleep(100);
};
const stop = async () => { host.kill(); await sleep(500); };
const call = (path, key, { origin = SITE, method = "GET" } = {}) => fetch(`http://127.0.0.1:${PORT}${path}`, { method, headers: { ...(origin ? { origin } : {}), ...(key ? { "x-pluginhost-token": key } : {}) } });
const connect = () => call("/api/connect", null, { method: "POST" });
const known = async k => (await (await call("/api/hello", k)).json()).connected;

try {
   await start();
   let r = await call("/api/hello");
   ok("the website can ask whether a helper is here", r.status === 200 && r.headers.get("access-control-allow-origin") === SITE && (await r.json()).connected === false);
   r = await call("/api/hello", null, { method: "OPTIONS" });
   ok("the browser's question before a call is answered", r.status === 204 && /x-pluginhost-token/.test(r.headers.get("access-control-allow-headers")));
   for (const origin of ["https://evil.example", "http://www.lucidsoup.com", "https://www.lucidsoup.com.evil.example", "https://lucidsoup.github.io", "null"])
      for (const [path, method] of [["/api/hello", "GET"], ["/api/connect", "POST"], ["/api/plugins", "OPTIONS"]]) {
         r = await call(path, null, { origin, method });
         ok(`${origin} cannot ${method} ${path}`, r.status === 403 && !r.headers.get("access-control-allow-origin"), String(r.status));
      }
   ok("a page without an origin cannot connect either", (await call("/api/connect", null, { origin: null, method: "POST" })).status === 401);
   ok("the website gets nothing without a key", (await call("/api/plugins")).status === 401);
   ok("the helper's own token is not a key for the website", (await call("/api/plugins", TOKEN)).status === 401);
   ok("the website cannot read the helper's pages", (await call("/")).status === 403 && (await call("/soupjam/index.html")).status === 403);

   let done = false, asked = connect().then(x => { done = true; return x; });
   await sleep(2000);
   ok("the question stays open until it is answered", !done, out);
   ok("only one question at a time", (await connect()).status === 409);
   push(false);
   r = await asked;
   ok("no is a no, and the website can read that", r.status === 403 && r.headers.get("access-control-allow-origin") === SITE, String(r.status));

   let key = OLDKEY;
   if (OS === "darwin") {
      console.log("  skip pushing yes: nobody can click on a build Mac; a kept key stands in for it");
      await stop(); mkdirSync(notes, { recursive: true }); writeFileSync(keyFile, key); await start();
   } else {
      asked = connect(); await sleep(500); push(true);
      r = await asked;
      key = (await r.json()).key;
      ok("yes gives the website a key", r.status === 200 && /^[a-f0-9]{48}$/.test(key || "") && key !== TOKEN, String(r.status));
      ok("the key is kept", readFileSync(keyFile, "utf8") === key);
   }
   ok("the key opens the plug-in list", (await call("/api/plugins", key)).status === 200);
   ok("the key alone, from elsewhere, opens nothing", (await call("/api/plugins", key, { origin: null })).status === 401 && (await call("/api/plugins", key, { origin: `http://127.0.0.1:${PORT}` })).status === 401 && (await call("/api/plugins", key, { origin: "https://evil.example" })).status === 403);
   ok("screen control is still off and still asks", (await call("/api/control/arm?screen=0&keys=1", key, { method: "POST" })).status === 403);
   await stop(); await start();
   ok("the website is still connected after a restart", await known(key) === true);
   ok("disconnect", (await call("/api/disconnect", key, { method: "POST" })).ok && await known(key) === false && (await call("/api/plugins", key)).status === 401);
   ok("an empty key is not a key", await known("") === false);
   await stop(); await start();
   ok("disconnected stays disconnected", await known(key) === false);
} catch (e) { ok("ran to the end", false, String(e.stack || e)); }
host.kill();
if (fail && process.env.GITHUB_ACTIONS) console.log("::error::" + (log + "\n" + out).replaceAll("%", "%25").replaceAll("\r", "").replaceAll("\n", "%0A"));
await sleep(500);
rmSync(box, { recursive: true, force: true });
process.exit(fail ? 1 : 0);
