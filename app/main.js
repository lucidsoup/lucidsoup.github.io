/* The part of the SoupJam app that stays as it was installed.

   Everything else (shell.js, the page, the helper) is one folder, and exists twice at
   most: the one that came with the installer, and a newer one that update.js fetched
   into the user's data folder. This file picks the newest that works and starts it.

   An update that does not start is not tried for ever: when shell.js throws, says
   failed(), or never gets as far as healthy() in three starts, that build is marked
   bad and the installed one is used again. */
'use strict';
const { app } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const LOADER = 1;      // goes up when an update needs a newer installed part than this
const MAX_TRIES = 3;

if (process.env.SOUPJAM_DATA) app.setPath('userData', process.env.SOUPJAM_DATA);   // tests keep out of the real settings
app.setName('SoupJam');

if (!app.requestSingleInstanceLock()) app.exit(0);
else begin();

function begin() {
    const dir = path.join(app.getPath('userData'), 'updates'), file = path.join(dir, 'state.json');
    const read = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return {}; } };
    const buildOf = root => { const b = read(path.join(root, 'version.json')).build; return Number.isSafeInteger(b) && b > 0 ? b : 0; };
    const state = () => { const s = read(file); return { build: Number.isSafeInteger(s.build) ? s.build : 0, tries: s.tries | 0, bad: Array.isArray(s.bad) ? s.bad.filter(Number.isSafeInteger).slice(-20) : [] }; };
    const save = s => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(file + '.new', JSON.stringify(s)); fs.renameSync(file + '.new', file); };
    const markBad = b => { const s = state(); save({ build: 0, tries: 0, bad: [...s.bad, b] }); };

    const own = app.isPackaged ? path.join(process.resourcesPath, 'SoupJam') : path.join(__dirname, '..');
    const ownBuild = app.isPackaged ? buildOf(own) : 0;

    function run(root, build, updated) {
        require(path.join(root, 'app', 'shell.js')).start({
            root, build, dir, loader: LOADER, state, save,
            healthy() { if (updated && state().tries) save({ ...state(), tries: 0 }); },
            /** The update does not work: true when there is another one to go back to. */
            failed() { if (updated) markBad(build); return updated; },
        });
    }

    if (app.isPackaged) {
        try {
            const s = state(), root = path.join(dir, String(s.build));
            if (s.build > ownBuild && buildOf(root) === s.build) {
                if (s.tries >= MAX_TRIES) markBad(s.build);
                else {
                    save({ ...s, tries: s.tries + 1 });
                    try { return run(root, s.build, true); } catch (e) { console.error('SoupJam: update ' + s.build + ' does not start: ' + (e && e.stack || e)); markBad(s.build); }
                }
            }
        } catch (e) { console.error('SoupJam: ' + (e && e.message || e)); }
    }
    run(own, ownBuild, false);
}
