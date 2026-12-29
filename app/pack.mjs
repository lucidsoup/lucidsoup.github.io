// Adds the app's own code and the build number to bundle/SoupJam (made by
// scripts/pack-soupjam-helper.sh). "node pack.mjs update" then makes the update file
// and its manifest in dist/. See main.js and update.js.
import { cpSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url)), ROOT = join(HERE, "bundle", "SoupJam"), DIST = join(HERE, "dist");
const OS = { win32: "windows", darwin: "mac", linux: "linux" }[process.platform];
const LOADER = Number(/const LOADER = (\d+)/.exec(readFileSync(join(HERE, "main.js"), "utf8"))[1]);

/** The files of an update made from a folder, as one gzipped block, with its manifest. */
export function makeUpdate(root, build, change = {}) {
   const files = [];
   const walk = (dir, rel) => {
      for (const n of readdirSync(dir).sort()) {
         const p = join(dir, n), r = rel + n;
         if (statSync(p).isDirectory()) walk(p, r + "/");
         else if (!/^(Start SoupJam|start-soupjam|START-HERE)/.test(r)) files.push({ path: r, data: r === "version.json" ? Buffer.from(JSON.stringify({ build })) : change[r] ?? readFileSync(p) });
      }
   };
   walk(root, "");
   const head = Buffer.from(JSON.stringify(files.map(f => ({ path: f.path, size: f.data.length, mode: f.path === "pluginhost/pluginhost" ? 0o755 : 0o644 }))));
   const len = Buffer.alloc(4);
   len.writeUInt32LE(head.length);
   const data = gzipSync(Buffer.concat([len, head, ...files.map(f => f.data)]), { level: 9 });
   return { data, manifest: { build, loader: LOADER, file: `SoupJam-update-${OS}-${build}.gz`, size: data.length, sha256: createHash("sha256").update(data).digest("hex") } };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
   const build = Number(process.env.SOUPJAM_BUILD || 1);
   if (process.argv[2] === "update") {
      const u = makeUpdate(ROOT, build);
      writeFileSync(join(DIST, u.manifest.file), u.data);
      writeFileSync(join(DIST, `update-${OS}.json`), JSON.stringify(u.manifest));
      console.log(u.manifest);
   } else {
      mkdirSync(join(ROOT, "app"), { recursive: true });
      for (const f of ["shell.js", "update.js", "picker.html", "picker.js", "picker-preload.js", "starting.html", "app.css", "icon.png"]) cpSync(join(HERE, f), join(ROOT, "app", f));
      writeFileSync(join(ROOT, "version.json"), JSON.stringify({ build }));
   }
}
