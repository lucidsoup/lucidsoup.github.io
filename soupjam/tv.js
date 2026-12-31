/* SoupTV: a little television that is an eye. The button slides it in, the lids open, and the
   pupil widens until only the stream is left. It shows a Spout or NDI picture (TouchDesigner,
   Resolume, OBS; through the helper on this computer), a screen that somebody shares in the room, or a link: YouTube, Twitch, a live stream (HLS) or a video file. "Pop out" moves the picture to
   a normal window; closing that window brings it back.

   A shared screen's sound already comes through the jam's mix, so it is mute here. */

import { openFeed } from './feed.js?v=1';

const KEY = 'soupjam.tv.v1';
/** What SoupTV shows when nobody picked anything: a link, or '' for none. */
export const CHANNEL = '';

/** A link -> { kind: 'frame' | 'video', url, name }, or null when it is not something to watch. */
export function tune(link, host = 'www.lucidsoup.com') {
    let u;
    try { u = new URL(/^[a-z]+:\/\//i.test(link.trim()) ? link.trim() : 'https://' + link.trim()); } catch (e) { return null; }
    if ((u.protocol !== 'https:' && u.protocol !== 'http:') || u.username || !u.hostname.includes('.')) return null;
    const site = u.hostname.replace(/^(www|m|music)\./, ''), parts = u.pathname.split('/').filter(Boolean);
    if (site === 'youtube.com' || site === 'youtu.be' || site === 'youtube-nocookie.com') {
        const id = site === 'youtu.be' ? parts[0] : u.searchParams.get('v') || (/^(live|shorts|embed)$/.test(parts[0]) ? parts[1] : '');
        return /^[\w-]{11}$/.test(id || '') ? { kind: 'frame', url: 'https://www.youtube-nocookie.com/embed/' + id + '?autoplay=1&playsinline=1', name: 'YouTube' } : null;
    }
    if (site === 'twitch.tv' || site === 'player.twitch.tv') {
        const video = parts[0] === 'videos' ? parts[1] : (u.searchParams.get('video') || '').replace(/^v/, ''), ch = u.searchParams.get('channel') || parts[0] || '';
        const what = /^\d+$/.test(video || '') ? 'video=v' + video : /^\w{2,30}$/.test(ch) && ch !== 'videos' ? 'channel=' + ch : '';
        return what ? { kind: 'frame', url: 'https://player.twitch.tv/?' + what + '&parent=' + encodeURIComponent(host) + '&autoplay=true', name: 'Twitch' } : null;
    }
    return { kind: 'video', url: u.href, hls: /\.m3u8$/i.test(u.pathname), name: u.hostname };
}

/** The outline of an eye that is open so far (0 to 1), as a CSS polygon: always as many points, so CSS can move between two. */
export function lids(open) {
    const n = 28, pts = [];
    for (let i = 0; i <= n; i++) { const x = i / n * 2 - 1; pts.push([x, -(1 - Math.abs(x) ** 2.3) * open * 0.98]); }
    for (let i = n; i >= 0; i--) { const x = i / n * 2 - 1; pts.push([x, (1 - Math.abs(x) ** 2.6) * open * 0.98]); }
    return 'polygon(' + pts.map(([x, y]) => (50 + x * 50).toFixed(2) + '% ' + (50 + y * 50).toFixed(2) + '%').join(', ') + ')';
}

/** Which channel is on when nobody chose: SoupTV by name, else a friend's screen, the link, the only picture there is, my own screen. */
export function choose(want, shares, feeds, link) {
    const all = [...feeds.map(f => 'feed:' + f.id), ...shares.map(s => 'share:' + s.id), ...(link ? ['link'] : [])];
    if (all.includes(want)) return want;
    // The SoupTV program still sends under its first name, SoupFace. Spout comes first in the list: it is quicker than NDI.
    const tv = feeds.find(f => /soup[ _-]?tv/i.test(f.name)) || feeds.find(f => /soup[ _-]?face/i.test(f.name)), friend = shares.find(s => s.id !== 'me');
    // NDI's own tools announce empty "Remote Connection"s, and a program that sends both ways is one picture: "PC (Name)" is Spout's "Name".
    const spout = feeds.filter(f => !f.id.startsWith('ndi:')), real = feeds.filter(f => !/\(Remote Connection \d+\)$/.test(f.name) && !(f.id.startsWith('ndi:') && spout.some(s => f.name.endsWith('(' + s.name + ')'))));
    return tv ? 'feed:' + tv.id : friend ? 'share:' + friend.id : link ? 'link' : real.length === 1 ? 'feed:' + real[0].id : shares.length ? 'share:' + shares[0].id : '';
}

/** h: { helper, inRoom(), onAir(), air(stream | null), shares() -> [{ id, name, stream }], toast(text) } */
export function bindTv(h) {
    const $ = id => document.getElementById(id), tv = $('tv'), eye = $('tv-eye'), screen = $('tv-screen'), pick = $('tv-pick');
    let set = {}, open = false, now = '', pop = null, media = null, timer = 0, sig = '', feeds = [], can = null, asked = -1e9, feed = null;
    const dead = new Map();                              // pictures that ended or never came -> when to try them again
    try { set = JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { /* nothing saved */ }
    set = { link: typeof set.link === 'string' ? set.link : CHANNEL, vol: set.vol >= 0 && set.vol <= 1 ? set.vol : 0.8, want: '' };
    const save = () => { try { localStorage.setItem(KEY, JSON.stringify({ link: set.link, vol: set.vol })); } catch (e) { /* full */ } };
    eye.style.setProperty('--shut', lids(0.02));
    eye.style.setProperty('--open', lids(1));
    const say = t => { $('tv-say').textContent = t; };

    const source = () => {
        const t = performance.now(), shares = h.shares(), key = choose(set.want, shares, feeds.filter(f => !(dead.get(f.id) > t)), set.link);
        if (key.startsWith('feed:')) {
            const id = key.slice(5), name = (feeds.find(f => f.id === id) || {}).name || '';
            if (!feed || feed.id !== id) tuneIn(id);
            return { key, name, feed: true, stream: feed.stream, wait: !feed.stream };
        }
        dropFeed();
        const got = shares.find(s => 'share:' + s.id === key);
        if (got) return { key, name: got.name, stream: got.stream };
        const link = key && tune(set.link, location.hostname);
        return link ? { key: 'link', ...link } : { key: '', name: '' };
    };

    // ---- Spout and NDI, through the helper ----
    function tuneIn(id) {
        dropFeed();
        const mine = feed = { id, stream: null, stop() {} };
        openFeed(h.helper, id, 1280).then(f => {
            if (feed !== mine) return f.stop();
            Object.assign(mine, { stream: f.stream, stop: f.stop });
            f.done.then(why => { if (feed === mine) lose(id, why || 'SoupTV: that picture ended.'); });
            refresh();
        }, e => { if (feed === mine) lose(id, set.want === 'feed:' + id ? 'SoupTV: ' + e.message : ''); });
    }
    /** Something else comes on. NDI lists a program that crashed for a while longer, so this one rests a bit. */
    function lose(id, why) {
        dropFeed();
        dead.set(id, performance.now() + 15000);
        if (why) h.toast(why);
        refresh();
    }
    function dropFeed() {
        if (!feed) return;
        const f = feed;
        feed = null;
        if (h.onAir()) h.air(null);
        f.stop();
    }
    async function look() {
        if (performance.now() - asked < 3000 || !h.helper.present) return;
        asked = performance.now();
        try {
            const p = await h.helper.pictures();
            can = p;
            const next = p ? p.sources : [];
            // NDI may miss a source for a moment: the one that plays stays in the list.
            if (feed && feed.stream && !next.some(f => f.id === feed.id)) next.push(...feeds.filter(f => f.id === feed.id));
            feeds = next;
        } catch (e) { /* the helper is away: the next look tells */ }
        asked = performance.now();
        refresh();
    }
    const where = () => (feeds.length > 1 ? 'More than one picture is on. Choose one from the list.' : can ? 'Start a Spout Out or NDI Out in TouchDesigner and it shows up here. Or paste a link.' : h.helper.present ? 'Paste a link, or share a screen in the room. Spout and NDI need the newest helper.' : 'Paste a link, or share a screen in the room. Spout and NDI work in the SoupJam app.');

    /** Puts the picture in the eye, or in the window that was popped out. */
    function show(src) {
        const doc = pop ? pop.document : document, to = pop ? doc.getElementById('tv-pop') : screen;
        clear();
        if (src.wait) src = { ...src, key: '' };
        screen.classList.toggle('empty', !src.key || !!pop);
        screen.dataset.say = pop ? 'Popped out' : src.key ? '' : src.wait ? 'Tuning in…' : 'Nothing on yet';
        if (pop) doc.title = src.key ? 'SoupTV · ' + src.name : 'SoupTV';
        if (pop) to.textContent = src.key ? '' : 'Nothing on yet';
        $('tv-vol').hidden = !src.key || !!src.stream || src.kind === 'frame';
        $('tv-pop-btn').textContent = pop ? 'Back into the eye' : 'Pop out';
        if (!src.key) { say(src.wait ? '' : where()); return; }
        say(src.feed ? 'Picture only: Spout and NDI bring no sound here.' : src.stream ? 'Its sound is in the jam’s mix.' : '');
        if (src.kind === 'frame') {
            media = doc.createElement('iframe');
            media.allow = 'autoplay; fullscreen; encrypted-media; picture-in-picture';
            media.allowFullscreen = true;
            media.referrerPolicy = 'strict-origin-when-cross-origin';
            media.title = 'SoupTV: ' + src.name;
            media.src = src.url;
        } else {
            media = doc.createElement('video');
            media.autoplay = media.playsInline = true;
            media.controls = !!pop && !src.stream;
            if (src.stream) { media.muted = true; media.srcObject = src.stream; }
            else {
                media.volume = set.vol;
                const mine = media;
                if (src.hls && !media.canPlayType('application/vnd.apple.mpegurl')) say('This browser cannot play live streams of this kind (HLS). Use the SoupJam app, Chrome or Safari.');
                media.addEventListener('error', () => { if (media === mine) say('This stream does not play. Is it on, and is the link right?'); });
                media.addEventListener('playing', () => { if (media === mine) say(''); });
                media.src = src.url;
            }
            const p = media.play();
            if (p && p.catch) p.catch(e => { if (e && e.name === 'NotAllowedError') say('Click the eye to start.'); });
        }
        to.prepend(media);
    }
    function clear() {
        if (!media) return;
        if (media.tagName === 'VIDEO' || media.tagName === 'video') { media.pause(); media.srcObject = null; media.removeAttribute('src'); }
        media.remove();
        media = null;
    }

    function refresh() {
        if (pop && pop.closed) { pop = null; now = '?'; if (!open) toggle(true); }
        if (!open && !pop) { if (feed && !h.onAir()) dropFeed(); return; }
        look();
        const all = h.shares(), src = source(), list = [...feeds.map(f => ['feed:' + f.id, (f.id.startsWith('ndi:') ? 'NDI · ' : 'Spout · ') + f.name]), ...all.map(s => ['share:' + s.id, s.name]), ...(set.link ? [['link', 'My link']] : [])], next = JSON.stringify(list);
        if (next !== sig) {
            sig = next;
            pick.textContent = '';
            for (const [v, t] of list) pick.append(new Option(t, v));
            pick.hidden = list.length < 2;
        }
        if (document.activeElement !== pick) pick.value = src.key;
        const air = $('tv-air'), on = h.onAir();
        air.hidden = !src.feed || !src.stream || !h.inRoom();
        air.setAttribute('aria-pressed', String(on));
        air.textContent = on ? 'Stop showing' : 'Show the room';
        const key = src.key + can?.ndi + (src.url || '') + (src.stream ? src.stream.id : '');
        if (key === now) return;
        // Another channel: the eye blinks.
        const first = now === '';
        now = key;
        if (first || pop) return show(src);
        eye.classList.remove('open');
        clearTimeout(timer);
        timer = setTimeout(() => { show(source()); if (open) eye.classList.add('open'); }, 260);
    }

    function toggle(on) {
        open = on;
        $('tv-btn').setAttribute('aria-pressed', String(on));
        clearTimeout(timer);
        if (on) {
            tv.hidden = false;
            now = '';
            refresh();
            void tv.offsetWidth;                         // so that it slides from outside
            tv.classList.add('in');
            timer = setTimeout(() => eye.classList.add('open'), 420);
        } else {
            eye.classList.remove('open');
            timer = setTimeout(() => {
                tv.classList.remove('in');
                timer = setTimeout(() => { tv.hidden = true; if (!pop) clear(); }, 480);
            }, 420);
        }
    }

    async function popOut() {
        if (pop) { const w = pop; pop = null; clear(); w.close(); now = ''; refresh(); return; }
        const w = window.open('tv.html', 'souptv', 'popup,width=960,height=580');
        if (!w) { h.toast('The browser blocked the window. Allow pop-ups for this site, then push Pop out again.'); return; }
        for (let i = 0; i < 100 && !w.closed; i++) {
            try { if (w.location.pathname.endsWith('tv.html') && w.document.readyState === 'complete') break; } catch (e) { /* on its way */ }
            await new Promise(r => setTimeout(r, 50));
        }
        try { if (w.closed || !w.document.getElementById('tv-pop')) throw 0; } catch (e) { h.toast('The window did not open.'); return; }
        pop = w;
        now = '';
        refresh();
    }

    $('tv-btn').addEventListener('click', () => toggle(!open));
    $('tv-close').addEventListener('click', () => { toggle(false); $('tv-btn').focus(); });
    $('tv-big').addEventListener('click', () => { const b = tv.classList.toggle('big'); $('tv-big').textContent = b ? 'Smaller' : 'Bigger'; tv.style.left = tv.style.top = ''; });
    $('tv-pop-btn').addEventListener('click', popOut);
    $('tv-air').addEventListener('click', () => { h.air(h.onAir() ? null : feed && feed.stream); refresh(); });
    eye.addEventListener('click', () => { if (media && media.tagName === 'VIDEO' && media.paused) media.play().then(() => say(''), () => {}); });
    pick.addEventListener('change', () => { set.want = pick.value; dead.delete(pick.value.slice(5)); pick.blur(); refresh(); });
    $('tv-vol').addEventListener('input', e => { set.vol = +e.target.value; if (media && media.tagName === 'VIDEO') media.volume = set.vol; save(); });
    $('tv-vol').value = set.vol;
    $('tv-link').value = set.link;
    $('tv-form').addEventListener('submit', e => {
        e.preventDefault();
        const v = $('tv-link').value.trim();
        if (v && !tune(v, location.hostname)) { say('That link is not something SoupTV can play. YouTube, Twitch, .m3u8 and video files work.'); return; }
        set.link = v; set.want = v ? 'link' : '';
        save();
        refresh();
    });
    // The bar on top moves it.
    let grab = null;
    $('tv-top').addEventListener('pointerdown', e => {
        if (e.target.closest('button, select, input') || e.button) return;
        const r = tv.getBoundingClientRect();
        grab = { id: e.pointerId, x: e.clientX - r.left, y: e.clientY - r.top };
        $('tv-top').setPointerCapture(e.pointerId);
        tv.classList.add('moved');
    });
    $('tv-top').addEventListener('pointermove', e => {
        if (!grab || grab.id !== e.pointerId) return;
        tv.style.left = Math.max(0, Math.min(innerWidth - tv.offsetWidth, e.clientX - grab.x)) + 'px';
        tv.style.top = Math.max(0, Math.min(innerHeight - 60, e.clientY - grab.y)) + 'px';
    });
    for (const ev of ['pointerup', 'pointercancel']) $('tv-top').addEventListener(ev, () => { grab = null; tv.classList.remove('moved'); });
    addEventListener('pagehide', () => { if (pop) pop.close(); if (feed) feed.stop(); });
    return { refresh };
}
