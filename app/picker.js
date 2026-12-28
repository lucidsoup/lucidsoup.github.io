const $ = s => document.querySelector(s);
let id = null;
const go = () => { if (id) window.picker.pick(id, $('#sound').checked && !$('#snd').hidden); };
window.picker.ready(({ list, sound }) => {
    $('#snd').hidden = !sound;
    for (const s of list) {
        const b = document.createElement('button'), i = document.createElement('img'), t = document.createElement('span');
        b.type = 'button'; b.className = 'src'; b.setAttribute('aria-pressed', 'false');
        i.alt = ''; if (s.picture) i.src = s.picture;
        t.textContent = s.name; b.title = s.name;
        b.append(i, t);
        b.addEventListener('click', () => {
            id = s.id;
            for (const x of document.querySelectorAll('.src')) x.setAttribute('aria-pressed', String(x === b));
            $('#go').disabled = false;
        });
        b.addEventListener('dblclick', go);
        $(s.screen ? '#screens' : '#windows').append(b);
    }
    $('#wh').hidden = !list.some(s => !s.screen);
});
$('#go').addEventListener('click', go);
$('#no').addEventListener('click', () => window.picker.pick(null));
addEventListener('keydown', e => { if (e.key === 'Escape') window.picker.pick(null); });
