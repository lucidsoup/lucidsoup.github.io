/* Started by main.js, which picks the newest copy of this file (see there).

   The SoupJam app: the SoupJam page and its VST3 helper in one window.

   The helper (pluginhost) serves the page on 127.0.0.1, exactly as it does for a
   browser. This program starts it, shows the page, and ends it again. So the app
   needs no "Connect my helper", and has everything the page has in a browser.

   What this file adds: a window to choose the screen to share, invite links that
   open here (soupjam://), and plug-in folders. The page gets no extra powers: it
   is sandboxed, and can go nowhere but its own address. */
'use strict';
const { app, BrowserWindow, Menu, dialog, shell, session, desktopCapturer, ipcMain, systemPreferences } = require('electron');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { Updates } = require('./update.js');

const WIN = process.platform === 'win32', MAC = process.platform === 'darwin';
// macOS lets a program hear the others since 14.2, after asking the person once.
const SOUND = WIN || (MAC && (([a, b]) => a > 14 || (a === 14 && b >= 2))(process.getSystemVersion().split('.').map(Number)));
const HOME = 'https://www.lucidsoup.com/soupjam/';
// Songs and settings are kept per address, so the port stays the same every time.
const PORTS = [17877, 17878, 17879, 17880, 17881];
const TOKEN = crypto.randomBytes(24).toString('hex');

let ctx = null, updates = null, EXE = '';      // set by start()
let win = null, host = null, port = 0, quitting = false, wanted = null;

if (WIN) app.setAppUserModelId('com.lucidsoup.soupjam');

// ---- invite links -----------------------------------------------------------------

/** soupjam://join?room=CODE#k=KEY (or the https link) → what the page takes, or null. */
function invite(text) {
    const s = String(text || '');
    if (!/^(soupjam:|https:\/\/www\.lucidsoup\.com\/soupjam\/)/i.test(s)) return null;
    const room = /[?&]room=([A-Za-z0-9]{6})(?![A-Za-z0-9])/.exec(s), key = /(?:#|%23)k=([a-f0-9]{32})(?![a-f0-9])/.exec(s);
    return room && key ? '?room=' + room[1].toUpperCase() + '#k=' + key[1] : null;
}

const pageUrl = (tail = '') => `http://127.0.0.1:${port}/soupjam/${tail}`;

async function openInvite(tail) {
    if (!tail) return;
    if (!win || !port) { wanted = tail; return; }
    if (win.isMinimized()) win.restore();
    win.focus();
    const state = await win.webContents.executeJavaScript('document.body.dataset.net || ""').catch(() => '');
    if (/^(host|guest)/.test(state)) {
        const r = await dialog.showMessageBox(win, { type: 'question', buttons: ['Join', 'Stay here'], defaultId: 1, cancelId: 1, message: 'Leave this jam and join another one?', detail: 'You opened an invite to room ' + tail.slice(6, 12) + '.' });
        if (r.response !== 0) return;
    }
    win.loadURL(pageUrl(tail));
}

app.on('second-instance', (e, argv) => {
    if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
    openInvite(argv.map(invite).find(Boolean));
});
app.on('open-url', (e, url) => { e.preventDefault(); openInvite(invite(url)); });

// ---- the helper -------------------------------------------------------------------

const foldersFile = () => path.join(app.getPath('userData'), 'plugin-folders.json');
function folders() {
    try { return JSON.parse(fs.readFileSync(foldersFile(), 'utf8')).filter(f => typeof f === 'string'); } catch (e) { return []; }
}

const free = p => new Promise(done => {
    const s = net.createServer();
    s.once('error', () => done(false));
    s.listen(p, '127.0.0.1', () => s.close(() => done(true)));
});

/** Starts the helper. Resolves when it answers. say(line) hears what it is busy with. */
function startHost(say, more = []) {
    const args = ['--no-open', '--with-parent', '--port', String(port), ...folders().flatMap(f => ['--scan', f]), ...more];
    if (process.env.SOUPJAM_HOST_ARGS) args.push(...JSON.parse(process.env.SOUPJAM_HOST_ARGS));
    // It ends when its stdin does, so it never outlives the app, however the app ends.
    const child = spawn(EXE, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env: { ...process.env, PLUGINHOST_TOKEN: TOKEN } });
    host = child;
    child.stdin.on('error', () => { /* it is gone already */ });
    return new Promise((done, fail) => {
        let text = '', up = false;
        const hear = d => {
            if (up) return;
            text = (text + d).slice(-4000);
            if (/looking at \d+ new or changed/.test(text)) say('Looking at your plug-ins. The first time takes a while.');
            if (text.includes('Ctrl-C')) { up = true; done(); }
        };
        child.stdout.on('data', hear);
        child.stderr.on('data', hear);
        child.on('error', fail);
        child.on('exit', code => {
            if (!up) { fail(new Error(text.trim().split('\n').pop() || 'it stopped with code ' + code)); return; }
            if (quitting || host !== child) return;
            // A plug-in took it down. The same port and token: the open page just goes on.
            toast('A plug-in crashed. Your plug-ins are back in a moment.');
            setTimeout(() => { if (!quitting && host === child) startHost(() => {}).catch(e => toast('The plug-ins did not start again: ' + e.message)); }, 1000);
        });
    });
}

async function restartHost(more) {
    const old = host;
    host = null;
    if (old && old.exitCode === null) await new Promise(r => { old.once('exit', r); old.stdin.end(); setTimeout(() => old.kill(), 3000).unref(); });
    toast('Looking at your plug-ins…');
    try {
        await startHost(() => {}, more);
        const n = await win.webContents.executeJavaScript('(async () => { const p = window.soupjam.app.plugins; if (!p) return 0; await p.scan(); return p.list.length; })()');
        toast(n + ' plug-ins ready');
    } catch (e) { dialog.showErrorBox('SoupJam', 'The plug-ins did not start: ' + e.message); }
}

function toast(text) {
    if (win && port) win.webContents.executeJavaScript(`window.soupjam && window.soupjam.toast(${JSON.stringify(text)})`).catch(() => { /* not loaded yet */ });
}

async function addFolder() {
    const r = await dialog.showOpenDialog(win, { title: 'A folder with VST3 or CLAP plug-ins', properties: ['openDirectory'] });
    if (r.canceled || !r.filePaths[0]) return;
    fs.writeFileSync(foldersFile(), JSON.stringify([...new Set([...folders(), r.filePaths[0]])]));
    restartHost();
}

// ---- updates ----------------------------------------------------------------------------

const RELAUNCHED = '--soupjam-updated', PORT_ARG = '--soupjam-port=';

/** Ends this copy; main.js then starts the newest one, with the invite this one got. */
function relaunch() {
    const args = process.argv.slice(1).filter(a => !a.startsWith(RELAUNCHED) && !a.startsWith(PORT_ARG) && !invite(a));
    if (wanted) args.push('soupjam://join' + wanted);
    if (port) args.push(PORT_ARG + port);      // songs are kept per address: the next copy needs the same one
    app.relaunch({ args: [...args, RELAUNCHED], ...(process.env.APPIMAGE ? { execPath: process.env.APPIMAGE } : {}) });
    app.quit();
}

/** Says it once, and lights the Update button in the page's top bar. */
function newReady() {
    toast('A new version is ready. Push Update to get it now.');
    if (win && port) win.webContents.executeJavaScript('window.soupjam && window.soupjam.updateReady && window.soupjam.updateReady()').catch(() => { /* not loaded yet */ });
}

let updating = false;
/** What the page knows: its button's text, or what leaveForUpdate answers. */
const inPage = js => win && port ? win.webContents.executeJavaScript(js).catch(() => null) : Promise.resolve(null);

/** The Update button: looks, gets it and starts it, all in one push. The page keeps
 *  what it needs to come back to the same jam. */
async function updateNow() {
    if (updating) return;
    updating = true;
    const button = t => inPage(`window.soupjam.updateSay(${JSON.stringify(t)})`);
    let going = false;
    try {
        button('Looking…');
        let shown = -1;
        updates.progress = x => { const p = Math.floor(x * 20) * 5; if (p !== shown) { shown = p; button('Getting it: ' + p + '%'); } };
        let error = null;
        await updates.check().catch(e => { error = e; console.error('SoupJam: no update: ' + (e && e.message || e)); });
        if (updates.ready) {
            button('Restarting…');
            const no = await inPage('window.soupjam.leaveForUpdate()');
            if (no) { toast(no); return; }
            session.defaultSession.flushStorageData();
            going = true;
            wanted = null;
            relaunch();
        } else if (error) toast('Could not get the update. Check your connection.');
        else if (updates.needsInstaller) { toast('This update needs a fresh download. The page for it opens now.'); shell.openExternal(HOME); }
        else toast('You have the newest version.');
    } finally {
        updates.progress = null;
        if (!going) { updating = false; button(''); Menu.setApplicationMenu(menu()); }
    }
}

/** While the app runs: get a new version ready, and leave the jam alone. */
async function lookForUpdate() {
    if (updating) return;
    const before = updates.ready, needed = updates.needsInstaller;
    try { await updates.check(); } catch (e) { console.error('SoupJam: no update: ' + (e && e.message || e)); return; }
    if (updating) return;
    if (updates.ready !== before) newReady();
    else if (updates.needsInstaller && !needed) toast('There is a new SoupJam that needs a fresh download. See the Help menu.');
    Menu.setApplicationMenu(menu());
}

/** Before anything runs: a new version is worth a short wait, a slow line is not.
 *  → true when the app starts again with the new one. */
async function updateFirst(say) {
    if (process.argv.includes(RELAUNCHED)) return false;
    let patience = 5000, tell = null;
    const t = Date.now();
    const job = updates.check({ lookMs: 5000, onDownload: () => { patience = 30000; say('Getting the new version of SoupJam…'); } }).catch(e => { console.error('SoupJam: no update: ' + (e && e.message || e)); return 0; });
    const late = new Promise(r => { tell = setInterval(() => { if (Date.now() - t > patience) r(-1); }, 100); });
    const got = await Promise.race([job, late]);
    clearInterval(tell);
    if (got > 0) { relaunch(); return true; }
    if (got < 0) job.then(b => { if (b) { newReady(); Menu.setApplicationMenu(menu()); } });
    say('Starting…');
    return false;
}

// ---- choosing what to share ----------------------------------------------------------

function pickSource(sources) {
    return new Promise(done => {
        const w = new BrowserWindow({
            parent: win, modal: true, width: 820, height: 620, title: 'Share your screen', show: false, minimizable: false, maximizable: false,
            autoHideMenuBar: true, backgroundColor: '#15101d',
            webPreferences: { preload: path.join(__dirname, 'picker-preload.js') },
        });
        w.removeMenu();
        const list = sources.map(s => ({ id: s.id, name: s.name, screen: s.id.startsWith('screen:'), picture: s.thumbnail.isEmpty() ? '' : s.thumbnail.toDataURL() }));
        let answer = null;
        const got = (e, a) => { if (e.sender === w.webContents) { answer = a; w.close(); } };
        const want = e => { if (e.sender === w.webContents) e.reply('sources', { list, sound: SOUND }); };
        ipcMain.on('picked', got);
        ipcMain.on('ready', want);
        w.on('closed', () => {
            ipcMain.off('picked', got);
            ipcMain.off('ready', want);
            done(answer && sources.some(s => s.id === answer.id) ? answer : null);
        });
        w.once('ready-to-show', () => w.show());
        w.loadFile(path.join(__dirname, 'picker.html'));
    });
}

async function onDisplayMedia(request, callback) {
    const none = () => { try { callback(null); } catch (e) { /* that is how "no" is said */ } };
    if (!mine(request.securityOrigin)) return none();
    if (MAC && systemPreferences.getMediaAccessStatus('screen') === 'denied') {
        const r = await dialog.showMessageBox(win, { message: 'macOS does not let SoupJam see your screen yet.', detail: 'Turn on SoupJam under Screen & System Audio Recording, then start SoupJam again.', buttons: ['Open Settings', 'Cancel'], cancelId: 1 });
        if (r.response === 0) shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture');
        return none();
    }
    // Asked for apart, so a system that can only show one kind still shows that.
    // (Wayland brings its own question, and answers once: there, one is enough.)
    let sources = [];
    const wayland = process.env.XDG_SESSION_TYPE === 'wayland';
    for (const types of wayland ? [['screen', 'window']] : [['screen'], ['window']]) {
        try { sources.push(...await desktopCapturer.getSources({ types, thumbnailSize: { width: 360, height: 220 } })); } catch (e) { console.error('SoupJam: no list of ' + types + ': ' + (e && e.message || e)); }
    }
    const own = win.getMediaSourceId();
    sources = sources.filter(s => s.id !== own);
    if (!sources.length) {
        console.error('SoupJam: nothing to share was found');
        toast(MAC ? 'Say yes to macOS when it asks about your screen, then start SoupJam again.' : 'This computer does not let SoupJam see a screen or a window.');
        return none();
    }
    const a = await pickSource(sources);
    if (!a) return none();
    callback({ video: sources.find(s => s.id === a.id), ...(SOUND && a.sound && request.audioRequested ? { audio: 'loopback' } : {}) });
}

// ---- the window -------------------------------------------------------------------------

function mine(url) { try { return new URL(url).origin === `http://127.0.0.1:${port}`; } catch (e) { return false; } }
const outside = url => { if (/^https:\/\//.test(url)) shell.openExternal(url); };

const ALLOWED = new Set(['media', 'midi', 'midiSysex', 'display-capture', 'clipboard-read', 'clipboard-sanitized-write', 'fullscreen', 'automatic-fullscreen', 'speaker-selection', 'persistent-storage', 'screen-wake-lock']);

function menu() {
    return Menu.buildFromTemplate([
        ...(MAC ? [{ role: 'appMenu' }] : []),
        { label: 'Plug-ins', submenu: [
            { label: 'Add a plug-in folder…', click: addFolder },
            { label: 'Look at all plug-ins again', click: () => restartHost(['--rescan']) },
            ...(MAC ? [] : [{ type: 'separator' }, { role: 'quit' }]),
        ] },
        { role: 'editMenu' },
        { label: 'View', submenu: [{ role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'resetZoom' }, { role: 'togglefullscreen' }] },
        { label: 'Help', submenu: [
            { label: 'SoupJam website', click: () => shell.openExternal(HOME) },
            { type: 'separator' },
            updates.needsInstaller && !updates.ready ? { label: 'Download the new SoupJam…', click: () => shell.openExternal(HOME) }
                : { label: 'Update now', click: updateNow },
            { label: 'Version ' + app.getVersion() + ', build ' + ctx.build, enabled: false },
        ] },
    ]);
}

async function open() {
    const s = session.defaultSession;
    s.setPermissionRequestHandler((wc, what, cb, d) => cb(ALLOWED.has(what) && mine(d.requestingUrl)));
    s.setPermissionCheckHandler((wc, what, origin) => ALLOWED.has(what) && mine(origin));
    s.setDisplayMediaRequestHandler((r, cb) => { onDisplayMedia(r, cb); });
    Menu.setApplicationMenu(menu());

    win = new BrowserWindow({
        width: 1400, height: 900, minWidth: 380, minHeight: 500, title: 'SoupJam', backgroundColor: '#15101d',
        icon: MAC ? undefined : path.join(__dirname, 'icon.png'),
        // The song keeps its time when the window is behind a DAW.
        webPreferences: { backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required' },
    });
    const wc = win.webContents;
    wc.setUserAgent(wc.getUserAgent() + ' SoupJamApp/' + app.getVersion());
    wc.setWindowOpenHandler(({ url }) => {
        // A few buttons in the page stand for items of the menu.
        const own = mine(url) && /^\/soupjam-app\/([a-z-]+)$/.exec(new URL(url).pathname);
        if (own) { if (own[1] === 'add-folder') addFolder(); else if (own[1] === 'update') updateNow(); else if (own[1] === 'rescan') restartHost(['--rescan']); } else outside(url);
        // SoupTV, popped out, is a window of its own; the page puts the picture in it.
        if (mine(url) && new URL(url).pathname === '/soupjam/tv.html') return { action: 'allow', overrideBrowserWindowOptions: { width: 960, height: 580, minWidth: 240, minHeight: 160, title: 'SoupTV', backgroundColor: '#0b0710', autoHideMenuBar: true, icon: MAC ? undefined : path.join(__dirname, 'icon.png') } };
        return { action: 'deny' };
    });
    wc.on('did-create-window', w => {
        w.webContents.setWindowOpenHandler(({ url }) => { outside(url); return { action: 'deny' }; });
        w.webContents.on('will-navigate', e => { if (!mine(e.url)) { e.preventDefault(); outside(e.url); } });
        if (win) win.once('closed', () => { if (!w.isDestroyed()) w.destroy(); });
    });
    wc.on('will-navigate', e => { if (!mine(e.url)) { e.preventDefault(); outside(e.url); } });
    wc.on('will-redirect', e => { if (!mine(e.url)) e.preventDefault(); });
    win.on('closed', () => { win = null; });
    await win.loadFile(path.join(__dirname, 'starting.html'));
    const say = t => { if (win) wc.executeJavaScript(`document.querySelector('#say').textContent = ${JSON.stringify(t)}`).catch(() => {}); };

    if (await updateFirst(say) || !win) return;
    let p = 0;
    // After a restart the helper of the copy before this one may need a moment to let go.
    const had = Number((process.argv.find(a => a.startsWith(PORT_ARG)) || '').slice(PORT_ARG.length));
    const ports = PORTS.includes(had) ? [had, ...PORTS.filter(x => x !== had)] : PORTS;
    if (process.argv.includes(RELAUNCHED)) for (let i = 0; i < 80 && !(await free(ports[0])); i++) await new Promise(r => setTimeout(r, 100));
    for (const x of ports) if (await free(x)) { p = x; break; }
    try {
        if (!p) throw new Error('its ports are in use by another program');
        port = p;
        await startHost(say);
    } catch (e) {
        port = 0;
        if (p && ctx.failed()) { relaunch(); return; }      // a new version that does not work: back to the installed one
        dialog.showErrorBox('SoupJam could not start', String(e.message || e));
        app.quit();
        return;
    }
    if (!win) return;
    wc.on('did-finish-load', () => { if (updates.ready) newReady(); });      // it came before the page did
    wc.once('did-finish-load', () => { ctx.healthy(); if (!updates.busy) updates.tidy(); });
    win.loadURL(pageUrl(wanted || ''));
    wanted = null;
    const every = Number(process.env.SOUPJAM_UPDATE_MS) || 10 * 60e3;
    setInterval(() => { if (win) lookForUpdate(); }, every);
}

app.on('web-contents-created', (e, wc) => wc.on('will-attach-webview', x => x.preventDefault()));
app.on('window-all-closed', () => app.quit());
app.on('before-quit', () => { quitting = true; if (host) host.stdin.end(); });

wanted = process.argv.map(invite).find(Boolean) || wanted;

/** @param c what main.js gives: { root, build, dir, loader, state, save, healthy, failed } */
exports.start = c => {
    ctx = c;
    EXE = path.join(c.root, 'pluginhost', WIN ? 'pluginhost.exe' : 'pluginhost');
    updates = new Updates(c);
    app.whenReady().then(() => {
        if (app.isPackaged) app.setAsDefaultProtocolClient('soupjam');
        return open();
    });
};
