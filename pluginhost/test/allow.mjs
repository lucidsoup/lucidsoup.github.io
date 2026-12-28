// Screen control when the helper was started without --allow-control: the real
// question window, both answers, and then a real pointer that really moves.
// It moves the mouse of the machine it runs on, so it runs on build machines
// only, unless ALLOW_TEST=1.
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, chmodSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

if (!process.env.CI && process.env.ALLOW_TEST !== "1") { console.log("  skip: this moves the mouse; set ALLOW_TEST=1"); process.exit(0); }
const HERE = dirname(fileURLToPath(import.meta.url)), OS = process.platform;
const exe = join(HERE, "..", OS === "win32" ? "pluginhost.exe" : "pluginhost");
const box = mkdtempSync(join(tmpdir(), "allow-")), TOKEN = "allowtoken00000000000000000000000000000000000000", PORT = 7791;
const sleep = ms => new Promise(r => setTimeout(r, ms));
let fail = 0, log = "";
const ok = (name, cond, extra = "") => { log += `${cond ? "ok" : "FAIL"} ${name} ${cond ? "" : extra}\n`; console.log((cond ? "  ok   " : "  FAIL ") + name + (cond ? "" : "  " + extra)); if (!cond) fail++; };

const env = { ...process.env };
const answer = join(box, "answer");
if (OS === "linux") {      // the desktop's question program, played by a script
   writeFileSync(join(box, "zenity"), `#!/bin/sh\necho "$@" > "${box}/asked"\nwhile [ ! -f "${answer}" ]; do sleep 0.1; done\ncode=$(cat "${answer}"); rm "${answer}"; exit $code\n`);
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

const host = spawn(exe, ["--no-open", "--only-scan", "--token", TOKEN, "--port", String(PORT), "--scan", HERE], { env, stdio: ["ignore", "pipe", "pipe"] });
let out = ""; for (const s of [host.stdout, host.stderr]) s.on("data", d => { out += d; });
const api = (path, opts = {}) => fetch(`http://127.0.0.1:${PORT}${path}`, { ...opts, headers: { "x-pluginhost-token": TOKEN, ...(opts.headers || {}) } });
const post = (path, body) => api(path, { method: "POST", body });
for (let i = 0; i < 300 && !out.includes("Ctrl-C"); i++) await sleep(100);

try {
   let h = await (await api("/api/health")).json();
   ok("control is off, and can be allowed", h.control === false && h.canallow === true);
   ok("nothing arms before the owner says yes", (await post("/api/control/arm?screen=0&keys=1")).status === 403);
   ok("the question needs the token", (await fetch(`http://127.0.0.1:${PORT}/api/control/allow`, { method: "POST" })).status === 401);

   let done = false, asked = post("/api/control/allow").then(r => { done = true; return r; });
   await sleep(2000);
   ok("the question stays open until it is answered", !done, out);
   ok("only one question at a time", (await post("/api/control/allow")).status === 409);
   const seen = push(false);
   ok("no is a no", (await asked).status === 403, "window " + seen);
   ok("and control stays off", (await post("/api/control/arm?screen=0&keys=1")).status === 403);

   if (OS === "darwin") console.log("  skip saying yes: a build Mac has nobody to give Accessibility access");
   else {
      asked = post("/api/control/allow"); await sleep(500); push(true);
      const r = await asked;
      ok("yes turns it on", r.status === 200, r.status + " " + await r.text());
      h = await (await api("/api/health")).json();
      ok("and health says so", h.control === true);
      const { screens } = await (await api("/api/control/screens")).json();
      ok("arming works now", (await post("/api/control/arm?screen=0&keys=0")).ok);
      const rec = new DataView(new ArrayBuffer(12));
      rec.setUint8(0, 1); rec.setFloat32(4, 0.25, true); rec.setFloat32(8, 0.75, true);
      const inp = await (await post("/api/input", rec.buffer)).json();
      await sleep(200);
      const want = [screens[0].x + Math.floor(screens[0].w * 0.25), screens[0].y + Math.floor(screens[0].h * 0.75)].join();
      const at = OS === "win32" ? ps(`[void][W]::SetProcessDPIAware(); $p=New-Object W+P; [void][W]::GetCursorPos([ref]$p); "$($p.X),$($p.Y)"`)
         : (/x:(\d+) y:(\d+)/.exec(spawnSync("xdotool", ["getmouselocation"], { encoding: "utf8" }).stdout || "") || []).slice(1).join();
      const near = at && at.split(",").every((v, i) => Math.abs(v - want.split(",")[i]) <= 1);
      ok("the real pointer went where it was sent", inp.applied === 1 && near, `applied ${inp.applied}, wanted ${want}, is at ${at}`);
      await sleep(3300);
      ok("without the page's heartbeat it lets go", (await post("/api/input", rec.buffer)).status === 409);
   }
} catch (e) { ok("ran to the end", false, String(e.stack || e)); }
host.kill();
if (fail && process.env.GITHUB_ACTIONS) console.log("::error::" + (log + "\n" + out).replaceAll("%", "%25").replaceAll("\r", "").replaceAll("\n", "%0A"));
await sleep(300);
rmSync(box, { recursive: true, force: true });
process.exit(fail ? 1 : 0);
