// The scan against a plugin that crashes and one that hangs, with a good one
// between them; a second start that must be quick; and a folder added by name.
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, cpSync, mkdirSync, rmSync, existsSync, readFileSync, copyFileSync, chmodSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url)), WIN = process.platform === "win32", MAC = process.platform === "darwin";
const good = join(HERE, ...(WIN ? ["..", "wintest"] : []), "gainvst.vst3");
const box = mkdtempSync(join(tmpdir(), "badplug-"));
const app = join(box, "SoupJam", "pluginhost"), plugs = join(box, "my plug-ins é");
mkdirSync(app, { recursive: true }); mkdirSync(plugs);
const exe = join(app, WIN ? "pluginhost.exe" : "pluginhost");
copyFileSync(process.env.BADPLUG_BIN || join(HERE, "..", WIN ? "pluginhost.exe" : "pluginhost"), exe);
if (!WIN) chmodSync(exe, 0o755);
cpSync(good, join(plugs, "good.vst3"), { recursive: true });
const cc = (process.env.BADPLUG_CC || (WIN ? "gcc" : "cc")).split(" ");
for (const [name, flag] of [["a-crash", ["-DCRASH"]], ["z-hang", []]]) {
   let out = join(plugs, name + ".vst3");
   if (MAC) { mkdirSync(join(out, "Contents", "MacOS"), { recursive: true }); out = join(out, "Contents", "MacOS", name); }
   execFileSync(cc[0], [...cc.slice(1), ...flag, "-shared", ...(WIN ? [] : ["-fPIC"]), "-o", out, join(HERE, "badplug.c")], { stdio: "inherit" });
}
const env = { ...process.env, HOME: box, LOCALAPPDATA: box };
let fail = 0;
const ok = (name, cond) => { console.log((cond ? "  ok   " : "  FAIL ") + name); if (!cond) fail++; };
const start = args => new Promise(done => {
   const t0 = Date.now(), p = spawn(exe, ["--no-open", "--verbose", "--port", "7793", ...args], { env, stdio: ["ignore", "pipe", "pipe"] });
   let out = "";
   const end = () => { clearTimeout(timer); p.kill(); done({ out, ms: Date.now() - t0 }); };
   const timer = setTimeout(end, 110000);
   // The plugin list comes on stderr and the last line on stdout, in either
   // order: stop only when both are here.
   for (const s of [p.stdout, p.stderr]) s.on("data", d => {
      out += d;
      if (out.includes("Ctrl-C") && out.includes("serving the site in")) end();
      else if (out.includes("Ctrl-C")) setTimeout(end, 2000);
   });
   p.on("exit", code => { out += "\nexit " + code; end(); });
});
const one = await start(["--add-folder", plugs]);
ok("the good plugin is found, the bad ones are not", /Gainvst \u2014/.test(one.out) && !/exit/.test(one.out));
ok("and both bad ones are named", /no usable plugin in .*a-crash/.test(one.out) && /no usable plugin in .*z-hang/.test(one.out));
const list = join(box, "SoupJam", "plugin-folders.txt");
ok("the added folder is written down once", existsSync(list) && readFileSync(list, "utf8").trim().split("\n").length === 1);
const two = await start([]);
ok("the next start remembers folder and plugins (" + two.ms + " ms)", /Gainvst \u2014/.test(two.out) && two.ms < 8000);
// Started twice: the second one points at the first and leaves without an error.
// Another program on the port: this one moves to the next.
const run = args => new Promise(done => {
   const p = spawn(exe, ["--no-open", ...args], { env, stdio: ["ignore", "pipe", "pipe"] });
   const r = { p, out: "", code: null };
   const go = () => { clearTimeout(timer); done(r); };
   const timer = setTimeout(go, 20000);
   for (const s of [p.stdout, p.stderr]) s.on("data", d => { r.out += d; if (r.out.includes("Ctrl-C")) go(); });
   p.on("close", code => { r.code = code; go(); });
});
const a = await run(["--port", "7794"]), b = await run(["--port", "7794"]);
ok("a second start says it is already running, and is not an error", b.code === 0 && /already running/.test(b.out) && /127\.0\.0\.1:7794/.test(b.out) && !/scanning/.test(b.out));
ok("and the first one still answers", (await fetch("http://127.0.0.1:7794/")).ok);
a.p.kill();
const other = createServer((q, r) => r.end("something else"));
const mine = await new Promise(r => other.once("error", () => r(false)).listen(7777, "127.0.0.1", () => r(true)));
if (mine) {
   const c = await run([]);
   ok("another program on 7777: it takes the next port", /127\.0\.0\.1:77(7[89]|8[0-6])\//.test(c.out) && c.code === null);
   c.p.kill();
   other.close(); other.closeAllConnections();
} else console.log("  skip another program on 7777: the port is in use here");
const d1 = createServer((q, r) => r.end("something else")); await new Promise(r => d1.listen(7792, "127.0.0.1", r));
const d = await run(["--port", "7792"]);
ok("a port asked for by number is that one or none", d.code === 1 && /Another program uses port 7792/.test(d.out));
d1.close(); d1.closeAllConnections();
if (fail) console.log(a.out, b.out, d.out);
if (fail) {
   const all = `first start, ${one.ms} ms:\n${one.out}\n---- second start, ${two.ms} ms:\n${two.out}`;
   // On GitHub, a line like this puts the text on the page of the run.
   console.log(process.env.GITHUB_ACTIONS ? "::error::" + all.replaceAll("%", "%25").replaceAll("\r", "").replaceAll("\n", "%0A") : all);
}
await new Promise(r => setTimeout(r, 500));
rmSync(box, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
process.exit(fail ? 1 : 0);
