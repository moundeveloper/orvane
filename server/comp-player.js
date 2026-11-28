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
      if (L.style) el.style.cssText += ";" + L.style;
      el.style.filter = L.filter || "";
    }
    for (const L of comp.layers || []) {
      const wrap = document.createElement("div");
      wrap.dataset.layer = L.id;
      Object.assign(wrap.style, { position: "absolute", left: "0", top: "0", width: W + "px", height: H + "px", pointerEvents: "none", willChange: "transform" });
      let el;
      if (L.kind === "video") {
        el = document.createElement("video");
        Object.assign(el, { muted: true, loop: true, playsInline: true, preload: "auto" });
        el.setAttribute("muted", "");
        el.src = url(L.src);
      } else if (L.kind === "image") {
        el = document.createElement("img");
        el.alt = "";
        el.decoding = "async";
        el.src = url(L.src);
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
      const n = { L, wrap, el, draw, ctx: L.kind === "canvas" ? el.getContext("2d") : null };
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
    const shape = (c) => JSON.stringify([c.width, c.height, (c.layers || []).map((l) => [l.id, l.kind, l.src, l.code, l.text, l.color])]);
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
          } else if (n.L.kind === "image" && !n.el.complete) {
            waits.push(new Promise((ok) => { n.el.onload = ok; n.el.onerror = ok; }));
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
      destroy() { ctl.pause(); host.innerHTML = ""; },
    };
    fit();
    apply(0);
    return ctl;
  }
  window.mountComp = mountComp;
})();
