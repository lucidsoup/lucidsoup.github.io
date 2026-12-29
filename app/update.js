/* Keeps the app up to date by itself: page, helper and shell.js in one small file.

   The build puts update-<system>.json in the release: the build number and the name,
   size and SHA-256 of the file that goes with it. Both come over https from the same
   place as the installer. A new one is unpacked next to the old one and only then
   named in state.json, so a download that breaks off changes nothing. */
'use strict';
const { app, net } = require('electron');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { promisify } = require('node:util');

const OS = { win32: 'windows', darwin: 'mac', linux: 'linux' }[process.platform];
const HOME = 'https://github.com/lucidsoup/lucidsoup.github.io/releases/download/soupjam-app/';
const MAX = 150e6, MAX_OPEN = 600e6;

/** Where updates come from, or null for none. Tests may name a place on this computer. */
function source() {
    const t = process.env.SOUPJAM_UPDATE_URL;
    if (t) return /^http:\/\/127\.0\.0\.1:\d+\/$/.test(t) ? t : null;
    return app.isPackaged ? HOME : null;
}

/** The manifest, checked, or an error. */
function cleanManifest(m) {
    const okay = m && Number.isSafeInteger(m.build) && m.build > 0 && Number.isSafeInteger(m.loader)
        && m.file === `SoupJam-update-${OS}-${m.build}.gz` && Number.isSafeInteger(m.size) && m.size > 0 && m.size < MAX && /^[a-f0-9]{64}$/.test(m.sha256);
    if (!okay) throw new Error('not a list of updates');
    return m;
}

/** Unpacks: 4 bytes length, JSON [{ path, size, mode }], then the files one after another. */
async function unpack(buf, to) {
    const n = buf.readUInt32LE(0), list = JSON.parse(buf.toString('utf8', 4, 4 + n));
    let at = 4 + n;
    for (const f of list) {
        const parts = String(f.path).split('/');
        if (parts.some(p => !p || p === '.' || p === '..' || /[\\:\0]/.test(p)) || !Number.isSafeInteger(f.size) || f.size < 0 || at + f.size > buf.length) throw new Error('a broken update');
        const out = path.join(to, ...parts);
        await fs.promises.mkdir(path.dirname(out), { recursive: true });
        await fs.promises.writeFile(out, buf.subarray(at, at + f.size), { mode: f.mode === 0o755 ? 0o755 : 0o644 });
        at += f.size;
    }
    if (at !== buf.length) throw new Error('a broken update');
}

class Updates {
    /** @param ctx what main.js gives */
    constructor(ctx) { this.ctx = ctx; this.ready = 0; this.needsInstaller = false; this.busy = null; this.progress = null; }

    /** Looks for a newer build and gets it. → its number when it is ready to start, else 0. */
    check(opts) { return this.busy ||= this._check(opts || {}).finally(() => { this.busy = null; }); }

    async _check({ onDownload = () => {}, lookMs = 15000 }) {
        const from = source();
        if (!from) return 0;
        const get = async (name, ms) => {
            const r = await net.fetch(from + name, { cache: 'no-store', signal: AbortSignal.timeout(ms) });
            if (!r.ok) throw new Error(name + ': ' + r.status);
            return r;
        };
        const m = cleanManifest(await (await get(`update-${OS}.json`, lookMs)).json());
        const s = this.ctx.state();
        if (m.build <= Math.max(this.ctx.build, this.ready) || s.bad.includes(m.build)) return this.ready;
        if (m.loader > this.ctx.loader) { this.needsInstaller = true; return 0; }
        onDownload(m);
        const parts = []; let got = 0;
        for await (const p of (await get(m.file, 15 * 60e3)).body) { got += p.length; if (got > m.size) break; parts.push(p); if (this.progress) this.progress(got / m.size); }
        const buf = Buffer.concat(parts);
        if (got !== m.size || crypto.createHash('sha256').update(buf).digest('hex') !== m.sha256) throw new Error('the download is not what it should be');
        const dir = path.join(this.ctx.dir, String(m.build)), tmp = dir + '.part';
        await fs.promises.rm(tmp, { recursive: true, force: true });
        await unpack(await promisify(zlib.gunzip)(buf, { maxOutputLength: MAX_OPEN }), tmp);
        if (JSON.parse(await fs.promises.readFile(path.join(tmp, 'version.json'), 'utf8')).build !== m.build) throw new Error('a broken update');
        await fs.promises.rm(dir, { recursive: true, force: true });
        await fs.promises.rename(tmp, dir);
        this.ctx.save({ ...this.ctx.state(), build: m.build, tries: 0 });
        return this.ready = m.build;
    }

    /** Removes updates that are neither in use nor next. Only folders this file made. */
    async tidy() {
        const keep = new Set([String(this.ctx.build), String(this.ctx.state().build)]);
        let names = [];
        try { names = await fs.promises.readdir(this.ctx.dir); } catch (e) { return; }
        for (const n of names) if (/^\d+(\.part)?$/.test(n) && !keep.has(n)) await fs.promises.rm(path.join(this.ctx.dir, n), { recursive: true, force: true }).catch(() => { /* next time */ });
    }
}
module.exports = { Updates };
