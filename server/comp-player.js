// Comp player: draws a composition (a stack of image, video, text and canvas
// layers with blend modes, parallax and periodic motion) into a stage element.
// Used by comp renders, the Comp app preview and Lab exports, so all three
// show the same frame for the same time. Plain browser JS, no imports.
//
// comp: { width, height, duration, background, camera?, grain?, vignette?, layers[] }
// layer: { id, name, kind: "image"|"video"|"text"|"canvas"|"color", src?, text?, code?,
//          x, y, w, h, opacity?, blend?, depth?, visible?, filter?, mask?, style?, motion? }
// motion: { drift?: {x, y, period}, sway?: {deg, period, origin}, pulse?: {min, max, period},
//           scale?: {amount, period} }   (all periodic, so any t gives one frame)
(function () {
  const TAU = Math.PI * 2;
  const wave = (t, period, phase = 0) => (period > 0 ? Math.sin((t / period) * TAU + phase) : 0);
  const ease = (x) => 0.5 - 0.5 * Math.cos(Math.PI * x);
  function grainTiles(n) {
    const out = [];
    for (let k = 0; k < n; k++) {
      const c = document.createElement("canvas");
      c.width = c.height = 256;
      const g = c.getContext("2d"), im = g.createImageData(256, 256);
      let s = 1234 + k * 977;
      const r = () => ((s = (s * 16807) % 2147483647) / 2147483647);
      for (let i = 0; i < im.data.length; i += 4) {
        const v = 128 + (r() + r() + r() - 1.5) * 120;
        im.data[i] = im.data[i + 1] = im.data[i + 2] = v;
        im.data[i + 3] = 255;
      }
      g.putImageData(im, 0, 0);
      out.push(`url(${c.toDataURL()})`);
    }
    return out;
  }
  // ---------- warp: an image drawn on a WebGL grid moved by a looping wave ----------
  // motion.warp {amp px, period s, waves, angle deg, pin top|bottom|left|right|none, shade 0-1, grid}
  // Like cloth in a breeze: the pinned edge stays put, the far edge moves most, and
  // folds catch light. Every term is periodic in t/period, so it loops seamlessly.
  const WARP_VS = `#version 300 es
in vec2 st;
uniform vec2 box; uniform vec2 can; uniform float m, t, amp, waves, ang, shade, pin, per;
out vec2 vst; out float vshade;
const float TAU = 6.2831853;
void main(){
  vec2 d = vec2(cos(ang), sin(ang)), n = vec2(-d.y, d.x);
  float s = dot(st, d);
  float w = pin < .5 ? st.y : pin < 1.5 ? 1. - st.y : pin < 2.5 ? st.x : pin < 3.5 ? 1. - st.x : 1.;
  w = w * w * (3. - 2. * w) * .85 + w * .15;
  float p = TAU * (waves * s - t / per), q = TAU * (waves * 1.7 * s + .31 - 2. * t / per);
  vec2 off = n * amp * w * (.75 * sin(p) + .25 * sin(q)) + d * amp * .25 * w * cos(p);
  vec2 pos = vec2(m) + st * box + off;
  gl_Position = vec4(pos / can * 2. - 1., 0., 1.); gl_Position.y = -gl_Position.y;
  vst = st; vshade = 1. + shade * w * .5 * cos(p);
}`;
  const WARP_FS = `#version 300 es
precision highp float;
uniform sampler2D img; in vec2 vst; in float vshade; out vec4 o;
void main(){ vec4 c = texture(img, vst); o = vec4(min(c.rgb * vshade, vec3(c.a)), c.a); }`;
  const PINS = { top: 0, bottom: 1, left: 2, right: 3, none: 4 };
  function warpSpec(L) {
    const w = (L.motion && L.motion.warp) || {};
    return { amp: w.amp ?? 20, period: w.period > 0 ? w.period : 8, waves: w.waves ?? 1.5, angle: w.angle ?? 0, pin: PINS[w.pin] ?? 0, shade: w.shade ?? 0.25, grid: Math.max(4, Math.min(96, w.grid ?? 40)) };
  }
  /** Sets up WebGL on canvas el for image src. Returns {ready, margin(), draw(t), dispose()} or null without WebGL2. */
  function makeWarp(el, src, L) {
    const gl = el.getContext("webgl2", { premultipliedAlpha: true, alpha: true, antialias: false });
    if (!gl) return null;
    const sh = (type, s) => { const x = gl.createShader(type); gl.shaderSource(x, s); gl.compileShader(x); if (!gl.getShaderParameter(x, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(x)); return x; };
    const pr = gl.createProgram();
    gl.attachShader(pr, sh(gl.VERTEX_SHADER, WARP_VS)); gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, WARP_FS)); gl.linkProgram(pr);
    gl.useProgram(pr);
    const u = {};
    for (const k of ["box", "can", "m", "t", "amp", "waves", "ang", "shade", "pin", "per"]) u[k] = gl.getUniformLocation(pr, k);
    let grid = 0, count = 0, tex = null, iw = 0, ih = 0;
    const buf = gl.createBuffer(), ibuf = gl.createBuffer();
    function mesh(g) {
      if (g === grid) return;
      grid = g;
      const v = [], idx = [];
      for (let y = 0; y <= g; y++) for (let x = 0; x <= g; x++) v.push(x / g, y / g);
      for (let y = 0; y < g; y++) for (let x = 0; x < g; x++) { const a = y * (g + 1) + x, b = a + 1, c = a + g + 1, d = c + 1; idx.push(a, b, c, b, d, c); }
      gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(v), gl.STATIC_DRAW);
      const loc = gl.getAttribLocation(pr, "st"); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibuf); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(idx), gl.STATIC_DRAW);
      count = idx.length;
    }
    const img = new Image();
    img.src = src;
    const ready = img.decode().then(() => {
      iw = img.naturalWidth; ih = img.naturalHeight;
      tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    }).catch((e) => console.error("Layer " + L.id + ": warp image did not load (" + (e && e.message) + ")"));
    const margin = (Lx) => Math.ceil(Math.abs(warpSpec(Lx).amp) * 1.3) + 2;
    return {
      ready, margin,
      /** Sizes the canvas for layer box w×h; pixel density follows the image, at most 1.5×. */
      size(Lx, w, h) {
        const m = margin(Lx), k = iw ? Math.max(0.5, Math.min(1.5, iw / w)) : 1;
        const cw = Math.round((w + 2 * m) * k), ch = Math.round((h + 2 * m) * k);
        if (el.width !== cw || el.height !== ch) { el.width = cw; el.height = ch; }
      },
      draw(Lx, t, w, h) {
        if (!tex) return;
        const s = warpSpec(Lx), m = margin(Lx);
        this.size(Lx, w, h);
        mesh(s.grid);
        gl.viewport(0, 0, el.width, el.height);
        gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
        // uniforms are in CSS px of the layer box; the canvas scales them to its pixels
        gl.uniform2f(u.box, w, h); gl.uniform2f(u.can, w + 2 * m, h + 2 * m); gl.uniform1f(u.m, m);
        gl.uniform1f(u.t, t); gl.uniform1f(u.amp, s.amp); gl.uniform1f(u.waves, s.waves); gl.uniform1f(u.ang, (s.angle * Math.PI) / 180);
        gl.uniform1f(u.shade, s.shade); gl.uniform1f(u.pin, s.pin); gl.uniform1f(u.per, s.period);
        gl.drawElements(gl.TRIANGLES, count, gl.UNSIGNED_SHORT, 0);
      },
      dispose() { const x = gl.getExtension("WEBGL_lose_context"); if (x) x.loseContext(); },
    };
  }
  const hasWarp = (L) => L.kind === "image" && !!(L.motion && L.motion.warp);
  /** Mounts comp into host. base resolves layer src paths. opts.contain fits the whole frame (default: cover). Returns a controller. */
  function mountComp(host, comp, base, opts = {}) {
    const W = comp.width || 1920, H = comp.height || 1080;
    host.innerHTML = "";
    const stage = document.createElement("div");
    stage.className = "comp-stage";
    Object.assign(stage.style, { position: "absolute", left: "0", top: "0", width: W + "px", height: H + "px", overflow: "hidden", transformOrigin: "0 0", background: comp.background || "#000", isolation: "isolate" });
    host.appendChild(stage);
    const url = (src) => (/^(data:|https?:|blob:)/.test(src) ? src : base + src.split("/").map(encodeURIComponent).join("/"));
    const nodes = [];
    // Everything about a layer that is not time-dependent; update() reapplies it in place.
    function dress(n) {
      const { L, wrap, el } = n;
      wrap.style.mixBlendMode = L.blend || "normal";
      wrap.style.webkitMaskImage = wrap.style.maskImage = L.mask || "";
      if (n.baseCss === undefined) n.baseCss = el.style.cssText;
      el.style.cssText = n.baseCss;
      Object.assign(el.style, { position: "absolute", display: "block", left: (L.x || 0) + "px", top: (L.y || 0) + "px", width: (L.w ?? W) + "px", height: (L.h ?? H) + "px", transformOrigin: (L.motion && L.motion.sway && L.motion.sway.origin) || "50% 50%" });
      if (n.warp) {
        // the warp canvas extends past the layer box by the wave's reach
        const m = n.warp.margin(L);
        Object.assign(el.style, { left: (L.x || 0) - m + "px", top: (L.y || 0) - m + "px", width: (L.w ?? W) + 2 * m + "px", height: (L.h ?? H) + 2 * m + "px" });
      }
      if (L.style) el.style.cssText += ";" + L.style;
      el.style.filter = L.filter || "";
    }
    for (const L of comp.layers || []) {
      const wrap = document.createElement("div");
      wrap.dataset.layer = L.id;
      Object.assign(wrap.style, { position: "absolute", left: "0", top: "0", width: W + "px", height: H + "px", pointerEvents: "none", willChange: "transform" });
      let el, warp = null;
      if (L.kind === "video") {
        el = document.createElement("video");
        Object.assign(el, { muted: true, loop: true, playsInline: true, preload: "auto" });
        el.setAttribute("muted", "");
        el.src = url(L.src);
      } else if (L.kind === "image") {
        if (hasWarp(L)) {
          el = document.createElement("canvas");
          try { warp = makeWarp(el, url(L.src), L); } catch (e) { console.error("Layer " + L.id + ": " + e.message); }
        }
        if (!warp) {
          // plain image, also the fallback when WebGL2 is unavailable
          el = document.createElement("img");
          el.alt = "";
          el.decoding = "async";
          el.src = url(L.src);
        }
      } else if (L.kind === "text") {
        el = document.createElement("div");
        el.textContent = L.text || "";
      } else if (L.kind === "canvas") {
        el = document.createElement("canvas");
        el.width = Math.round(L.w || W);
        el.height = Math.round(L.h || H);
      } else {
        el = document.createElement("div");
        el.style.background = L.color || "#000";
      }
      wrap.appendChild(el);
      stage.appendChild(wrap);
      let draw = null;
      if (L.kind === "canvas" && L.code) {
        try {
          draw = new Function("x", "t", "W", "H", "layer", L.code);
        } catch (e) {
          console.error("Layer " + L.id + ": " + e.message);
        }
      }
      const n = { L, wrap, el, draw, warp, ctx: L.kind === "canvas" ? el.getContext("2d") : null };
      dress(n);
      nodes.push(n);
    }
    let grainEl = null, tiles = [];
    if (comp.grain) {
      grainEl = document.createElement("div");
      Object.assign(grainEl.style, { position: "absolute", inset: "0", mixBlendMode: "overlay", opacity: String(comp.grain), backgroundSize: "256px 256px", pointerEvents: "none" });
      tiles = grainTiles(6);
      grainEl.style.backgroundImage = tiles[0];
      stage.appendChild(grainEl);
    }
    if (comp.vignette) {
      const v = document.createElement("div");
      Object.assign(v.style, { position: "absolute", inset: "0", pointerEvents: "none", background: `radial-gradient(120% 95% at 50% 45%,transparent 55%,rgba(0,0,0,${comp.vignette}) 100%)` });
      stage.appendChild(v);
    }
    function fit() {
      const r = host.getBoundingClientRect();
      const s = (opts.contain ? Math.min(r.width / W, r.height / H) : Math.max(r.width / W, r.height / H)) || 1;
      stage.style.transform = `translate(${(r.width - W * s) / 2}px,${(r.height - H * s) / 2}px) scale(${s})`;
    }
    let cam = comp.camera || null;
    const shape = (c) => JSON.stringify([c.width, c.height, (c.layers || []).map((l) => [l.id, l.kind, l.src, l.code, l.text, l.color, hasWarp(l)])]);
    let current = shape(comp);
    function apply(t) {
      // camera push: ease in and out over period seconds, then back
      let push = 0;
      if (cam && cam.period > 0) {
        const p = (t % (cam.period * 2)) / cam.period;
        push = ease(p <= 1 ? p : 2 - p);
      }
      for (const n of nodes) {
        const { L, wrap, el } = n;
        wrap.style.display = L.visible === false ? "none" : "";
        if (L.visible === false) continue;
        const k = cam ? (cam.scale - 1) * (L.depth ?? 1) * push : 0;
        if (cam) {
          const [ox, oy] = cam.origin || [W / 2, H / 2];
          wrap.style.transformOrigin = `${ox}px ${oy}px`;
          wrap.style.transform = `translateY(${(cam.lift || 0) * (L.depth ?? 1) * push}px) scale(${1 + k})`;
        }
        const m = L.motion || {};
        let tr = "";
        if (m.drift) tr += `translate(${(m.drift.x || 0) * wave(t, m.drift.period)}px,${(m.drift.y || 0) * wave(t, m.drift.period, 1.3)}px) `;
        if (m.sway) tr += `skewX(${(m.sway.deg || 0) * wave(t, m.sway.period)}deg) `;
        if (m.scale) tr += `scale(${1 + (m.scale.amount || 0) * wave(t, m.scale.period)}) `;
        el.style.transform = tr;
        let op = L.opacity ?? 1;
        if (m.pulse) op *= (m.pulse.min ?? 0.5) + ((m.pulse.max ?? 1) - (m.pulse.min ?? 0.5)) * (0.5 + 0.5 * wave(t, m.pulse.period));
        el.style.opacity = String(op);
        if (n.warp) n.warp.draw(L, t, L.w ?? W, L.h ?? H);
        if (n.draw && n.ctx) {
          n.ctx.save();
          n.ctx.clearRect(0, 0, el.width, el.height);
          try { n.draw(n.ctx, t, el.width, el.height, L); } catch (e) { console.error("Layer " + L.id + ": " + e.message); n.draw = null; }
          n.ctx.restore();
        }
      }
      if (grainEl && tiles.length) grainEl.style.backgroundImage = tiles[Math.floor(t * 15) % tiles.length];
    }
    let t = 0, last = 0, raf = 0, playing = false;
    const videos = () => nodes.filter((n) => n.L.kind === "video").map((n) => n.el);
    function tick(now) {
      if (last) t += Math.min(0.1, (now - last) / 1000);
      last = now;
      apply(t);
      raf = requestAnimationFrame(tick);
    }
    const ctl = {
      stage,
      get time() { return t; },
      get playing() { return playing; },
      play() {
        if (playing) return;
        playing = true; last = 0;
        for (const v of videos()) v.play().catch(() => {});
        raf = requestAnimationFrame(tick);
      },
      pause() {
        playing = false;
        cancelAnimationFrame(raf);
        for (const v of videos()) v.pause();
      },
      /** Shows time s exactly; resolves once videos have seeked and images loaded. */
      async seek(s) {
        t = s;
        const waits = [];
        for (const n of nodes) {
          if (n.L.kind === "video") {
            const v = n.el;
            await new Promise((ok) => (v.readyState >= 1 ? ok() : v.addEventListener("loadedmetadata", ok, { once: true })));
            const d = v.duration || 1;
            v.currentTime = s % d;
            waits.push(new Promise((ok) => v.addEventListener("seeked", ok, { once: true })));
          } else if (n.warp) {
            waits.push(n.warp.ready);
          } else if (n.L.kind === "image") {
            // decode() also waits for loading; without it a render can catch an async-decoding image still blank
            waits.push(n.el.decode().catch(() => {}));
          }
        }
        await Promise.race([Promise.all(waits), new Promise((ok) => setTimeout(ok, 8000))]);
        apply(t);
      },
      fit,
      /** Applies an edited comp in place when only layer settings changed; returns false when it needs a remount. */
      update(next) {
        if (shape(next) !== current) return false;
        cam = next.camera || null;
        next.layers.forEach((L, i) => { nodes[i].L = L; dress(nodes[i]); });
        if (grainEl) grainEl.style.opacity = String(next.grain || 0);
        apply(t);
        return true;
      },
      destroy() { ctl.pause(); for (const n of nodes) if (n.warp) n.warp.dispose(); host.innerHTML = ""; },
    };
    fit();
    apply(0);
    return ctl;
  }
  window.mountComp = mountComp;
})();
