/* The SoupJam app: the SoupJam page and its VST3 helper in one window.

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

const WIN = process.platform === 'win32', MAC = process.platform === 'darwin';
const HOME = 'https://www.lucidsoup.com/soupjam/';
// Songs and settings are kept per address, so the port stays the same every time.
const PORTS = [17877, 17878, 17879, 17880, 17881];
const ROOT = app.isPackaged ? path.join(process.resourcesPath, 'SoupJam') : path.join(__dirname, '..');
const EXE = path.join(ROOT, 'pluginhost', WIN ? 'pluginhost.exe' : 'pluginhost');
const TOKEN = crypto.randomBytes(24).toString('hex');

let win = null, host = null, port = 0, quitting = false, wanted = null;

if (process.env.SOUPJAM_DATA) app.setPath('userData', process.env.SOUPJAM_DATA);   // tests keep out of the real settings
app.setName('SoupJam');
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

if (!app.requestSingleInstanceLock()) app.exit(0);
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
        const want = e => { if (e.sender === w.webContents) e.reply('sources', { list, sound: WIN }); };
        ipcMain.on('picked', got);
        ipcMain.on('ready', want);
        w.on('closed', () => {
            ipcMain.off('picked', got);
            ipcMain.off('ready', want);
            done(answer && sources.some(s => s.id === answer.id) ? answer : null);
        });
        w.once('ready-to-show', () => w.show());
        w.loadFile('picker.html');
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
        toast('This computer does not let SoupJam see a screen or a window.');
        return none();
    }
    const a = await pickSource(sources);
    if (!a) return none();
    callback({ video: sources.find(s => s.id === a.id), ...(a.sound && request.audioRequested ? { audio: 'loopback' } : {}) });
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
            { label: 'Version ' + app.getVersion(), enabled: false },
        ] },
    ]);
}

async function start() {
    const s = session.defaultSession;
    s.setPermissionRequestHandler((wc, what, cb, d) => cb(ALLOWED.has(what) && mine(d.requestingUrl)));
    s.setPermissionCheckHandler((wc, what, origin) => ALLOWED.has(what) && mine(origin));
    s.setDisplayMediaRequestHandler((r, cb) => { onDisplayMedia(r, cb); });
    Menu.setApplicationMenu(menu());

    win = new BrowserWindow({
        width: 1400, height: 900, minWidth: 380, minHeight: 500, title: 'SoupJam', backgroundColor: '#15101d',
        icon: MAC ? undefined : path.join(__dirname, 'icon.png'), autoHideMenuBar: true,
        // The song keeps its time when the window is behind a DAW.
        webPreferences: { backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required' },
    });
    const wc = win.webContents;
    wc.setUserAgent(wc.getUserAgent() + ' SoupJamApp/' + app.getVersion());
    wc.setWindowOpenHandler(({ url }) => { outside(url); return { action: 'deny' }; });
    wc.on('will-navigate', e => { if (!mine(e.url)) { e.preventDefault(); outside(e.url); } });
    wc.on('will-redirect', e => { if (!mine(e.url)) e.preventDefault(); });
    win.on('closed', () => { win = null; });
    await win.loadFile('starting.html');
    const say = t => { if (win) wc.executeJavaScript(`document.querySelector('#say').textContent = ${JSON.stringify(t)}`).catch(() => {}); };

    let p = 0;
    for (const x of PORTS) if (await free(x)) { p = x; break; }
    try {
        if (!p) throw new Error('its ports are in use by another program');
        port = p;
        await startHost(say);
    } catch (e) {
        port = 0;
        dialog.showErrorBox('SoupJam could not start', String(e.message || e));
        app.quit();
        return;
    }
    if (win) win.loadURL(pageUrl(wanted || ''));
}

app.on('web-contents-created', (e, wc) => wc.on('will-attach-webview', x => x.preventDefault()));
app.on('window-all-closed', () => app.quit());
app.on('before-quit', () => { quitting = true; if (host) host.stdin.end(); });

wanted = process.argv.map(invite).find(Boolean) || wanted;
app.whenReady().then(() => {
    if (app.isPackaged) app.setAsDefaultProtocolClient('soupjam');
    return start();
});
