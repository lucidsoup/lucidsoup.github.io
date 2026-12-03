(function () {
    'use strict';
    var API = 'https://api.github.com';
    var WF = 'xcode.yml';
    var $ = function (id) { return document.getElementById(id); };
    var FIELDS = ['repo', 'ref', 'path', 'scheme', 'platform', 'action', 'configuration', 'xcode'];
    var open = {};          // run id -> true when its detail is showing
    var timer = null;

    /* ---- storage. Wrapped: storage can throw, or come back empty. ---- */
    function get(store, k) { try { return window[store].getItem(k); } catch (e) { return null; } }
    function set(store, k, v) { try { v == null ? window[store].removeItem(k) : window[store].setItem(k, v); } catch (e) {} }

    function token() { return $('token').value.trim(); }
    function wrepo() { return $('wrepo').value.trim(); }

    function say(el, kind, text) {
        el.className = 'msg show ' + kind;
        el.textContent = text;
    }
    function hush(el) { el.className = 'msg'; el.textContent = ''; }

    function gh(path, opts) {
        opts = opts || {};
        var headers = {
            'Accept': 'application/vnd.github+json',
            'X-GitHub-Api-Version': '2022-11-28',
            'Authorization': 'Bearer ' + token()
        };
        if (opts.body) headers['Content-Type'] = 'application/json';
        return fetch(API + path, { method: opts.method || 'GET', headers: headers, body: opts.body ? JSON.stringify(opts.body) : undefined })
            .then(function (r) {
                if (r.status === 204) return null;
                return r.json().catch(function () { return null; }).then(function (j) {
                    if (!r.ok) {
                        var e = new Error((j && j.message) || ('HTTP ' + r.status));
                        e.status = r.status;
                        throw e;
                    }
                    return j;
                });
            });
    }

    function el(tag, cls, text) {
        var n = document.createElement(tag);
        if (cls) n.className = cls;
        if (text != null) n.textContent = text;
        return n;
    }
    function state(x) { return x.status === 'completed' ? (x.conclusion || 'neutral') : x.status; }
    function ago(iso) {
        var s = (Date.now() - new Date(iso).getTime()) / 1000;
        if (s < 60) return Math.round(s) + 's ago';
        if (s < 3600) return Math.round(s / 60) + 'm ago';
        if (s < 86400) return Math.round(s / 3600) + 'h ago';
        return Math.round(s / 86400) + 'd ago';
    }
    function dur(a, b) {
        if (!a) return '';
        var s = Math.max(0, ((b ? new Date(b) : new Date()) - new Date(a)) / 1000);
        return Math.floor(s / 60) + 'm ' + Math.round(s % 60) + 's';
    }
    function mb(n) { return (n / 1048576).toFixed(n > 10485760 ? 0 : 1) + ' MB'; }

    /* ---- connect ---- */
    function connect() {
        var m = $('connect-msg');
        hush(m);
        if (!token()) { say(m, 'err', 'Paste a token first.'); return; }
        if (!/^[\w.-]+\/[\w.-]+$/.test(wrepo())) { say(m, 'err', 'Workflow repo must be owner/name.'); return; }
        set('localStorage', 'xcb.wrepo', wrepo());
        set('localStorage', 'xcb.wref', $('wref').value.trim());
        if ($('remember').checked) { set('localStorage', 'xcb.token', token()); set('sessionStorage', 'xcb.token', null); }
        else { set('sessionStorage', 'xcb.token', token()); set('localStorage', 'xcb.token', null); }

        gh('/user').then(function (u) {
            $('who').innerHTML = '';
            $('who').append('as ', el('b', null, u.login));
            return gh('/repos/' + wrepo() + '/actions/workflows/' + WF);
        }).then(function () {
            say(m, 'ok', 'Connected. The Xcode workflow is in ' + wrepo() + '.');
            loadRepos();
            refresh();
        }).catch(function (e) {
            if (e.status === 401) say(m, 'err', 'GitHub refused the token. It is wrong or expired.');
            else if (e.status === 404) say(m, 'err', 'No ' + WF + ' in ' + wrepo() + ', or the token cannot see that repo. Copy .github/workflows/' + WF + ' into it, or give the token access.');
            else say(m, 'err', e.message);
        });
    }

    function loadRepos() {
        gh('/user/repos?per_page=100&sort=pushed').then(function (list) {
            var dl = $('repos');
            dl.innerHTML = '';
            (list || []).forEach(function (r) {
                var o = document.createElement('option');
                o.value = r.full_name;
                o.label = r.private ? 'private' : 'public';
                dl.appendChild(o);
            });
        }).catch(function () { /* the list is a convenience; typing still works */ });
    }

    /* ---- run ---- */
    function run() {
        var m = $('run-msg');
        hush(m);
        if (!token()) { say(m, 'err', 'Connect first.'); return; }
        var inputs = {};
        FIELDS.forEach(function (f) { inputs[f] = $(f).value.trim(); });
        if (!inputs.path) inputs.path = '.';
        if (!inputs.xcode) inputs.xcode = 'latest-stable';
        if (inputs.repo && !/^[\w.-]+\/[\w.-]+$/.test(inputs.repo)) { say(m, 'err', 'Source repo must be owner/name.'); return; }
        if (inputs.action === 'testflight' && inputs.platform === 'ios-simulator') {
            say(m, 'err', 'TestFlight needs iOS device or macOS, not the simulator.'); return;
        }
        set('localStorage', 'xcb.form', JSON.stringify(inputs));

        $('run').disabled = true;
        gh('/repos/' + wrepo() + '/actions/workflows/' + WF + '/dispatches', {
            method: 'POST',
            body: { ref: $('wref').value.trim() || 'main', inputs: inputs }
        }).then(function () {
            say(m, 'ok', 'Sent. A Mac picks it up in about 10 to 60 seconds.');
            setTimeout(refresh, 3000);
        }).catch(function (e) {
            say(m, 'err', e.status === 403
                ? 'The token cannot start workflows. Give it Actions: Read and write on ' + wrepo() + '.'
                : e.message);
        }).then(function () { $('run').disabled = false; });
    }

    /* ---- runs list ---- */
    function refresh() {
        if (!token()) return;
        gh('/repos/' + wrepo() + '/actions/workflows/' + WF + '/runs?per_page=15').then(function (j) {
            var ul = $('runs');
            ul.innerHTML = '';
            var runs = (j && j.workflow_runs) || [];
            if (!runs.length) ul.appendChild(el('li', 'empty', 'No runs yet. Start one on the left.'));
            var busy = false;
            runs.forEach(function (r) {
                if (r.status !== 'completed') busy = true;
                ul.appendChild(row(r));
                if (open[r.id]) detail(r);
            });
            schedule(busy ? 6000 : 30000);
        }).catch(function (e) {
            $('runs').innerHTML = '';
            $('runs').appendChild(el('li', 'empty', 'Could not load runs: ' + e.message));
            schedule(30000);
        });
    }
    function schedule(ms) {
        clearTimeout(timer);
        timer = setTimeout(function () { if (!document.hidden) refresh(); else schedule(ms); }, ms);
    }

    function row(r) {
        var li = el('li', 'run' + (open[r.id] ? ' open' : ''));
        li.id = 'run-' + r.id;
        var head = el('button', 'head');
        head.setAttribute('aria-expanded', open[r.id] ? 'true' : 'false');
        head.appendChild(el('span', 'orb ' + state(r)));
        var t = (r.display_title || r.name || '').replace(/^Xcode · /, '');
        head.appendChild(el('span', 'title', t));
        head.appendChild(el('span', 'meta', state(r).replace('_', ' ') + ' · ' + ago(r.created_at)));
        head.title = t;
        head.addEventListener('click', function () {
            open[r.id] = !open[r.id];
            li.classList.toggle('open', !!open[r.id]);
            head.setAttribute('aria-expanded', open[r.id] ? 'true' : 'false');
            if (open[r.id]) detail(r);
        });
        li.appendChild(head);
        li.appendChild(el('div', 'detail'));
        return li;
    }

    function detail(r) {
        var box = document.querySelector('#run-' + r.id + ' .detail');
        if (!box) return;
        var base = '/repos/' + wrepo() + '/actions/runs/' + r.id;
        Promise.all([gh(base + '/jobs'), gh(base + '/artifacts')]).then(function (res) {
            box.innerHTML = '';
            var jobs = (res[0] && res[0].jobs) || [];
            jobs.forEach(function (job) {
                box.appendChild(el('div', 'sub', 'Steps · ' + dur(job.started_at, job.completed_at)));
                var ul = el('ul', 'steps');
                (job.steps || []).forEach(function (s) {
                    if (s.conclusion === 'skipped') return;
                    var li = el('li');
                    li.appendChild(el('span', 'orb ' + state(s)));
                    li.appendChild(el('span', null, s.name));
                    li.appendChild(el('span', 'meta', dur(s.started_at, s.completed_at)));
                    ul.appendChild(li);
                });
                box.appendChild(ul);
            });

            var arts = (res[1] && res[1].artifacts) || [];
            if (arts.length) {
                box.appendChild(el('div', 'sub', 'Outputs'));
                var al = el('ul', 'arts');
                arts.forEach(function (a) {
                    var li = el('li');
                    if (a.expired) { li.appendChild(el('span', null, a.name + ' (expired)')); }
                    else {
                        var link = el('a', null, a.name + '.zip');
                        link.href = 'https://github.com/' + wrepo() + '/actions/runs/' + r.id + '/artifacts/' + a.id;
                        link.target = '_blank'; link.rel = 'noopener';
                        li.appendChild(link);
                        li.appendChild(el('span', 'size', mb(a.size_in_bytes)));
                    }
                    al.appendChild(li);
                });
                box.appendChild(al);
            }

            var acts = el('div', 'actions');
            var gl = el('a', null, 'Open on GitHub (logs, summary)');
            gl.href = r.html_url; gl.target = '_blank'; gl.rel = 'noopener';
            acts.appendChild(gl);
            if (r.status !== 'completed') {
                var c = el('button', 'ghost', 'Cancel');
                c.addEventListener('click', function () {
                    c.disabled = true;
                    gh(base + '/cancel', { method: 'POST' }).then(function () { setTimeout(refresh, 1500); })
                        .catch(function (e) { c.textContent = e.message; });
                });
                acts.appendChild(c);
            } else {
                var rr = el('button', 'ghost', 'Run again');
                rr.addEventListener('click', function () {
                    rr.disabled = true;
                    gh(base + '/rerun', { method: 'POST' }).then(function () { setTimeout(refresh, 2500); })
                        .catch(function (e) { rr.textContent = e.message; });
                });
                acts.appendChild(rr);
            }
            box.appendChild(acts);
        }).catch(function (e) {
            box.innerHTML = '';
            box.appendChild(el('div', 'empty', 'Could not load details: ' + e.message));
        });
    }

    /* ---- start ---- */
    var saved = get('sessionStorage', 'xcb.token') || get('localStorage', 'xcb.token');
    if (get('localStorage', 'xcb.token')) $('remember').checked = true;
    if (get('localStorage', 'xcb.wrepo')) $('wrepo').value = get('localStorage', 'xcb.wrepo');
    if (get('localStorage', 'xcb.wref')) $('wref').value = get('localStorage', 'xcb.wref');
    try {
        var form = JSON.parse(get('localStorage', 'xcb.form') || '{}');
        FIELDS.forEach(function (f) { if (form[f] != null && form[f] !== '') $(f).value = form[f]; });
    } catch (e) {}

    $('connect').addEventListener('click', connect);
    $('forget').addEventListener('click', function () {
        set('localStorage', 'xcb.token', null); set('sessionStorage', 'xcb.token', null);
        $('token').value = ''; $('who').textContent = ''; $('remember').checked = false;
        clearTimeout(timer);
        $('runs').innerHTML = '';
        $('runs').appendChild(el('li', 'empty', 'Connect to see runs.'));
        say($('connect-msg'), 'ok', 'Token removed from this device.');
    });
    $('run').addEventListener('click', run);
    $('refresh').addEventListener('click', refresh);
    document.addEventListener('visibilitychange', function () { if (!document.hidden && token()) refresh(); });

    if (saved) { $('token').value = saved; connect(); }
})();
