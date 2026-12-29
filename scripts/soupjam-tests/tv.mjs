// SoupTV: which links it plays, and the shape of the eye. node tv.mjs file:///…/soupjam
import assert from 'node:assert/strict';
const { tune, lids } = await import(process.argv[2] + '/tv.js?v=1');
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
console.log('\n' + pass + ' passed');
