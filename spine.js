/* ===========================================================================
   spine.js — the living backdrop of the LucidSoup site.

   WHAT IT DOES
   Chrome spines writhe behind every page. Each spine is a chain of
   vertebrae on a spinal cord. Each frame goes into a video-feedback loop:
   the last frame is zoomed, turned, warped and shifted in hue, then the
   spines are drawn on top. The trails melt into each other, so the picture
   is fluid and has no seams.

   HOW YOU CAN AFFECT IT
   - Pointer: the feedback swirls around the pointer.
   - Tap or click: a ripple goes out from that point.
   - Scroll: the spines and their trails move with the page.
   - Other scripts can send a ripple:
       window.dispatchEvent(new CustomEvent('lucid:pulse', {detail:{x, y}}))
     x and y are CSS pixels in the viewport.

   SEAMLESS PAGE CHANGES
   The animation clock is kept in sessionStorage. The next page continues
   from the same moment, so the spines do not jump between pages.

   SAFETY AND PRIVACY
   - The script sends no request and stores only the clock value, in
     sessionStorage of this site. It reads no data about the visitor.
   - It does not run in a frame, on a page with data-lucid-no-broth on
     <body>, or when WebGL is not available. Then the static backdrop in
     chroma.css stays.
   - With "reduce motion" on, it draws one still frame and stops.
   - It stops when the tab is hidden. It lowers its resolution when the
     device is slow.
   =========================================================================== */
(function () {
    'use strict';
    if (window.top !== window) return;
    var body = document.body;
    if (!body || body.hasAttribute('data-lucid-no-broth')) return;

    var canvas = document.createElement('canvas');
    canvas.id = 'lucid-spine';
    canvas.setAttribute('aria-hidden', 'true');
    var gl;
    try {
        gl = canvas.getContext('webgl', { alpha: false, antialias: false, depth: false, stencil: false,
                                          premultipliedAlpha: false, preserveDrawingBuffer: false,
                                          powerPreference: 'low-power' });
    } catch (e) { gl = null; }
    if (!gl) return;

    var VS = 'attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}';

    var FS_STEP = [
        'precision highp float;',
        'uniform sampler2D uPrev;',
        'uniform vec2 uRes;',
        'uniform float uTime;',
        'uniform float uScroll;',     // scroll in viewport heights
        'uniform float uScrollD;',    // scroll change this frame, viewport heights
        'uniform vec3 uPtr;',         // pointer xy (aspect space), z = strength
        'uniform vec4 uPulse;',       // xy, age in s, strength
        'uniform vec4 uS[4];',        // spine origin xy, angle, size
        'uniform vec4 uP[4];',        // amp, freq, speed, brightness
        'uniform float uFirst;',
        'const float TAU = 6.2831853;',
        'float sst(float a, float b, float x){ float t = clamp((x - a) / (b - a), 0.0, 1.0); return t*t*(3.0 - 2.0*t); }',
        'vec3 pal(float h){',
        '  vec3 v = vec3(0.541,0.361,0.965), t = vec3(0.180,0.769,0.714),',
        '       m = vec3(0.910,0.263,0.576), f = vec3(0.494,0.910,0.867);',
        '  h = fract(h) * 4.0;',
        '  if (h < 1.0) return mix(v, t, sst(0.,1.,h));',
        '  if (h < 2.0) return mix(t, f, sst(1.,2.,h));',
        '  if (h < 3.0) return mix(f, m, sst(2.,3.,h));',
        '  return mix(m, v, sst(3.,4.,h));',
        '}',
        'vec3 hue(vec3 c, float a){',
        '  const mat3 toY = mat3(0.299,0.596,0.211, 0.587,-0.274,-0.523, 0.114,-0.322,0.312);',
        '  const mat3 toR = mat3(1.0,1.0,1.0, 0.956,-0.272,-1.106, 0.621,-0.647,1.703);',
        '  vec3 y = toY * c; float cs = cos(a), sn = sin(a);',
        '  y.yz = vec2(y.y*cs - y.z*sn, y.y*sn + y.z*cs);',
        '  return toR * y;',
        '}',
        'float seg(vec2 p, vec2 a, vec2 b){ vec2 pa=p-a, ba=b-a; float h=clamp(dot(pa,ba)/dot(ba,ba),0.,1.); return length(pa-ba*h); }',
        'float rbox(vec2 p, vec2 b, float r){ vec2 q=abs(p)-b+r; return length(max(q,0.))+min(max(q.x,q.y),0.)-r; }',
        'void spinePos(int i, vec4 S, vec4 P, float s, out vec2 pos, out vec2 tan){',
        '  vec2 d = vec2(cos(S.z), sin(S.z)), n = vec2(-d.y, d.x);',
        '  float fi = float(i);',
        '  float a1 = s*P.y + uTime*P.z + fi*1.7, a2 = s*P.y*2.3 - uTime*P.z*1.6 + fi;',
        '  float o = P.x*(sin(a1) + 0.45*sin(a2));',
        '  float od = P.x*(P.y*cos(a1) + 0.45*P.y*2.3*cos(a2));',
        '  pos = S.xy + d*s + n*o;',
        '  tan = normalize(d + n*od);',
        '}',
        'void main(){',
        '  vec2 uv = gl_FragCoord.xy / uRes;',
        '  float asp = uRes.x / uRes.y;',
        '  vec2 p = (gl_FragCoord.xy - 0.5*uRes) / uRes.y;',
        // ----- feedback: where does this pixel come from in the last frame?
        '  vec2 c = p;',
        '  float ang = 0.0032 + 0.0026*sin(uTime*0.11);',
        '  c = mat2(cos(ang), -sin(ang), sin(ang), cos(ang)) * c;',
        '  c *= 0.9935;',
        '  c += 0.0021*vec2(sin(c.y*7.0 + uTime*0.7), cos(c.x*6.0 - uTime*0.55));',
        '  vec2 pd = c - uPtr.xy; float pf = exp(-dot(pd,pd)*22.0)*uPtr.z;',
        '  c += vec2(-pd.y, pd.x)*0.06*pf + pd*0.012*pf;',
        '  vec2 rd = c - uPulse.xy; float rl = length(rd) + 1e-4;',
        '  float wave = sin(rl*70.0 - uPulse.z*14.0) * exp(-uPulse.z*2.2) * exp(-rl*3.0) * uPulse.w;',
        '  c += rd/rl * wave * 0.014;',
        '  c.y -= uScrollD * 0.35;',
        '  vec2 puv = vec2(c.x/asp, c.y) + 0.5;',
        '  vec3 prev = texture2D(uPrev, puv).rgb * (1.0 - uFirst);',
        '  float edge = sst(0.0, 0.02, puv.x)*sst(1.0, 0.98, puv.x)*sst(0.0, 0.02, puv.y)*sst(1.0, 0.98, puv.y);',
        '  prev = max(hue(prev, 0.022), 0.0) * 0.958 * edge;',
        // ----- spines
        '  vec3 col = prev; vec3 glow = vec3(0.0);',
        '  float px = 1.6 / uRes.y;',
        '  for (int i = 0; i < 4; i++){',
        '    vec4 S = uS[i]; vec4 P = uP[i];',
        '    if (P.w <= 0.0) continue;',
        '    S.y += uScroll * 0.28 * S.w;',
        '    vec2 d = vec2(cos(S.z), sin(S.z));',
        '    float s0 = dot(p - S.xy, d);',
        '    float ds = 0.074 * S.w;',
        '    float ph = fract(uTime * 0.045 * (1.0 + float(i)*0.3));',
        '    float base = floor(s0/ds - ph);',
        '    vec2 lastP = vec2(0.0); bool has = false;',
        '    for (int k = -2; k <= 3; k++){',
        '      float sj = (base + float(k) + ph) * ds;',
        '      vec2 Pp, T; spinePos(i, S, P, sj, Pp, T);',
        '      vec2 N = vec2(-T.y, T.x);',
        '      if (has){',
        '        float dc = seg(p, lastP, Pp) - 0.0065*S.w;',
        '        float mc = sst(px, -px, dc);',
        '        vec3 cc = pal(sj*1.3 + uTime*0.05 + float(i)*0.25) * (0.35 + 0.65*sst(0.0065*S.w, 0.0, abs(dc + 0.003*S.w)));',
        '        col = mix(col, cc * P.w, mc);',
        '      }',
        '      lastP = Pp; has = true;',
        '      if (k == 3) break;',
        '      vec2 q = vec2(dot(p - Pp, T), dot(p - Pp, N)) / S.w;',
        '      float dv = rbox(q, vec2(0.018, 0.027), 0.009);',
        '      vec2 qa = vec2(q.x, abs(q.y));',
        '      float wiggle = 0.012*sin(uTime*1.3 + sj*9.0);',
        '      dv = min(dv, seg(qa, vec2(0.002, 0.018), vec2(-0.026 + wiggle, 0.078)) - 0.0068);',
        '      dv = min(dv, seg(qa, vec2(-0.026 + wiggle, 0.078), vec2(-0.044 + wiggle, 0.094)) - 0.0045);',
        '      dv = min(dv, seg(q, vec2(0.0, 0.0), vec2(0.03, 0.0)) - 0.005);',
        '      dv = max(dv, -(length(q - vec2(-0.002, 0.0)) - 0.0075));',
        '      dv *= S.w;',
        '      float m = sst(px, -px, dv);',
        '      float rim = sst(0.006*S.w, 0.0, abs(dv + 0.0022*S.w));',
        '      float hh = sj*2.1 + q.y*7.0 + uTime*0.06 + float(i)*0.3;',
        '      vec3 metal = pal(hh);',
        '      float body = 0.22 + 0.5*clamp(-dv/(0.016*S.w), 0.0, 1.0);',
        '      vec3 vc = mix(metal*body, mix(metal, vec3(1.0), 0.35)*1.15, rim);',
        '      col = mix(col, vc * P.w, m);',
        '      glow += pal(hh + 0.25) * exp(-max(dv, 0.0) / (0.012*S.w)) * 0.05 * P.w;',
        '    }',
        '  }',
        '  col += glow;',
        '  gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);',
        '}'
    ].join('\n');

    var FS_SHOW = [
        'precision mediump float;',
        'uniform sampler2D uTex; uniform vec2 uRes;',
        'float sst(float a, float b, float x){ float t = clamp((x - a) / (b - a), 0.0, 1.0); return t*t*(3.0 - 2.0*t); }',
        'void main(){',
        '  vec2 uv = gl_FragCoord.xy / uRes;',
        '  vec3 c = texture2D(uTex, uv).rgb;',
        '  vec3 ground = vec3(0.137, 0.098, 0.176);',   // #23192D
        '  float v = sst(1.15, 0.25, length(uv - 0.5));',
        '  float side = mix(0.5, 1.0, sst(0.12, 0.42, abs(uv.x - 0.5)));',   // calmer behind the reading column
        '  gl_FragColor = vec4(ground + c * 0.78 * side * (0.6 + 0.4*v), 1.0);',
        '}'
    ].join('\n');

    function sh(type, src) {
        var s = gl.createShader(type);
        gl.shaderSource(s, src); gl.compileShader(s);
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) { throw new Error(gl.getShaderInfoLog(s)); }
        return s;
    }
    function prog(fs) {
        var p = gl.createProgram();
        gl.attachShader(p, sh(gl.VERTEX_SHADER, VS));
        gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs));
        gl.bindAttribLocation(p, 0, 'a');
        gl.linkProgram(p);
        if (!gl.getProgramParameter(p, gl.LINK_STATUS)) { throw new Error(gl.getProgramInfoLog(p)); }
        var u = {}, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
        for (var i = 0; i < n; i++) {
            var full = gl.getActiveUniform(p, i).name;
            u[full.replace(/\[0\]$/, '')] = gl.getUniformLocation(p, full);
        }
        return { p: p, u: u };
    }

    var step, show, buf, fbo = [], tex = [], W = 0, H = 0, ready = false;

    function target(w, h) {
        var t = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, t);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        var f = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, f);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
        return { t: t, f: f };
    }

    function init() {
        try {
            step = prog(FS_STEP);
            show = prog(FS_SHOW);
        } catch (e) {
            return false;   // the static backdrop stays
        }
        buf = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, buf);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
        W = H = 0;
        ready = true;
        return true;
    }

    /* ---- size ------------------------------------------------------------ */
    var scale = Math.min(window.devicePixelRatio || 1, 1.5) * 0.6;
    var first = 1;
    function resize() {
        var cw = Math.max(1, window.innerWidth), ch = Math.max(1, window.innerHeight);
        var w = Math.max(64, Math.round(cw * scale)), h = Math.max(64, Math.round(ch * scale));
        if (w === W && h === H) return;
        W = w; H = h;
        canvas.width = w; canvas.height = h;
        for (var i = 0; i < 2; i++) {
            if (fbo[i]) { gl.deleteTexture(fbo[i].t); gl.deleteFramebuffer(fbo[i].f); }
            fbo[i] = target(w, h);
        }
        first = 1;
    }

    /* ---- spine layout (aspect space: y from -0.5 to 0.5) ----------------- */
    function layout() {
        var a = window.innerWidth / Math.max(1, window.innerHeight);
        var narrow = a < 0.9;
        var ex = 0.5 * a - (narrow ? 0.05 : 0.11);
        return {
            S: new Float32Array([-ex, 0, Math.PI / 2 + 0.12, narrow ? 0.78 : 1.0,
                 ex, 0, Math.PI / 2 - 0.09, narrow ? 0.78 : 1.0,
                 0, 0.05, 0.42, narrow ? 0.62 : 0.78,
                 0.1 * a, -0.1, -0.62, narrow ? 0.5 : 0.62]),
            P: new Float32Array([0.045, 3.1, 0.55, 1.0,
                0.05, 2.7, 0.62, 1.0,
                0.085, 2.2, 0.42, 0.5,
                0.07, 3.6, 0.5, 0.38])
        };
    }
    var L = layout();

    /* ---- input ----------------------------------------------------------- */
    var ptr = [0, 0, 0], ptrTarget = 0, pulse = [0, 0, 99, 0];
    function toAspect(x, y) {
        var h = Math.max(1, window.innerHeight);
        return [(x - window.innerWidth / 2) / h, (h / 2 - y) / h];
    }
    window.addEventListener('pointermove', function (e) {
        var q = toAspect(e.clientX, e.clientY);
        ptr[0] = q[0]; ptr[1] = q[1]; ptrTarget = 1;
    }, { passive: true });
    function ripple(x, y) {
        var q = toAspect(x, y);
        pulse[0] = q[0]; pulse[1] = q[1]; pulse[2] = 0; pulse[3] = 1;
    }
    window.addEventListener('pointerdown', function (e) { ripple(e.clientX, e.clientY); }, { passive: true });
    window.addEventListener('lucid:pulse', function (e) {
        var d = e.detail || {};
        if (typeof d.x === 'number' && typeof d.y === 'number') ripple(d.x, d.y);
    });

    var lastScroll = window.scrollY || 0, scrollD = 0;
    window.addEventListener('scroll', function () {
        var y = window.scrollY || 0;
        scrollD += (y - lastScroll) / Math.max(1, window.innerHeight);
        lastScroll = y;
    }, { passive: true });

    /* ---- clock that carries over between pages --------------------------- */
    var KEY = 'lucid-spine-clock';
    var clock = 0;
    try { clock = parseFloat(sessionStorage.getItem(KEY)) || 0; } catch (e) { clock = 0; }
    if (!(clock > 0 && clock < 1e6)) clock = 40 + Math.random() * 200;
    function saveClock() { try { sessionStorage.setItem(KEY, clock.toFixed(3)); } catch (e) { /* storage off */ } }
    window.addEventListener('pagehide', saveClock);

    /* ---- frame ----------------------------------------------------------- */
    var cur = 0;
    function frame(dt) {
        clock += dt;
        ptr[2] += (ptrTarget - ptr[2]) * Math.min(1, dt * 3);
        ptrTarget = Math.max(0, ptrTarget - dt * 0.6);
        pulse[2] += dt;
        var nxt = 1 - cur;
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo[nxt].f);
        gl.viewport(0, 0, W, H);
        gl.useProgram(step.p);
        var u = step.u;
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, fbo[cur].t);
        gl.uniform1i(u.uPrev, 0);
        gl.uniform2f(u.uRes, W, H);
        gl.uniform1f(u.uTime, clock);
        gl.uniform1f(u.uScroll, (window.scrollY || 0) / Math.max(1, window.innerHeight));
        gl.uniform1f(u.uScrollD, scrollD); scrollD = 0;
        gl.uniform3f(u.uPtr, ptr[0], ptr[1], ptr[2]);
        gl.uniform4f(u.uPulse, pulse[0], pulse[1], pulse[2], pulse[3]);
        gl.uniform4fv(u.uS, L.S);
        gl.uniform4fv(u.uP, L.P);
        gl.uniform1f(u.uFirst, first);
        first = 0;
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        cur = nxt;
    }
    function present() {
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(0, 0, W, H);
        gl.useProgram(show.p);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, fbo[cur].t);
        gl.uniform1i(show.u.uTex, 0);
        gl.uniform2f(show.u.uRes, W, H);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    function warm(n) {   // fill the trails before the first frame shows
        for (var i = 0; i < n; i++) frame(1 / 60);
    }

    /* ---- loop with resolution that follows the device -------------------- */
    var reduce = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };
    var raf = 0, last = 0, slow = 0, fast = 0;
    function tick(now) {
        raf = 0;
        if (document.hidden || reduce.matches) return;
        var dt = last ? Math.min(0.05, (now - last) / 1000) : 1 / 60;
        last = now;
        if (dt > 0.026) { slow++; fast = 0; } else if (dt < 0.0175) { fast++; slow = 0; }
        if (slow > 40 && scale > 0.28) { scale *= 0.8; slow = 0; resize(); warm(20); }
        else if (fast > 240 && scale < Math.min(window.devicePixelRatio || 1, 1.5) * 0.6) { scale = Math.min(scale * 1.15, 0.9); fast = 0; resize(); warm(20); }
        frame(dt);
        present();
        raf = requestAnimationFrame(tick);
    }
    function start() {
        if (!ready) return;
        resize();
        L = layout();
        if (reduce.matches) { warm(90); present(); return; }
        if (!raf) { last = 0; raf = requestAnimationFrame(tick); }
    }
    function stop() { if (raf) cancelAnimationFrame(raf); raf = 0; saveClock(); }

    if (!init()) return;
    body.insertBefore(canvas, body.firstChild);
    document.documentElement.classList.add('lucid-spine-on');
    resize();
    warm(70);
    present();
    start();

    window.addEventListener('resize', function () { L = layout(); resize(); warm(10); present(); }, { passive: true });
    document.addEventListener('visibilitychange', function () { if (document.hidden) stop(); else start(); });
    if (reduce.addEventListener) reduce.addEventListener('change', function () { stop(); start(); });

    canvas.addEventListener('webglcontextlost', function (e) {
        e.preventDefault(); stop(); ready = false; fbo = [];
        document.documentElement.classList.remove('lucid-spine-on');
    });
    canvas.addEventListener('webglcontextrestored', function () {
        if (init()) { document.documentElement.classList.add('lucid-spine-on'); resize(); warm(40); present(); start(); }
    });
})();
