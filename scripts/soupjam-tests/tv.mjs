// SoupTV: which links it plays, and the shape of the eye. node tv.mjs file:///…/soupjam
import assert from 'node:assert/strict';
const { tune, lids, choose } = await import(process.argv[2] + '/tv.js?v=2');
const { cutter } = await import(process.argv[2] + '/feed.js?v=1');
let pass = 0; const ok = (c, m) => { assert.ok(c, m); pass++; console.log('  ok ' + m); };
const id = 'dQw4w9WgXcQ', yt = 'https://www.youtube-nocookie.com/embed/' + id + '?autoplay=1&playsinline=1';
ok(['https://www.youtube.com/watch?v=' + id + '&t=3', 'youtu.be/' + id, 'https://m.youtube.com/live/' + id + '?x=1', 'youtube.com/shorts/' + id].every(l => tune(l).url === yt), 'YouTube links of every kind');
ok(tune('https://youtube.com/watch?v=<script>') === null && tune('https://youtube.com/@someone') === null, 'but not a channel page or nonsense');
ok(tune('twitch.tv/some_one', 'www.lucidsoup.com').url === 'https://player.twitch.tv/?channel=some_one&parent=www.lucidsoup.com&autoplay=true' && /video=v123&/.test(tune('https://www.twitch.tv/videos/123').url), 'Twitch channels and videos');
ok(tune('https://a.example/live/x.m3u8?k=1').hls && tune('https://a.example/x.mp4').kind === 'video', 'live streams and files');
ok(['', 'hello', 'javascript:alert(1)', 'data:text/html,x', 'file:///C:/x.mp4', 'https://u:p@a.example/x.mp4', 'ftp://a.example/x'].every(l => tune(l) === null), 'nothing else');
ok(tune('https://youtube.com.evil.example/watch?v=' + id).kind === 'video', 'a look-alike address never gets a frame');
const pts = s => s.match(/[-\d.]+% [-\d.]+%/g).map(p => p.split(' ').map(parseFloat));
ok(pts(lids(0.02)).length === pts(lids(1)).length && pts(lids(1)).every(([x, y]) => x >= 0 && x <= 100 && y >= 0 && y <= 100), 'open and shut have the same points, so the lids can move');
ok(Math.max(...pts(lids(0.02)).map(p => p[1])) < 52 && Math.max(...pts(lids(1)).map(p => p[1])) > 98, 'shut is a slit, open is wide');
{
    const F = n => ({ id: 'spout:' + n, name: n }), me = { id: 'me' }, mia = { id: 'mia' };
    ok(choose('', [], [F('a'), F('SoupTV out')], 'x') === 'feed:spout:SoupTV out' && choose('', [me, mia], [F('a')], 'x') === 'share:mia' && choose('', [], [F('a')], '') === 'feed:spout:a' && choose('', [], [F('a'), F('b')], '') === '' && choose('', [], [F('PC (Remote Connection 1)')], '') === '', 'SoupTV finds itself by name, and never guesses between two');
    ok(choose('link', [mia], [F('souptv')], 'x') === 'link' && choose('feed:spout:gone', [mia], [], '') === 'share:mia', 'what was chosen stays, while it is there');
    const N = n => ({ id: 'ndi:' + n, name: n }), rc = N('PC (Remote Connection 1)');
    ok(choose('', [mia], [F('SoupFace'), rc, N('PC (SoupFace)')], 'x') === 'feed:spout:SoupFace' && choose('', [], [rc, N('PC (SoupFace)')], '') === 'feed:ndi:PC (SoupFace)', 'the SoupTV program is found under its first name too');
    ok(choose('', [], [F('Arena'), N('PC (Arena)')], '') === 'feed:spout:Arena' && choose('', [], [F('Arena'), N('PC (Other)')], '') === '', 'one program that sends both ways is one picture');
    const pic = (w, h, v) => { const b = new Uint8Array(16 + w * h * 4).fill(v), d = new DataView(b.buffer); d.setUint32(0, 0x31465653, true); d.setUint32(4, w, true); d.setUint32(8, h, true); return b; };
    const all = Buffer.concat([pic(3, 2, 7), pic(0, 0, 0), pic(2, 2, 9), pic(2, 2, 8)]);
    ok([1, 5, 17, 1000].every(n => { const got = [], c = cutter((w, h, px) => got.push(w + 'x' + h + ':' + px[0] + ':' + px.length)); for (let i = 0; i < all.length; i += n) c(new Uint8Array(all.subarray(i, i + n))); return got.join() === '3x2:7:24,2x2:9:16,2x2:8:16'; }), 'pictures come out whole, however they are cut up on the way');
    assert.throws(() => cutter(() => {})(new Uint8Array(16).fill(1))); ok(true, 'and nonsense is refused');
}
console.log('\n' + pass + ' passed');
