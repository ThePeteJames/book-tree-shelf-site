/* Book Bonsai posture: foldable layouts driven by the Device Posture and Viewport Segments APIs.
 *
 * Safari 27.1 ships both as developer previews behind feature flags (Settings > Apps > Safari >
 * Advanced > Feature Flags: "Device Posture API", "Viewport Segments API"). With them on, an
 * iPhone Duo tells the page whether it is partly folded (`folded`: book or laptop pose) or flat
 * (`continuous`), and where the fold is (two segments, side by side or stacked). No hinge angle.
 *
 * Loaded BEFORE motion.js and app.js. It works out one layout and puts it on <html>:
 *   tbp-on       a two-segment layout is active (anything below needs it)
 *   tbp-book     segments side by side (vertical fold: the Duo held like a book)
 *   tbp-laptop   segments stacked (horizontal fold: the Duo stood up like a laptop)
 *   tbp-folded   device-posture is `folded` (else the device is flat with segments)
 * and the geometry as CSS px custom properties: --tbp-a{x,y,w,h} (first segment: left page /
 * top half), --tbp-b{x,y,w,h} (second: right page / bottom half), --tbp-f{x,y,w,h} (the fold).
 * posture.css is class-driven, so it also works when the segments are inferred or simulated.
 *
 * Where the segments come from, in order:
 *   simulated  ?posture-sim=book|laptop|flat-v|flat-h|folded|flat (or the debug panel); the
 *              APIs are shimmed so motion.js and app.js see exactly what a Duo would report
 *   segments   window.viewport.segments (the real API)
 *   env        env(viewport-segment-*) read back through a hidden probe
 *   inferred   posture is `folded` but no segments are reported: the fold is assumed to run
 *              across the middle of the screen's long side (wide: book, tall: laptop)
 * With none of these the page is left exactly as it was (no classes, no shims beyond a
 * pass-through), so every other device keeps the v34 behaviour.
 *
 * Also here: the spine accordion when the posture changes, the page turn across the crease
 * (book pose, prev/next), the laptop-pose stage, crease-aware promo, the Duo badge, and the
 * debug overlay (?posture-debug=1, remembered until ?posture-debug=0).
 */
(() => {
  "use strict";

  const root = document.documentElement;
  const qs = new URLSearchParams(location.search);
  const reducedMQ = matchMedia("(prefers-reduced-motion: reduce)");
  const reduced = () => reducedMQ.matches;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const esc = (s = "") =>
    String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const store = (kind) => { try { return window[kind]; } catch { return null; } };
  const ls = store("localStorage");
  const ss = store("sessionStorage");
  const lsGet = (k) => { try { return ls?.getItem(k); } catch { return null; } };
  const lsSet = (k, v) => { try { v == null ? ls?.removeItem(k) : ls?.setItem(k, v); } catch {} };
  const ssGet = (k) => { try { return ss?.getItem(k); } catch { return null; } };
  const ssSet = (k, v) => { try { v == null ? ss?.removeItem(k) : ss?.setItem(k, v); } catch {} };
  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

  /* ------------------------------ Event log (debug) ------------------------------ */
  const T0 = performance.now();
  const log = [];
  function note(kind, detail = "") {
    const t = ((performance.now() - T0) / 1000).toFixed(2);
    const d = new Date();
    const clock = d.toTimeString().slice(0, 8) + "." + String(d.getMilliseconds()).padStart(3, "0");
    log.unshift({ t, clock, kind, detail });
    if (log.length > 60) log.length = 60;
    debugDirty();
  }

  /* ------------------------------ What the browser has ------------------------------ */
  const nativeDP = navigator.devicePosture || null;
  const nativeVP = window.viewport || null;
  const mqAny = (q) => { try { return matchMedia(q).matches; } catch { return false; } };
  const api = {
    devicePosture: !!nativeDP,
    postureType: nativeDP ? String(nativeDP.type) : null,
    // A supported media feature matches one of its values; an unknown one matches neither.
    postureMQ: mqAny("(device-posture: folded)") || mqAny("(device-posture: continuous)"),
    viewport: !!nativeVP,
    segmentsJS: !!nativeVP && "segments" in nativeVP,
    visualViewportSegments: !!window.visualViewport && "segments" in window.visualViewport,
    segmentsMQ: [1, 2, 3].some((n) => mqAny(`(horizontal-viewport-segments: ${n})`) || mqAny(`(vertical-viewport-segments: ${n})`)),
    envSegments: (() => { try { return CSS.supports("width", "env(viewport-segment-width 0 0, 1px)"); } catch { return false; } })(),
  };

  /* ------------------------------ Simulation (tests, demos, the debug panel) ------------------------------ */
  const SIM_KEY = "tb-posture-sim";
  const SIMS = {
    book: { orient: "v", type: "folded" },
    laptop: { orient: "h", type: "folded" },
    "flat-v": { orient: "v", type: "continuous" },
    "flat-h": { orient: "h", type: "continuous" },
    folded: { orient: null, type: "folded" },
    flat: { orient: null, type: "continuous" },
  };
  if (qs.has("posture-sim")) {
    const v = (qs.get("posture-sim") || "").toLowerCase();
    ssSet(SIM_KEY, SIMS[v] ? v : null);
  }
  const simName = SIMS[ssGet(SIM_KEY)] ? ssGet(SIM_KEY) : null;
  const sim = simName ? { ...SIMS[simName] } : null;
  const inferOff = qs.get("posture-infer") === "0";

  // A stand-in for navigator.devicePosture when simulating: same shape (type + change event).
  class SimPosture extends EventTarget {
    constructor(type) { super(); this._type = type; this.onchange = null; }
    get type() { return this._type; }
    _set(type) {
      if (type === this._type) return;
      this._type = type;
      const e = new Event("change");
      try { this.onchange?.(e); } catch {}
      this.dispatchEvent(e);
    }
  }
  const simPosture = sim ? new SimPosture(sim.type) : null;
  const postureObj = () => simPosture || nativeDP;
  const postureType = () => {
    const p = postureObj();
    return p ? String(p.type || "") : null;
  };

  /* ------------------------------ Geometry ------------------------------ */
  const viewW = () => root.clientWidth || innerWidth;
  const viewH = () => root.clientHeight || innerHeight;
  const rectish = (r) => ({ x: r.x ?? r.left, y: r.y ?? r.top, w: r.width, h: r.height });

  function nativeSegments() {
    try {
      const list = nativeVP?.segments || window.visualViewport?.segments;
      if (list && list.length) return [...list].map(rectish);
    } catch {}
    return null;
  }

  let probe = null;
  function envSegments() {
    if (!document.body) return null;
    if (!probe) {
      probe = document.createElement("div");
      probe.setAttribute("aria-hidden", "true");
      probe.style.cssText =
        "position:fixed;left:-9999px;top:0;width:0;height:0;visibility:hidden;pointer-events:none;" +
        "margin-left:env(viewport-segment-right 0 0, -1px);margin-right:env(viewport-segment-left 1 0, -1px);" +
        "margin-top:env(viewport-segment-bottom 0 0, -1px);margin-bottom:env(viewport-segment-top 0 1, -1px);";
      document.body.appendChild(probe);
    }
    const cs = getComputedStyle(probe);
    const vw = viewW(), vh = viewH();
    const r0 = parseFloat(cs.marginLeft), l1 = parseFloat(cs.marginRight);
    const b0 = parseFloat(cs.marginTop), t1 = parseFloat(cs.marginBottom);
    if (r0 > 0 && l1 >= r0) return [{ x: 0, y: 0, w: r0, h: vh }, { x: l1, y: 0, w: vw - l1, h: vh }];
    if (b0 > 0 && t1 >= b0) return [{ x: 0, y: 0, w: vw, h: b0 }, { x: 0, y: t1, w: vw, h: vh - t1 }];
    return null;
  }

  // Where the hinge is when nothing reports it: the middle of the screen's long side. On the
  // iPhone Duo's inner screen the system strip at the side sits outside the web view, so the
  // page can be narrower than the screen; the hinge is still the middle of the SCREEN.
  function inferredSegments(orient) {
    const vw = viewW(), vh = viewH();
    const L = Math.max(screen.width || 0, screen.height || 0);
    if (orient === "v") {
      let x = vw / 2;
      if (L && vw < L - 40 && L / 2 > 240 && L / 2 < vw - 240) x = L / 2;
      x = Math.round(x);
      return [{ x: 0, y: 0, w: x, h: vh }, { x, y: 0, w: vw - x, h: vh }];
    }
    let y = vh / 2;
    if (L && vh < L - 40 && L / 2 > 240 && L / 2 < vh - 240) y = L / 2;
    y = Math.round(y);
    return [{ x: 0, y: 0, w: vw, h: y }, { x: 0, y, w: vw, h: vh - y }];
  }

  // Only trust two segments that tile the viewport with a plausible fold between them.
  function classify(segs) {
    if (!segs || segs.length !== 2) return null;
    if (!segs.every((r) => [r.x, r.y, r.w, r.h].every(Number.isFinite) && r.w > 0 && r.h > 0)) return null;
    const vw = viewW(), vh = viewH(), tol = 4;
    const near = (a, b) => Math.abs(a - b) <= tol;
    const [a, b] = [...segs].sort((p, q) => p.x - q.x || p.y - q.y);
    const gapX = b.x - (a.x + a.w);
    if (near(a.x, 0) && near(a.y, 0) && near(b.y, 0) && near(a.h, vh) && near(b.h, vh) && near(b.x + b.w, vw) && gapX >= -1 && gapX < 200 && a.w >= 200 && b.w >= 200) {
      return { layout: "book", a, b, fold: { x: a.x + a.w, y: 0, w: Math.max(0, gapX), h: vh } };
    }
    const gapY = b.y - (a.y + a.h);
    if (near(a.x, 0) && near(a.y, 0) && near(b.x, 0) && near(a.w, vw) && near(b.w, vw) && near(b.y + b.h, vh) && gapY >= -1 && gapY < 200 && a.h >= 200 && b.h >= 200) {
      return { layout: "laptop", a, b, fold: { x: 0, y: a.y + a.h, w: vw, h: Math.max(0, gapY) } };
    }
    return null;
  }

  // The one place that decides the segments everything else uses.
  function effective() {
    const type = postureType();
    if (sim) {
      const segs = sim.orient ? inferredSegments(sim.orient) : (type === "folded" && !inferOff ? inferredFolded() : null);
      return { segs, source: segs ? "simulated" : "none", type };
    }
    const n = nativeSegments();
    if (n && n.length > 1) return { segs: n, source: "segments", type, native: n };
    const e = envSegments();
    if (e) return { segs: e, source: "env", type, native: n };
    if (type === "folded" && !inferOff) {
      const segs = inferredFolded();
      if (segs) return { segs, source: "inferred", type, native: n };
    }
    return { segs: null, source: "none", type, native: n };
  }
  function inferredFolded() {
    const vw = viewW(), vh = viewH();
    if (Math.min(vw, vh) < 480) return null; // the cover screen, or a phone: no inner fold to infer
    return inferredSegments(vw >= vh ? "v" : "h");
  }

  /* ------------------------------ API shims ------------------------------
   * motion.js and app.js read window.viewport.segments and navigator.devicePosture. When this
   * file can see more than they can (simulated, or posture `folded` with no segments reported)
   * they get the same answer as posture.css through a thin pass-through. */
  const shimmed = { viewport: false, posture: false };
  if (sim || nativeDP) {
    const vp = {
      get segments() {
        const e = effective();
        const segs = e.segs || [{ x: 0, y: 0, w: viewW(), h: viewH() }];
        return segs.map((r) => (typeof DOMRectReadOnly === "function" ? new DOMRectReadOnly(r.x, r.y, r.w, r.h) : { x: r.x, y: r.y, left: r.x, top: r.y, width: r.w, height: r.h }));
      },
      addEventListener: (...a) => nativeVP?.addEventListener?.(...a),
      removeEventListener: (...a) => nativeVP?.removeEventListener?.(...a),
    };
    try { Object.defineProperty(window, "viewport", { configurable: true, get: () => vp }); shimmed.viewport = true; } catch {}
  }
  if (simPosture) {
    try { Object.defineProperty(navigator, "devicePosture", { configurable: true, get: () => simPosture }); shimmed.posture = true; } catch {}
  }

  /* ------------------------------ State ------------------------------ */
  let state = { layout: "none", folded: false, source: "none", type: null, a: null, b: null, fold: null };
  const cbs = [];
  let everDuo = false;
  let foldFlaps = [];

  function compute() {
    const e = effective();
    const c = classify(e.segs);
    return {
      layout: c ? c.layout : "none",
      folded: e.type === "folded",
      source: c ? e.source : (e.segs ? e.source + " (rejected)" : "none"),
      type: e.type,
      a: c?.a || null, b: c?.b || null, fold: c?.fold || null,
      raw: e.segs, native: e.native || nativeSegments(),
    };
  }

  const px = (v) => Math.round(v * 100) / 100 + "px";
  function apply(s) {
    root.classList.toggle("tbp-on", s.layout !== "none");
    root.classList.toggle("tbp-book", s.layout === "book");
    root.classList.toggle("tbp-laptop", s.layout === "laptop");
    root.classList.toggle("tbp-folded", s.layout !== "none" && s.folded);
    root.classList.toggle("tbp-sim", !!sim);
    root.classList.toggle("tbp-real", s.layout !== "none" && (s.source === "segments" || s.source === "env"));
    const st = root.style;
    if (s.layout === "none") {
      ["ax", "ay", "aw", "ah", "bx", "by", "bw", "bh", "fx", "fy", "fw", "fh"].forEach((k) => st.removeProperty("--tbp-" + k));
    } else {
      const set = (k, v) => st.setProperty("--tbp-" + k, px(v));
      set("ax", s.a.x); set("ay", s.a.y); set("aw", s.a.w); set("ah", s.a.h);
      set("bx", s.b.x); set("by", s.b.y); set("bw", s.b.w); set("bh", s.b.h);
      set("fx", s.fold.x); set("fy", s.fold.y); set("fw", s.fold.w); set("fh", s.fold.h);
    }
  }

  const sig = (s) => [s.layout, s.folded, s.a && [s.a.w, s.a.h, s.b.x, s.b.y].map(Math.round).join(",")].join("|");
  let syncing = false;
  function sync(reason, { announce = true } = {}) {
    if (syncing) return;
    syncing = true;
    try {
      const prev = state;
      const next = compute();
      const changed = sig(prev) !== sig(next);
      state = next;
      if (!changed) { debugDirty(); return; }
      apply(next);
      if (next.layout !== "none" || next.folded) everDuo = true;
      note("layout", `${prev.layout}${prev.folded ? "/folded" : ""} → ${next.layout}${next.folded ? "/folded" : ""} (${next.source}; ${reason})`);
      if (prev.layout !== next.layout || prev.folded !== next.folded) {
        if (announce && booted) transition(prev, next);
        if (prev.folded !== next.folded && next.folded) flap();
      }
      // Let app.js / motion.js re-measure when the change did not come with a resize of its own.
      if (reason !== "resize" && booted) dispatchEvent(new Event("resize"));
      cbs.forEach((cb) => { try { cb(state); } catch {} });
      ui.update?.();
    } finally {
      syncing = false;
    }
  }

  let queued = 0;
  const queue = (reason) => () => {
    cancelAnimationFrame(queued);
    queued = requestAnimationFrame(() => sync(reason));
  };
  addEventListener("resize", queue("resize"));
  addEventListener("orientationchange", () => { note("orientationchange", String(screen.orientation?.type || orientation)); queue("orientation")(); });
  addEventListener("resize", () => note("resize", `${innerWidth}×${innerHeight}`));
  postureObj()?.addEventListener?.("change", () => { note("posture change", postureType()); sync("posture"); });
  nativeVP?.addEventListener?.("segmentschange", () => { note("segmentschange", segText(nativeSegments())); sync("segments"); });
  ["horizontal-viewport-segments: 2", "vertical-viewport-segments: 2", "device-posture: folded"].forEach((q) => {
    try { matchMedia(`(${q})`).addEventListener("change", (e) => { note("media", `(${q}) ${e.matches}`); queue("media")(); }); } catch {}
  });

  // Easter egg: fold and unfold three times within five seconds and a few leaves drift out of
  // the crease. Never with reduced motion.
  function flap() {
    const now = performance.now();
    foldFlaps = foldFlaps.filter((t) => now - t < 5000);
    foldFlaps.push(now);
    if (foldFlaps.length >= 3) { foldFlaps = []; ui.leaves?.(); }
  }

  /* ------------------------------ Transitions ------------------------------
   * The accordion: when the posture changes, the spines first fold in toward the crease (book
   * pose: they pack toward the fold and turn their covers to it; laptop: they lean back over
   * the fold) and then fan back out with a stagger from the crease, like the reference's crate.
   * One spring drives it, so a new posture change mid-way just retargets: interruptible.
   * Transform only, on the flat .slot wrappers (app.js owns the .book3d transforms inside). */
  const acc = { a: 0, v: 0, target: 0, raf: 0, kind: "book", order: "out", released: false };
  let booted = false;

  function transition(prev, next) {
    if (reduced()) return;
    const shelfEl = document.getElementById("shelf");
    const detailOpen = !document.getElementById("detail")?.hidden;
    const kind = next.layout === "laptop" || (next.layout === "none" && prev.layout === "laptop") ? "laptop" : "book";
    if (!detailOpen && shelfEl) {
      acc.kind = kind;
      acc.order = next.folded ? "in" : "out";
      acc.target = 1;
      acc.released = false;
      if (!acc.raf) { acc.last = performance.now(); acc.raf = requestAnimationFrame(accTick); }
    }
    if (detailOpen && next.layout !== "none") swingPages(next);
  }

  function accTick(t) {
    const dt = clamp((t - acc.last) / 1000, 0.001, 0.034);
    acc.last = t;
    // Fold in quickly and firmly, then release with a softer, lightly under-damped spring.
    const K = acc.target === 1 ? 420 : 150;
    const C = 2 * (acc.target === 1 ? 1 : 0.62) * Math.sqrt(K);
    acc.v += (-K * (acc.a - acc.target) - C * acc.v) * dt;
    acc.a += acc.v * dt;
    if (acc.target === 1 && acc.a > 0.9) { acc.target = 0; acc.released = true; }
    const done = acc.target === 0 && Math.abs(acc.a) < 0.003 && Math.abs(acc.v) < 0.05;
    paintAccordion(done ? 0 : acc.a);
    if (done) { acc.a = 0; acc.v = 0; acc.raf = 0; return; }
    acc.raf = requestAnimationFrame(accTick);
  }

  function paintAccordion(a) {
    const shelfEl = document.getElementById("shelf");
    if (!shelfEl) return;
    const slots = shelfEl.querySelectorAll(".slot");
    const stage = document.querySelector(".tbp-stage");
    if (!a) {
      shelfEl.classList.remove("tbp-acc");
      slots.forEach((s) => { if (s.style.transform) s.style.transform = ""; });
      if (stage) stage.style.transform = "";
      return;
    }
    shelfEl.classList.add("tbp-acc");
    const sr = shelfEl.getBoundingClientRect();
    const vw = viewW();
    const foldX = state.layout === "book" ? state.fold.x + state.fold.w / 2 : vw / 2;
    const half = Math.max(160, vw / 2);
    slots.forEach((s) => {
      if (s.style.visibility === "hidden" || s.classList.contains("is-filtered-out")) { if (s.style.transform) s.style.transform = ""; return; }
      const cx = sr.left + s.offsetLeft + s.offsetWidth / 2;
      if (cx < -200 || cx > vw + 200) { if (s.style.transform) s.style.transform = ""; return; }
      const d = cx - foldX;
      const dist = clamp(Math.abs(d) / half, 0, 1);
      // Stagger without delays: a higher power reaches 0 sooner on the way out (and 1 later on
      // the way in), so "out" releases the spines nearest the crease first.
      const k = 1 + 2.2 * (acc.order === "out" ? 1 - dist : dist);
      const u = Math.pow(clamp(a, 0, 1.2), k) * (a < 0 ? -1 : 1);
      if (acc.kind === "laptop") {
        s.style.transform = `perspective(700px) translateY(${(-14 * u).toFixed(1)}px) rotateX(${(62 * u).toFixed(2)}deg)`;
      } else {
        const sign = d < 0 ? -1 : 1;
        s.style.transform = `translateX(${(-d * 0.38 * u).toFixed(1)}px) perspective(800px) rotateY(${(sign * -46 * u).toFixed(2)}deg) scale(${(1 - 0.06 * u).toFixed(3)})`;
      }
    });
    if (stage && acc.kind === "laptop") {
      stage.style.transform = `perspective(1100px) rotateX(${(-38 * a).toFixed(2)}deg) translateY(${(18 * a).toFixed(1)}px)`;
    } else if (stage) {
      stage.style.transform = `perspective(1100px) rotateY(${(34 * a).toFixed(2)}deg) translateX(${(-14 * a).toFixed(1)}px)`;
    }
  }

  // Book view open while the posture changes: the pages swing open from the crease.
  function swingPages(next) {
    const L = document.getElementById("pane-left");
    const R = document.getElementById("pane-right");
    if (!L || !R) return;
    const opts = { duration: 680, easing: "cubic-bezier(.22,1.2,.36,1)" };
    const deg = next.folded ? 38 : 22;
    if (next.layout === "book") {
      L.animate([{ transform: `perspective(1400px) rotateY(${deg}deg)`, transformOrigin: "100% 50%" }, { transform: "perspective(1400px) rotateY(0deg)", transformOrigin: "100% 50%" }], opts);
      R.animate([{ transform: `perspective(1400px) rotateY(${-deg}deg)`, transformOrigin: "0% 50%" }, { transform: "perspective(1400px) rotateY(0deg)", transformOrigin: "0% 50%" }], opts);
    } else {
      L.animate([{ transform: `perspective(1400px) rotateX(${-deg}deg)`, transformOrigin: "50% 100%" }, { transform: "perspective(1400px) rotateX(0deg)", transformOrigin: "50% 100%" }], opts);
    }
  }

  /* ------------------------------ Page turn (book pose) ------------------------------
   * app.js calls beginPageTurn(dir) before it swaps to the previous/next book, and the returned
   * function after the new book is rendered. Next: the right page lifts at its outer edge and
   * turns over the crease, showing the new book's left page on its back. Previous: the left
   * page turns the other way. Old pages are static clones; the new pages are already live
   * underneath, so it can be cancelled at any time without leaving anything wrong behind. */
  let turn = null;
  const THEME_VARS = ["--bg", "--fg", "--muted", "--accent", "--tree", "--leaf"];

  function snapPane(pane, box) {
    const detail = document.getElementById("detail");
    const cs = getComputedStyle(detail);
    const page = document.createElement("div");
    page.className = "tbp-page";
    THEME_VARS.forEach((v) => page.style.setProperty(v, cs.getPropertyValue(v)));
    page.style.backgroundColor = cs.getPropertyValue("--bg");
    page.style.color = cs.getPropertyValue("--fg");
    const clone = pane.cloneNode(true);
    clone.querySelectorAll("[id]").forEach((n) => n.removeAttribute("id"));
    clone.removeAttribute("id");
    clone.classList.add("tbp-page-pane");
    clone.style.cssText = `height:auto;overflow:visible;transform:translateY(${-pane.scrollTop}px)`;
    page.appendChild(clone);
    page.style.width = box.w + "px";
    page.style.height = box.h + "px";
    return page;
  }

  function beginPageTurn(dir) {
    if (state.layout !== "book" || reduced()) return null;
    const detail = document.getElementById("detail");
    const grid = document.getElementById("detail-grid");
    const L = document.getElementById("pane-left");
    const R = document.getElementById("pane-right");
    if (!detail || detail.hidden || !grid || !L || !R || typeof Element.prototype.animate !== "function") return null;
    turn?.finish();
    const g = grid.getBoundingClientRect();
    const A = { x: state.a.x, w: state.a.w, top: g.top, h: Math.max(0, viewH() - g.top) };
    const B = { x: state.b.x, w: state.b.w, top: g.top, h: A.h };
    const fwd = dir >= 0;
    // Before the swap: the page that turns (front) and the one that stays until it lands.
    const front = snapPane(fwd ? R : L, fwd ? B : A);
    const under = snapPane(fwd ? L : R, fwd ? A : B);
    return () => {
      const pivot = state.fold.x + state.fold.w / 2;
      const layer = document.createElement("div");
      layer.className = "tbp-turn";
      layer.setAttribute("aria-hidden", "true");
      layer.style.cssText = `top:${g.top}px;height:${A.h}px;perspective-origin:${pivot}px 50%`;
      under.classList.add("tbp-under");
      under.style.left = (fwd ? A.x : B.x) + "px";
      layer.appendChild(under);
      const leaf = document.createElement("div");
      leaf.className = "tbp-leaf";
      leaf.style.left = pivot + "px";
      leaf.classList.toggle("tbp-prev", !fwd);
      // Front sits on its own page; the back is the new book's page on the other side, mirrored
      // about its own centre so the turn (a 180deg flip about the crease) lands it readable.
      const backPane = fwd ? document.getElementById("pane-left") : document.getElementById("pane-right");
      const back = snapPane(backPane, fwd ? A : B);
      const fOff = fwd ? state.b.x - pivot : -(pivot - state.a.x);
      front.style.left = fOff + "px";
      front.classList.add("tbp-face");
      const bw = fwd ? A.w : B.w;
      back.style.left = (fwd ? 0 : -bw) + "px";
      back.classList.add("tbp-face", "tbp-back");
      const shade = document.createElement("div");
      shade.className = "tbp-leaf-shade";
      front.appendChild(shade);
      leaf.append(front, back);
      layer.appendChild(leaf);
      detail.appendChild(layer);
      const end = fwd ? -180 : 180;
      const D = 760;
      const anims = [];
      anims.push(leaf.animate(
        [{ transform: "rotateY(0deg)" }, { transform: `rotateY(${end * 0.55}deg)`, offset: 0.45 }, { transform: `rotateY(${end}deg)` }],
        { duration: D, easing: "cubic-bezier(.4,.06,.22,1)", fill: "both" }
      ));
      anims.push(shade.animate([{ opacity: 0 }, { opacity: 0.55, offset: 0.5 }, { opacity: 0.8 }], { duration: D / 2, easing: "ease-in", fill: "both" }));
      const t = {
        finish() {
          if (turn !== t) return;
          turn = null;
          anims.forEach((a) => { try { a.cancel(); } catch {} });
          layer.remove();
        },
      };
      turn = t;
      anims[0].finished.then(() => t.finish(), () => {});
      note("page turn", fwd ? "next" : "previous");
    };
  }

  /* ------------------------------ UI: crease, stage, promo, badge, debug ------------------------------ */
  const ui = {};

  function el(tag, cls, html) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (html != null) n.innerHTML = html;
    return n;
  }

  function bridge() { return window.TreeBookApp || null; }
  function focusedBook() {
    const app = bridge();
    if (!app) return null;
    const i = app.current;
    return i >= 0 ? { i, b: app.books[i] } : null;
  }

  function buildCrease() {
    const c = el("div", "tbp-crease");
    c.setAttribute("aria-hidden", "true");
    document.body.appendChild(c);
  }

  // The stage: the first segment (left page / top half) shows the book in focus on the shelf.
  function buildStage() {
    const st = el("section", "tbp-stage");
    st.setAttribute("aria-label", "Book in focus");
    st.innerHTML = `
      <button type="button" class="tbp-stage-cover" aria-label=""><img alt="" decoding="async"></button>
      <div class="tbp-stage-copy">
        <p class="tbp-stage-kicker">On the shelf</p>
        <h2 class="tbp-stage-title"></h2>
        <p class="tbp-stage-author"></p>
        <p class="tbp-stage-trunk"></p>
        <button type="button" class="tbp-stage-open">Open the book</button>
      </div>`;
    document.getElementById("app-shell")?.appendChild(st);
    const openIt = () => { const f = focusedBook(); if (f) bridge().open(f.i); };
    st.querySelector(".tbp-stage-cover").addEventListener("click", openIt);
    st.querySelector(".tbp-stage-open").addEventListener("click", openIt);
    let shown = -2;
    ui.stage = () => {
      if (state.layout === "none") return;
      const f = focusedBook();
      const i = f ? f.i : -1;
      if (i === shown) return;
      const dir = shown >= 0 && i >= 0 ? Math.sign(i - shown) : 0;
      shown = i;
      const b = f?.b;
      const img = st.querySelector("img");
      st.querySelector(".tbp-stage-title").textContent = b ? b.title : "Book Bonsai";
      st.querySelector(".tbp-stage-author").textContent = b ? b.author : "";
      const trunk = b ? (b.trunk || "") : "";
      st.querySelector(".tbp-stage-trunk").textContent = trunk;
      st.querySelector(".tbp-stage-cover").setAttribute("aria-label", b ? `Open ${b.title}` : "");
      st.querySelector(".tbp-stage-open").hidden = !b;
      if (b?.cover) { img.src = b.cover; img.alt = ""; } else img.removeAttribute("src");
      if (b?.theme?.accent) st.style.setProperty("--tbp-stage-accent", b.theme.accent);
      if (!reduced() && dir) {
        const k = st.querySelector(".tbp-stage-cover");
        k.animate([{ transform: `translateX(${dir * 36}px) rotateY(${dir * -18}deg)`, opacity: 0.2 }, { transform: "none", opacity: 1 }], { duration: 380, easing: "cubic-bezier(.2,.9,.25,1.1)" });
        st.querySelector(".tbp-stage-copy").animate([{ transform: `translateX(${dir * 18}px)`, opacity: 0 }, { transform: "none", opacity: 1 }], { duration: 300, easing: "ease-out" });
      }
    };
    const nowTitle = document.getElementById("now-title");
    if (nowTitle) new MutationObserver(() => ui.stage()).observe(nowTitle, { childList: true, characterData: true, subtree: true });
  }

  /* v45: stack the left page's cover above the details when the page is too narrow for a
     side-by-side details column of ~200px. Based on the stage's own measured width. */
  function watchStageWidth() {
    const st = document.querySelector(".tbp-stage");
    if (!st) return;
    const NARROW = 470;
    const check = () => {
      const book = root.classList.contains("tbp-book");
      const w = st.getBoundingClientRect().width || st.offsetWidth;
      st.classList.toggle("tbp-stage-narrow", book && w > 0 && w < NARROW);
    };
    if (typeof ResizeObserver === "function") new ResizeObserver(check).observe(st);
    addEventListener("resize", check);
    new MutationObserver(check).observe(root, { attributes: true, attributeFilter: ["class", "style"] });
    check();
  }

  // Promo in a two-segment layout: the film on one side of the crease, its controls on the other.
  function buildPromo() {
    const player = document.getElementById("promo-player");
    const video = document.getElementById("promo-video");
    if (!player || !video) return;
    const panel = el("div", "tbp-promo-panel");
    panel.innerHTML = `
      <p class="tbp-promo-mark">Book Bonsai</p>
      <p class="tbp-promo-tag">Understand the argument, from the trunk up.</p>
      <div class="tbp-promo-bar" aria-hidden="true"><span></span></div>
      <p class="tbp-promo-time" aria-hidden="true">0:00</p>
      <button type="button" class="tbp-promo-play" aria-label="Pause promo">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path class="tbp-i-pause" d="M9 6v12M15 6v12" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/><path class="tbp-i-play" d="M8 5.5v13l10.5-6.5z" fill="currentColor"/></svg>
      </button>`;
    player.appendChild(panel); // v35 moved the controls into .promo-bar; the panel is a sibling of it
    const bar = panel.querySelector(".tbp-promo-bar span");
    const time = panel.querySelector(".tbp-promo-time");
    const play = panel.querySelector(".tbp-promo-play");
    const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
    const tick = () => {
      const d = video.duration || 0;
      bar.style.transform = `scaleX(${d ? clamp(video.currentTime / d, 0, 1) : 0})`;
      time.textContent = d ? `${fmt(video.currentTime)} / ${fmt(d)}` : fmt(video.currentTime || 0);
      const paused = video.paused;
      play.classList.toggle("is-paused", paused);
      play.setAttribute("aria-label", paused ? "Play promo" : "Pause promo");
    };
    ["timeupdate", "play", "pause", "loadedmetadata", "ended", "error", "emptied"].forEach((e) => video.addEventListener(e, tick));
    play.addEventListener("click", (e) => {
      e.stopPropagation();
      if (video.paused) video.play()?.catch?.(() => {});
      else video.pause();
    });
    // Swapping the film interrupts app.js's play() (AbortError), which it reports as "couldn't
    // play". Once the swapped-in film is actually playing, clear that stale message.
    let swapped = false;
    video.addEventListener("playing", () => {
      if (!swapped) return;
      swapped = false;
      const err = document.getElementById("promo-error");
      if (err) err.hidden = true;
      const replay = document.getElementById("promo-replay");
      if (replay && !video.ended) replay.hidden = true;
    });
    // Book pose: the portrait film fits a page; laptop: the landscape film fits the top half.
    const pick = () => {
      if (player.hidden || state.layout === "none") return;
      const want = state.layout === "book" ? "explainer/promo-portrait.mp4" : "explainer/promo-landscape.mp4";
      const cur = video.getAttribute("src") || video.currentSrc || "";
      if (cur && !cur.endsWith(want)) {
        const wasPlaying = !video.paused;
        swapped = true;
        video.src = want;
        if (wasPlaying) video.play()?.catch?.(() => {});
      }
      tick();
    };
    new MutationObserver(pick).observe(player, { attributes: true, attributeFilter: ["hidden"] });
    // app.js asks for element fullscreen where it is available (not on iPhone). Fullscreen shows
    // a single segment, so with two segments the player stays in the page, film on one side of
    // the crease and controls on the other.
    document.addEventListener("fullscreenchange", () => {
      if (state.layout !== "none" && document.fullscreenElement === player) {
        note("promo", "left element fullscreen (two segments)");
        document.exitFullscreen?.()?.catch?.(() => {});
      }
    });
    ui.promo = pick;
  }

  // The Duo badge: tells a Duo owner with the flags on that the app is listening to the hinge.
  const BADGE_KEY = "tb-duo-badge-hidden";
  const FOLD_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5.5 5 3.5v15l7 2m0-15 7-2v15l-7 2m0-15v15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/></svg>';
  function buildBadge() {
    const host = document.querySelector(".top-actions");
    if (!host) return;
    const badge = el("button", "tbp-badge", `${FOLD_ICON}<span class="tbp-badge-txt">Duo</span>`);
    badge.type = "button";
    badge.hidden = true;
    badge.setAttribute("aria-haspopup", "dialog");
    host.prepend(badge);
    const sheet = el("div", "tbp-sheet");
    sheet.hidden = true;
    sheet.setAttribute("role", "dialog");
    sheet.setAttribute("aria-modal", "true");
    sheet.setAttribute("aria-labelledby", "tbp-sheet-title");
    sheet.innerHTML = `
      <div class="tbp-sheet-card">
        <p class="tbp-sheet-eyebrow">${FOLD_ICON}<span>Duo mode</span></p>
        <h2 class="tbp-sheet-title" id="tbp-sheet-title">Book Bonsai can feel the fold</h2>
        <p class="tbp-sheet-now"></p>
        <ul class="tbp-sheet-list">
          <li><b>Half-open, like a book.</b> The shelf bends into the crease. Open a book for a two-page spread; Next and Previous turn the page.</li>
          <li><b>Stood up, like a laptop.</b> The top half shows the book in focus, the shelf and search sit below. The promo plays on top with its controls below.</li>
          <li><b>Flat.</b> Everything stays clear of the fold.</li>
        </ul>
        <p class="tbp-sheet-egg">Psst: fold and unfold three times quickly.</p>
        <div class="tbp-sheet-actions">
          <button type="button" class="tbp-sheet-hide">Hide badge</button>
          <button type="button" class="tbp-sheet-close">Done</button>
        </div>
      </div>`;
    document.body.appendChild(sheet);
    const close = () => { sheet.hidden = true; badge.setAttribute("aria-expanded", "false"); badge.focus({ preventScroll: true }); };
    badge.addEventListener("click", () => {
      sheet.querySelector(".tbp-sheet-now").textContent = nowText();
      sheet.hidden = false;
      badge.setAttribute("aria-expanded", "true");
      sheet.querySelector(".tbp-sheet-close").focus({ preventScroll: true });
    });
    sheet.addEventListener("click", (e) => { if (e.target === sheet) close(); });
    sheet.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); } });
    sheet.querySelector(".tbp-sheet-close").addEventListener("click", close);
    sheet.querySelector(".tbp-sheet-hide").addEventListener("click", () => { lsSet(BADGE_KEY, "1"); close(); ui.badge(); });
    let wasShown = false;
    ui.badge = () => {
      // With the flags on, an iPhone has navigator.devicePosture; elsewhere only show once a
      // fold or segments have actually been seen (Chromium has the API on every desktop).
      const show = lsGet(BADGE_KEY) !== "1" && (!!sim || (api.devicePosture && isIOS) || everDuo);
      badge.hidden = !show;
      const label = state.layout === "book" ? "Book" : state.layout === "laptop" ? "Laptop" : state.folded ? "Folded" : "";
      badge.querySelector(".tbp-badge-txt").textContent = label ? `Duo · ${label}` : "Duo";
      badge.setAttribute("aria-label", `Duo mode${label ? ", " + label.toLowerCase() + " pose" : ""}${sim ? " (simulated)" : ""}. About Duo mode`);
      badge.classList.toggle("is-sim", !!sim);
      if (show && !wasShown && !reduced()) {
        badge.animate([{ transform: "scale(.6)", opacity: 0 }, { transform: "scale(1.08)", opacity: 1, offset: 0.6 }, { transform: "scale(1)", opacity: 1 }], { duration: 520, easing: "ease-out" });
      }
      wasShown = show;
    };
  }
  function nowText() {
    const pose = state.layout === "book" ? "held like a book" : state.layout === "laptop" ? "stood up like a laptop" : state.folded ? "partly folded" : "flat";
    const how = { segments: "from Safari's Viewport Segments", env: "from the viewport-segment CSS values", inferred: "fold position assumed (the Duo reports the posture but not the segments)", simulated: "SIMULATED" }[state.source.split(" ")[0]] || "";
    return `Right now: ${pose}${how ? " — " + how : ""}.`;
  }

  // A few leaves drift out of the crease (the fold-three-times easter egg).
  ui.leaves = () => {
    if (reduced() || typeof Element.prototype.animate !== "function") return;
    note("easter egg", "leaves");
    const vw = viewW(), vh = viewH();
    const ox = state.layout === "book" ? state.fold.x : vw / 2;
    const oy = state.layout === "laptop" ? state.fold.y : vh * 0.42;
    const LEAF = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 4C11 4 5 8.5 5 15c0 1.6.4 3 1 4.1C8 14 12 10.5 16 9c-3.4 2.2-6.4 5.6-8.2 10.4.8.4 1.8.6 2.9.6C17 20 20 13 20 4z" fill="currentColor"/></svg>';
    for (let k = 0; k < 14; k++) {
      const n = el("div", "tbp-leaf-fx", LEAF);
      n.setAttribute("aria-hidden", "true");
      n.style.left = ox - 11 + "px";
      n.style.top = oy - 11 + "px";
      n.style.color = ["#5d9e8c", "#1e5f55", "#8fc27a", "#6c9a4f"][k % 4];
      document.body.appendChild(n);
      const ang = (Math.random() - 0.5) * Math.PI * 1.1 + (k % 2 ? 0 : Math.PI);
      const dist = 120 + Math.random() * 220;
      const dx = Math.cos(ang) * dist, dy = Math.sin(ang) * dist * 0.5 + 140 + Math.random() * 160;
      const rot = (Math.random() - 0.5) * 540;
      n.animate([
        { transform: "translate(0,0) rotate(0deg) scale(.4)", opacity: 0 },
        { transform: `translate(${dx * 0.5}px, ${dy * 0.1 - 40}px) rotate(${rot * 0.4}deg) scale(1)`, opacity: 1, offset: 0.3 },
        { transform: `translate(${dx}px, ${dy}px) rotate(${rot}deg) scale(.9)`, opacity: 0 },
      ], { duration: 1600 + Math.random() * 900, delay: k * 40, easing: "cubic-bezier(.2,.6,.4,1)", fill: "both" }).finished.then(() => n.remove(), () => n.remove());
    }
  };

  // Book pose: the book's title and author run along the foot of the two pages, like folios.
  function watchDetail() {
    const grid = document.getElementById("detail-grid");
    const title = () => document.getElementById("d-title");
    const left = document.getElementById("pane-left");
    if (!grid || !left) return;
    const upd = () => {
      const t = title();
      const app = bridge();
      const b = app && app.openIdx >= 0 ? app.books[app.openIdx] : null;
      grid.dataset.tbpTitle = t ? t.textContent : "";
      grid.dataset.tbpAuthor = b ? b.author : "";
      measureGrid();
    };
    new MutationObserver(upd).observe(left, { childList: true });
    ui.detail = upd;
  }
  // Where the panes start below the bar, so the panes end exactly at the fold / screen edge.
  function measureGrid() {
    const grid = document.getElementById("detail-grid");
    const inner = document.getElementById("detail-inner");
    if (!grid || !inner || document.getElementById("detail")?.hidden) return;
    const top = grid.getBoundingClientRect().top - inner.getBoundingClientRect().top + inner.scrollTop;
    if (top > 0) root.style.setProperty("--tbp-grid-top", Math.round(top) + "px");
  }

  /* ------------------------------ Debug overlay ------------------------------ */
  const DBG_KEY = "tb-posture-debug";
  if (qs.has("posture-debug")) lsSet(DBG_KEY, qs.get("posture-debug") === "0" ? null : "1");
  const debugOn = lsGet(DBG_KEY) === "1";
  let dbg = null;
  let dbgTimer = 0;
  function debugDirty() {
    if (!dbg || dbg.min || dbgTimer) return;
    dbgTimer = requestAnimationFrame(() => { dbgTimer = 0; renderDebug(); });
  }
  const segText = (segs) => (segs && segs.length ? segs.map((r) => `[${[r.x, r.y, r.w, r.h].map((v) => Math.round(v)).join(", ")}]`).join(" ") : "—");
  const yes = (v) => (v ? '<b class="ok">yes</b>' : '<b class="no">no</b>');

  function envReadout() {
    if (!document.body) return "—";
    const p = el("div");
    p.style.cssText = "position:fixed;left:-9999px;visibility:hidden;width:env(viewport-segment-width 0 0, -1px);height:env(viewport-segment-height 0 0, -1px);margin-left:env(viewport-segment-left 1 0, -1px);margin-top:env(viewport-segment-top 0 1, -1px)";
    document.body.appendChild(p);
    const cs = getComputedStyle(p);
    const out = `w00=${cs.width} h00=${cs.height} left10=${cs.marginLeft} top01=${cs.marginTop}`;
    p.remove();
    return out.replace(/-1px/g, "∅");
  }

  function debugReport() {
    const m = window.TreeBookMotion;
    const mp = m?.posture?.();
    const fs = m?.foldState?.();
    const standalone = mqAny("(display-mode: standalone)") || navigator.standalone === true;
    const dm = ["fullscreen", "standalone", "minimal-ui", "browser"].find((d) => mqAny(`(display-mode: ${d})`)) || "?";
    return [
      ["Layout", `<b>${state.layout}</b>${state.folded ? " · folded" : ""} <i>(${esc(state.source)})</i>${sim ? ' <b class="no">SIMULATED: ' + simName + "</b>" : ""}`],
      ["Posture", `${esc(String(postureType()))}${simPosture ? " (sim)" : ""} · native: ${esc(String(nativeDP ? nativeDP.type : "—"))}`],
      ["navigator.devicePosture", yes(api.devicePosture)],
      ["@media device-posture", `${yes(api.postureMQ)} · folded=${mqAny("(device-posture: folded)")}`],
      ["window.viewport", `${yes(api.viewport)}${shimmed.viewport ? " (pass-through shim)" : ""}`],
      [".segments (native)", `${yes(api.segmentsJS)} ${segText(nativeSegments())}`],
      ["visualViewport.segments", yes(api.visualViewportSegments)],
      ["@media *-viewport-segments", `${yes(api.segmentsMQ)} · h2=${mqAny("(horizontal-viewport-segments: 2)")} v2=${mqAny("(vertical-viewport-segments: 2)")}`],
      ["CSS env(viewport-segment-*)", `${yes(api.envSegments)} · ${envReadout()}`],
      ["Effective segments", segText(state.raw)],
      ["Fold", state.fold ? `[${[state.fold.x, state.fold.y, state.fold.w, state.fold.h].map(Math.round).join(", ")}]` : "—"],
      ["motion.js", mp ? `${mp.mode}${fs ? ` · angle ${Math.round(fs.angle)}° (${fs.source})` : ""}` : "—"],
      ["Viewport", `inner ${innerWidth}×${innerHeight} · client ${root.clientWidth}×${root.clientHeight} · visual ${window.visualViewport ? Math.round(visualViewport.width) + "×" + Math.round(visualViewport.height) : "—"}`],
      ["Screen", `${screen.width}×${screen.height} · dpr ${devicePixelRatio} · ${esc(screen.orientation?.type || String(window.orientation ?? "—"))}`],
      ["Display mode", `${dm}${standalone ? " · installed app" : " · in browser"}`],
      ["UA", `<span class="ua">${esc(navigator.userAgent)}</span>`],
    ];
  }

  function buildDebug() {
    if (!debugOn) return;
    dbg = el("aside", "tbp-debug");
    dbg.setAttribute("aria-label", "Posture debug");
    dbg.innerHTML = `
      <div class="tbp-debug-head">
        <b>Posture debug</b>
        <span class="tbp-debug-btns">
          <button type="button" data-act="copy">Copy</button>
          <button type="button" data-act="min" aria-label="Minimise">–</button>
          <button type="button" data-act="off" title="Turn the debug panel off (same as ?posture-debug=0)">Off</button>
        </span>
      </div>
      <div class="tbp-debug-body">
        <table class="tbp-debug-table"></table>
        <div class="tbp-debug-sim">
          <span>Simulate:</span>
          ${["real", "book", "laptop", "flat-v", "flat-h", "folded"].map((s) => `<button type="button" data-sim="${s}" aria-pressed="${(simName || "real") === s}">${s}</button>`).join("")}
          ${sim ? '<button type="button" data-act="fold">fold / unfold</button>' : ""}
        </div>
        <p class="tbp-debug-logh">Events <button type="button" data-act="clear">clear</button></p>
        <ol class="tbp-debug-log"></ol>
      </div>
      <button type="button" class="tbp-debug-chip" data-act="max" hidden>Posture ▴</button>`;
    document.body.appendChild(dbg);
    dbg.addEventListener("click", (e) => {
      const b = e.target.closest("button");
      if (!b) return;
      e.stopPropagation();
      const act = b.dataset.act;
      if (b.dataset.sim) {
        ssSet(SIM_KEY, b.dataset.sim === "real" ? null : b.dataset.sim);
        const u = new URL(location.href);
        u.searchParams.delete("posture-sim");
        location.replace(u.href);
      } else if (act === "min" || act === "max") {
        dbg.min = act === "min";
        dbg.classList.toggle("is-min", dbg.min);
        dbg.querySelector(".tbp-debug-chip").hidden = !dbg.min;
        if (!dbg.min) renderDebug();
      } else if (act === "off") {
        lsSet(DBG_KEY, null);
        dbg.remove();
        dbg = null;
      } else if (act === "clear") {
        log.length = 0;
        renderDebug();
      } else if (act === "fold") {
        simPosture?._set(simPosture.type === "folded" ? "continuous" : "folded");
      } else if (act === "copy") {
        const txt = debugReport().map(([k, v]) => `${k}: ${v.replace(/<[^>]+>/g, "")}`).join("\n") + "\n\nEvents:\n" + log.map((l) => `${l.clock} +${l.t}s ${l.kind} ${l.detail}`).join("\n");
        const done = () => { b.textContent = "Copied"; setTimeout(() => { b.textContent = "Copy"; }, 1400); };
        navigator.clipboard?.writeText(txt).then(done, () => { b.textContent = "Copy failed"; });
      }
    });
    setInterval(() => { if (dbg && !dbg.min && !document.hidden) renderDebug(); }, 1000);
    renderDebug();
  }
  function renderDebug() {
    if (!dbg || dbg.min) return;
    dbg.querySelector(".tbp-debug-table").innerHTML = debugReport().map(([k, v]) => `<tr><th>${esc(k)}</th><td>${v}</td></tr>`).join("");
    dbg.querySelector(".tbp-debug-log").innerHTML = log.length
      ? log.map((l) => `<li><span class="t">${l.clock}</span> <b>${esc(l.kind)}</b> ${esc(l.detail)}</li>`).join("")
      : "<li><i>No events yet. Fold, unfold or rotate the phone.</i></li>";
  }

  /* ------------------------------ Boot ------------------------------ */
  // The stage starts under the header.
  function measureTop() {
    if (state.layout === "none") return;
    const top = document.querySelector(".top");
    if (top) root.style.setProperty("--tbp-top-h", top.offsetHeight + "px");
  }
  addEventListener("resize", () => requestAnimationFrame(measureTop));

  ui.update = () => {
    measureTop();
    ui.badge?.();
    ui.stage?.();
    ui.promo?.();
    ui.detail?.();
  };

  function boot() {
    buildCrease();
    buildStage();
    watchStageWidth();
    buildPromo();
    buildBadge();
    watchDetail();
    buildDebug();
    sync("load", { announce: false });
    ui.update();
    booted = true;
    note("ready", `posture=${postureType()} layout=${state.layout} (${state.source})`);
    // app.js builds the shelf after books.json arrives; show the focused book once it does.
    const nowTitle = document.getElementById("now-title");
    if (nowTitle && !nowTitle.textContent) setTimeout(() => ui.stage?.(), 600);
  }
  // Classes and geometry go on <html> right away so the first paint already has them.
  state = compute();
  apply(state);
  if (state.layout !== "none" || state.folded) everDuo = true;
  if (document.readyState === "loading") addEventListener("DOMContentLoaded", boot, { once: true });
  else boot();

  window.TreeBookPosture = {
    get state() { const { raw, native, ...s } = state; return { ...s, segments: raw, sim: simName, api: { ...api } }; },
    onChange: (cb) => cbs.push(cb),
    beginPageTurn,
    get turning() { return !!turn; },
    get accordion() { return acc.raf ? acc.a : 0; },
    log: () => log.slice(),
  };
})();
