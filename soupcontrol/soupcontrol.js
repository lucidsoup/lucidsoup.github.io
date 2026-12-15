(function () {
    'use strict';

    function wireCopyButtons() {
        document.querySelectorAll('.copy').forEach(function (btn) {
            btn.addEventListener('click', function () {
                var text = btn.getAttribute('data-copy') || '';
                if (!text) return;
                var original = btn.textContent;
                var finish = function (msg) {
                    btn.textContent = msg;
                    setTimeout(function () { btn.textContent = original; }, 1400);
                };
                if (navigator.clipboard && navigator.clipboard.writeText) {
                    navigator.clipboard.writeText(text).then(
                        function () { finish('Copied'); },
                        function () { finish('Select it'); }
                    );
                } else {
                    finish('Select it');
                }
            });
        });
    }

    function formatMB(bytes) {
        if (typeof bytes !== 'number' || !(bytes > 0)) return '—';
        return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
    }

    function formatDate(iso) {
        if (!iso) return '—';
        var d = new Date(iso);
        if (isNaN(d.getTime())) return iso;
        return d.toISOString().slice(0, 10);
    }

    function isSafeDownloadUrl(url) {
        try {
            var u = new URL(url);
            if (u.protocol !== 'https:') return false;
            var h = u.hostname.toLowerCase();
            return h === 'lucidsoup.github.io' ||
                   h === 'www.lucidsoup.com' ||
                   h === 'lucidsoup.com' ||
                   h === 'github.com' ||
                   h.endsWith('.githubusercontent.com');
        } catch (e) {
            return false;
        }
    }

    function loadManifest() {
        var verEl = document.getElementById('sc-version');
        var dateEl = document.getElementById('sc-date');
        var sizeEl = document.getElementById('sc-size');
        var dlEl = document.getElementById('sc-download');
        var notesEl = document.getElementById('sc-notes');
        var shaRow = document.getElementById('sc-sha-row');
        var shaEl = document.getElementById('sc-sha');
        var copySha = document.getElementById('sc-copy-sha');
        var statusEl = document.getElementById('sc-status');

        fetch('./latest.json?t=' + Date.now(), { cache: 'no-store' })
            .then(function (r) {
                if (!r.ok) throw new Error('HTTP ' + r.status);
                return r.json();
            })
            .then(function (m) {
                verEl.textContent = m.version ? ('v' + String(m.version).replace(/^v/i, '')) : '—';
                dateEl.textContent = formatDate(m.publishedAt);
                sizeEl.textContent = formatMB(m.sizeBytes);

                if (m.downloadUrl && isSafeDownloadUrl(m.downloadUrl)) {
                    dlEl.href = m.downloadUrl;
                    dlEl.setAttribute('aria-disabled', 'false');
                    dlEl.textContent = 'Download SoupControl ' + verEl.textContent + ' (.exe)';
                }

                if (m.notes) {
                    notesEl.textContent = m.notes;
                    notesEl.hidden = false;
                }

                if (m.sha256) {
                    shaEl.textContent = 'SHA-256: ' + m.sha256;
                    copySha.setAttribute('data-copy', m.sha256);
                    shaRow.hidden = false;
                }
            })
            .catch(function (err) {
                verEl.textContent = 'unavailable';
                statusEl.textContent = 'Could not load latest.json (' + err.message + ').';
                statusEl.hidden = false;
            });
    }

    wireCopyButtons();
    loadManifest();
})();
