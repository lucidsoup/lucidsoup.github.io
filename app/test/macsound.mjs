// Mac only: the app shares a screen with the computer's sound. Another program's
// tone has to arrive, and SoupJam's own has to stay out of it.
// It writes to the privacy settings of the Mac, so it runs on a build machine only.
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

if (process.platform !== "darwin" || !process.env.GITHUB_ACTIONS) { console.log("only on a build Mac"); process.exit(0); }
const HERE = dirname(fileURLToPath(import.meta.url)), PORT = 9342, ID = "com.lucidsoup.soupjam";
const bundle = join(HERE, "..", "dist", process.arch === "arm64" ? "mac-arm64" : "mac", "SoupJam.app");
const box = mkdtempSync(join(tmpdir(), "soupjam-sound-")), sleep = ms => new Promise(r => setTimeout(r, ms));
let fail = 0, log = "";
const say = l => { console.log(l); log += l + "\n"; };
const ok = (name, cond, extra = "") => { say((cond ? "  ok   " : "  FAIL ") + name + "  " + extra); if (!cond) fail++; };
const run = (c, ...a) => { try { return execFileSync(c, a, { encoding: "utf8", stdio: "pipe", timeout: 20000 }).trim(); } catch (e) { return "! " + String(e.stderr || e.message).trim().slice(0, 300); } };

/** What a person does by saying yes to macOS. */
function allow(service) {
   for (const [db, su] of [["/Library/Application Support/com.apple.TCC/TCC.db", true], [process.env.HOME + "/Library/Application Support/com.apple.TCC/TCC.db", false]]) {
      const sql = `INSERT OR REPLACE INTO access (service, client, client_type, auth_value, auth_reason, auth_version, indirect_object_identifier, flags) VALUES ('${service}', '${ID}', 0, 2, 4, 1, 'UNUSED', 0);`;
      const r = su ? run("sudo", "sqlite3", db, sql) : run("sqlite3", db, sql);
      if (r) say("  note  " + service + " " + r);
   }
}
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
         const id = ++n, m = await new Promise(r => { waits.set(id, r); setTimeout(() => r({ late: true }), 30000); ws.send(JSON.stringify({ id, method: "Runtime.evaluate", params: { awaitPromise: true, userGesture: true, returnByValue: true, expression: `(async () => { ${body} })()` } })); });
         if (!m.result || m.result.exceptionDetails) throw new Error(JSON.stringify(m).slice(0, 600));
         return m.result.result.value;
      };
   }
   throw new Error("no page " + part);
}
function tone(file, hz, s) {
   const n = 48000 * s, b = Buffer.alloc(44 + n * 2);
   b.write("RIFF", 0); b.writeUInt32LE(36 + n * 2, 4); b.write("WAVEfmt ", 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
   b.writeUInt32LE(48000, 24); b.writeUInt32LE(96000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(n * 2, 40);
   for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(9000 * Math.sin(i * hz * 2 * Math.PI / 48000)), 44 + i * 2);
   writeFileSync(file, b);
}

say("  macOS " + run("sw_vers", "-productVersion") + ", sound out: " + run("bash", "-c", "system_profiler SPAudioDataType | grep -B8 'Default Output Device: Yes' | head -3 | tr -s ' \\n' ' '"));
allow("kTCCServiceScreenCapture"); allow("kTCCServiceAudioCapture");
run("open", "-n", "-a", bundle, "--env", "SOUPJAM_DATA=" + box, "--env", "SOUPJAM_UPDATE_URL=off", "--env", 'SOUPJAM_HOST_ARGS=["--only-scan"]', "--args", "--remote-debugging-port=" + PORT);
let play = null;
try {
   const main = await page("/soupjam/");
   await sleep(2000);
   await main(`window.t = navigator.mediaDevices.getDisplayMedia({ video: true, audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, restrictOwnAudio: true, suppressLocalAudioPlayback: false }, systemAudio: 'include' })
      .then(s => { window.s = s; const a = s.getAudioTracks()[0]; return JSON.stringify(a ? { state: a.readyState, muted: a.muted, label: a.label, own: a.getSettings().restrictOwnAudio } : { none: true }); }, e => 'no: ' + e.name + ' ' + e.message); return 1`);
   const pick = await page("picker.html", 20000);
   await sleep(800);
   ok("the window to choose offers the sound", await pick("return !document.querySelector('#snd').hidden && document.querySelector('#sound').checked"));
   await pick("document.querySelector('.src').click(); setTimeout(() => document.querySelector('#go').click(), 100); return 1");
   const got = await main("return await window.t");
   ok("a sound track came", got.includes('"live"'), got);
   ok("without SoupJam's own sound", got.includes('"own":true'));
   tone(join(box, "t.wav"), 3000, 20);
   play = spawn("afplay", [join(box, "t.wav")], { stdio: "ignore" });
   const db = JSON.parse(await main(`const c = new AudioContext(); await c.resume(); const an = c.createAnalyser(); an.fftSize = 8192; c.createMediaStreamSource(new MediaStream(window.s.getAudioTracks())).connect(an);
      const o = c.createOscillator(), g = c.createGain(); o.frequency.value = 1000; g.gain.value = .25; o.connect(g); g.connect(c.destination); o.start();
      const f = new Float32Array(an.frequencyBinCount), top = { own: -300, other: -300 };
      for (let i = 0; i < 50; i++) { await new Promise(r => setTimeout(r, 100)); if (i < 10) continue; an.getFloatFrequencyData(f); const at = hz => { const k = Math.round(hz / c.sampleRate * an.fftSize); return Math.max(...f.slice(k - 3, k + 4), -300); }; top.own = Math.max(top.own, at(1000)); top.other = Math.max(top.other, at(3000)); }
      return JSON.stringify({ ...top, state: window.s.getAudioTracks()[0].readyState, ctx: c.state })`));
   ok("another program is heard", db.other > -70, JSON.stringify(db));
   ok("SoupJam itself is not", db.own < db.other - 40, JSON.stringify(db));
} catch (e) { ok("ran to the end", false, String(e.stack || e)); }
if (play) play.kill();
run("pkill", "-f", bundle);
await sleep(1500);
rmSync(box, { recursive: true, force: true });
console.log((fail ? "::error::" : "::notice::") + log.replaceAll("%", "%25").replaceAll("\n", "%0A"));
process.exit(fail ? 1 : 0);
