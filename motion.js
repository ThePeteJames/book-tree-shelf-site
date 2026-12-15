/* Book Bonsai motion: foldable posture + fold angle, and the cover-first book open/close.
 * Vanilla, no dependencies. app.js talks to it through window.TreeBookMotion and falls back to
 * its own transitions if this file is missing.
 *
 *  - posture(): { mode: "single" | "spanned-v" | "spanned-h", fold, segments }
 *      spanned-v = two screens side by side (vertical hinge, Duo held like a book)
 *      spanned-h = two screens stacked (horizontal hinge, Duo held like a laptop)
 *  - onPostureChange(cb): fires when spanning/unspanning or rotating changes the posture.
 *  - foldState() / onFoldChange(cb): the shelf's fold line and (real, assumed or simulated)
 *      fold angle, animated with a spring when the device folds or unfolds. See "Fold angle".
 *  - openBook / closeBook: the tapped cover pops up large, then FLIPs to its place in the book
 *      view while the title slides out from behind it and the page staggers in. Close reverses.
 *  - zoomCover / closeZoom: the enlarged-cover dialog in the book view.
 */
(() => {
  "use strict";

  const root = document.documentElement;
  const reducedMQ = matchMedia("(prefers-reduced-motion: reduce)");
  const mqH = matchMedia("(horizontal-viewport-segments: 2)");
  const mqV = matchMedia("(vertical-viewport-segments: 2)");

  const esc = (s = "") =>
    String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  /* ---------------------------- Viewport size ----------------------------
   * v35: on the owner's iPhone Duo (installed web app) the page sometimes kept a stale layout
   * size after rotating or folding: 100dvh / inset:0 surfaces stopped ~85px short of the screen
   * bottom (shelf and book view). iOS also reports stale innerHeight / visualViewport values
   * around rotation, in either direction, and settles late. So there is one measured size,
   * --app-w / --app-h, that the shell, the book view and the overlays size themselves from
   * (CSS falls back to 100dvh). It is re-measured on every viewport event and again after two
   * frames and at ~150ms, ~400ms and ~1000ms, since iOS reports the final size late.
   *  - height: the layout viewport, or taller when innerHeight and the visual viewport (no field
   *    focused) both say so and it fits the screen in the current orientation;
   *  - installed iOS app in landscape, nothing focused: if every reported height is 24-160px
   *    short of the screen's short side, use the screen (the stale-layout case in Pete's shots;
   *    the web view covers the full height there: the system strip is at the side).
   * onViewportSettle(cb) fires once the size has stopped changing for ~120ms. */
  const vv = window.visualViewport;
  const isIOSDevice = () =>
    /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const isInstalled = () => navigator.standalone === true || matchMedia("(display-mode: standalone)").matches;
  const typingNow = () => !!document.activeElement?.matches?.("input, textarea, select, [contenteditable=''], [contenteditable='true']");
  function isLandscape(w, h) {
    const t = screen.orientation?.type;
    if (t) return t.startsWith("landscape");
    if (typeof window.orientation === "number") return Math.abs(window.orientation) === 90;
    return w > h;
  }
  let app = { w: 0, h: 0, src: "" };
  function measureViewport() {
    const de = document.documentElement;
    const w = de.clientWidth || innerWidth;
    const lh = de.clientHeight || innerHeight;
    const land = isLandscape(w, lh) || w > lh * 1.05;
    const sShort = Math.min(screen.width || 0, screen.height || 0);
    const sLong = Math.max(screen.width || 0, screen.height || 0);
    const capH = sShort > 200 ? (land ? sShort : sLong) + 2 : Infinity;
    const typing = typingNow();
    let h = lh, src = "layout";
    // Taller than the layout viewport only when two independent reports agree (a lone stale
    // innerHeight is how v33's keyboard bug started) and it still fits the screen this way up.
    if (vv && !typing && Math.abs(vv.scale - 1) < 0.01) {
      const vh = vv.height + vv.offsetTop;
      if (vh > lh + 2 && Math.abs(vh - innerHeight) <= 2 && vh <= capH) { h = vh; src = "visual"; }
    }
    if (isIOSDevice() && isInstalled() && land && !typing && sShort > 300 && w <= sLong + 2) {
      const short = sShort - h;
      if (short >= 24 && short <= 160) { h = sShort; src = "screen"; }
    }
    return { w: Math.round(w), h: Math.round(h), src };
  }
  const vpCbs = [], vpSettleCbs = [];
  let vpSettleTimer = 0, vpChangedAt = 0, vpTimers = [];
  function syncViewport() {
    const m = measureViewport();
    if (m.w === app.w && m.h === app.h) return false;
    app = m;
    root.style.setProperty("--app-w", m.w + "px");
    root.style.setProperty("--app-h", m.h + "px");
    root.dataset.vpSrc = m.src;
    vpChangedAt = performance.now();
    vpCbs.forEach((cb) => { try { cb(m); } catch {} });
    clearTimeout(vpSettleTimer);
    vpSettleTimer = setTimeout(settleViewport, 120);
    return true;
  }
  function settleViewport() {
    if (performance.now() - vpChangedAt < 110) { vpSettleTimer = setTimeout(settleViewport, 60); return; }
    // If the layout viewport still disagrees with the measured size, nudge WebKit to recompute
    // its viewport configuration (re-setting the viewport meta is harmless elsewhere).
    if (Math.abs((document.documentElement.clientHeight || 0) - app.h) > 2 && !typingNow()) {
      const meta = document.querySelector('meta[name="viewport"]');
      if (meta) { const c = meta.content; meta.content = c + ", shrink-to-fit=no"; meta.content = c; }
    }
    if (!typingNow() && (scrollX || scrollY)) scrollTo(0, 0);
    vpSettleCbs.forEach((cb) => { try { cb(app); } catch {} });
  }
  // One viewport event: measure now, after two frames, and again as iOS catches up.
  function queueViewport() {
    syncViewport();
    requestAnimationFrame(() => requestAnimationFrame(syncViewport));
    vpTimers.forEach(clearTimeout);
    vpTimers = [150, 400, 1000].map((ms) => setTimeout(syncViewport, ms));
    clearTimeout(vpSettleTimer);
    vpSettleTimer = setTimeout(settleViewport, 120);
  }
  addEventListener("resize", queueViewport);
  addEventListener("orientationchange", queueViewport);
  addEventListener("pageshow", queueViewport);
  vv?.addEventListener("resize", queueViewport);
  screen.orientation?.addEventListener?.("change", queueViewport);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) queueViewport(); });
  document.addEventListener("focusout", () => setTimeout(queueViewport, 60));
  syncViewport();

  /* ---------------------------- Posture ---------------------------- */
  let probe = null;
  // env(viewport-segment-*) read back through margins on a hidden probe (works where the JS
  // segments API is missing but the CSS media queries / env() vars exist).
  function probeEnvSegments() {
    if (!probe) {
      probe = document.createElement("div");
      probe.setAttribute("aria-hidden", "true");
      probe.style.cssText =
        "position:fixed;left:-9999px;top:0;width:0;height:0;visibility:hidden;pointer-events:none;" +
        "margin-left:env(viewport-segment-right 0 0, 0px);margin-right:env(viewport-segment-left 1 0, 0px);" +
        "margin-top:env(viewport-segment-bottom 0 0, 0px);margin-bottom:env(viewport-segment-top 0 1, 0px);";
      document.body.appendChild(probe);
    }
    const cs = getComputedStyle(probe);
    const vw = viewW();
    const vh = viewH();
    if (mqH.matches) {
      const r0 = parseFloat(cs.marginLeft) || 0;
      const l1 = parseFloat(cs.marginRight) || 0;
      if (r0 > 0 && l1 >= r0) return [{ x: 0, y: 0, w: r0, h: vh }, { x: l1, y: 0, w: vw - l1, h: vh }];
    }
    if (mqV.matches) {
      const b0 = parseFloat(cs.marginTop) || 0;
      const t1 = parseFloat(cs.marginBottom) || 0;
      if (b0 > 0 && t1 >= b0) return [{ x: 0, y: 0, w: vw, h: b0 }, { x: 0, y: t1, w: vw, h: vh - t1 }];
    }
    return null;
  }

  function readSegments() {
    let list = null;
    try {
      list =
        window.viewport?.segments ||
        window.visualViewport?.segments ||
        (typeof window.getWindowSegments === "function" ? window.getWindowSegments() : null);
    } catch {
      list = null;
    }
    if (list && list.length > 1) {
      return [...list].map((r) => ({ x: r.x ?? r.left, y: r.y ?? r.top, w: r.width, h: r.height }));
    }
    return mqH.matches || mqV.matches ? probeEnvSegments() : null;
  }

  // Layout viewport size (one source of truth; segments are reported in the same CSS px).
  const viewW = () => app.w || document.documentElement.clientWidth || innerWidth;
  const viewH = () => app.h || document.documentElement.clientHeight || innerHeight;
  const SINGLE = { mode: "single", fold: null, segments: null };

  // Only trust segment data that really describes two screens tiling this viewport with a
  // plausible hinge between them. Anything odd (one segment, NaN/0 sizes, rects that do not
  // cover the viewport) falls back to a plain single-surface layout.
  function posture() {
    const segs = readSegments();
    if (!segs || segs.length !== 2) return SINGLE;
    const ok = segs.every((r) => [r.x, r.y, r.w, r.h].every(Number.isFinite) && r.w > 40 && r.h > 40);
    if (!ok) return SINGLE;
    const vw = viewW(), vh = viewH(), tol = 4;
    const near = (a, b) => Math.abs(a - b) <= tol;
    const [a, b] = segs;
    const gapX = b.x - (a.x + a.w);
    if (near(a.x, 0) && near(a.y, 0) && near(b.y, 0) && near(a.h, vh) && near(b.h, vh) && near(b.x + b.w, vw) && gapX >= -1 && gapX < 200) {
      return { mode: "spanned-v", fold: { x: a.x + a.w, y: 0, w: Math.max(0, gapX), h: vh }, segments: segs };
    }
    const gapY = b.y - (a.y + a.h);
    if (near(a.x, 0) && near(a.y, 0) && near(b.x, 0) && near(a.w, vw) && near(b.w, vw) && near(b.y + b.h, vh) && gapY >= -1 && gapY < 200) {
      return { mode: "spanned-h", fold: { x: 0, y: a.y + a.h, w: vw, h: Math.max(0, gapY) }, segments: segs };
    }
    return SINGLE;
  }

  const postureCbs = [];
  let lastSig = "";
  let shiftTimer = 0;
  function syncPosture(fromEvent) {
    const p = posture();
    const sig = p.mode + ":" + (p.fold ? [p.fold.x, p.fold.y, p.fold.w, p.fold.h].map(Math.round).join(",") : "");
    root.classList.toggle("tbm-spanned-v", p.mode === "spanned-v");
    root.classList.toggle("tbm-spanned-h", p.mode === "spanned-h");
    if (sig === lastSig) return;
    const first = !lastSig;
    lastSig = sig;
    if (first || !fromEvent) return;
    // Let the spines morph into / out of the hinge bend instead of snapping.
    if (!reducedMQ.matches) {
      root.classList.add("tbm-posture-shift");
      clearTimeout(shiftTimer);
      shiftTimer = setTimeout(() => root.classList.remove("tbm-posture-shift"), 650);
    }
    postureCbs.forEach((cb) => { try { cb(p); } catch {} });
  }
  let postureRaf = 0;
  const queuePosture = () => {
    cancelAnimationFrame(postureRaf);
    postureRaf = requestAnimationFrame(() => syncPosture(true));
  };
  mqH.addEventListener?.("change", queuePosture);
  mqV.addEventListener?.("change", queuePosture);
  addEventListener("resize", queuePosture);
  addEventListener("orientationchange", queuePosture);
  window.viewport?.addEventListener?.("segmentschange", queuePosture);
  if (document.body) syncPosture(false);
  else addEventListener("DOMContentLoaded", () => syncPosture(false), { once: true });

  /* ---------------------------- Fold angle ----------------------------
   * What a web page can know about the fold (December 2026, details and sources in the v34
   * REPORT): no browser exposes the hinge ANGLE to the web (iOS has it natively only). Safari
   * 27.1 on iPhone Duo has Device Posture ("folded" = partly folded, "continuous" = flat, open
   * or closed) and Viewport Segments as developer previews behind feature flags, off by default.
   * Without the flags, folding or unfolding only resizes the web view: the 382px-wide cover
   * screen <-> the ~867x669 inner screen (the owner's captures, DPR 3).
   * So the shelf's fold angle comes from, in order: ?foldangle=NN (simulation for tests), a real
   * angle if a browser ever exposes one (probed below, never seen), the posture or segments
   * (folded = assumed 120deg), then the size (an unfolded landscape view rests in a gentle V).
   * Folding and unfolding themselves play the accordion below (v35). Anything else: no bend.
   * URL overrides: ?fold=off | on | 0.xx (fold line as a fraction of the width), ?foldangle=0-180.
   */
  const qs = new URLSearchParams(location.search);
  const FOLD_LINE = 0.5; // the inner screen's hinge; iOS reports no seam, so no gap is reserved
  const REST_ANGLE = 155; // assumed for an unfolded iPhone Duo in the hand: a gentle V
  const FOLDED_ANGLE = 120; // device-posture: folded (book pose)
  const SPANNED_ANGLE = 90; // Surface Duo spanned, angle unknown: the v32 bend at full strength
  const foldParam = (qs.get("fold") || "auto").toLowerCase();
  const foldFrac = Number.isFinite(parseFloat(foldParam)) ? clamp(parseFloat(foldParam), 0.1, 0.9) : FOLD_LINE;
  const readSim = (v) => (v != null && v !== "" && Number.isFinite(+v) ? clamp(+v, 0, 180) : null);
  let simAngle = readSim(qs.get("foldangle"));

  const isIOSTouch = () =>
    /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

  // "inner" = an unfolded iPhone Duo-sized view (wide, ~4:3 to 3:2, phone-height), "cover" = a
  // phone-portrait view. iPads are taller than 780 in landscape; slab iPhones are wider than 1.75.
  function viewportClass() {
    const w = viewW(), h = viewH(), a = w / Math.max(1, h);
    if (foldParam === "off") return "other";
    if (foldParam !== "auto") return a >= 1.15 ? "inner" : "other";
    if (!isIOSTouch()) return "other";
    const c = sizeClass(w, h);
    if (c === "inner") return a >= 1.15 ? "inner" : "other"; // the hinge runs down the middle
    return c === "outer" ? "cover" : "other";
  }

  // v35 size classes for the iPhone Duo (iOS touch only; ?fold=on forces it anywhere):
  // "outer" = the folded cover screen (~382x678, Pete's captures and WebKit's table),
  // "inner" = the unfolded screen in either orientation, minus the side strip: 704x1024,
  // ~590x1024, 1024x720, ~910x720, 867x669, 669x902. Rotating between the two inner
  // orientations stays "inner", so it never plays the accordion.
  function sizeClass(w, h) {
    if (foldParam === "off") return "other";
    // iPhone only: iPads (which report a Mac UA) and other tablets never get the fold effects.
    if (foldParam === "auto" && !/iPhone/.test(navigator.userAgent)) return "other";
    if (w <= 440 && h >= 560 && h <= 820) return "outer";
    if (Math.min(w, h) >= 540 && Math.max(w, h) >= 660 && Math.max(w, h) <= 1100) return "inner";
    return "other";
  }

  // A real hinge angle: nothing ships one to the web today. These are the shapes proposed over
  // the years (an angle on the posture object, the old Screen Fold API, the Generic Sensor
  // HingeAngleSensor); if one ever appears it drives the bend directly.
  let realAngle = null;
  function readRealAngle() {
    const dp = navigator.devicePosture;
    for (const v of [dp?.angle, dp?.hingeAngle, screen.fold?.angle]) if (Number.isFinite(v)) return clamp(v, 0, 180);
    return null;
  }
  realAngle = readRealAngle();
  try {
    if (typeof window.HingeAngleSensor === "function") {
      const s = new window.HingeAngleSensor({ frequency: 30 });
      // v57: the sensor reports ~30 times a second even when the hinge is still, and every sync
      // re-bends the whole shelf; only a real change (half a degree, far below what shows) counts.
      s.addEventListener("reading", () => {
        if (!Number.isFinite(s.angle)) return;
        const a = clamp(s.angle, 0, 180);
        if (realAngle != null && Math.abs(a - realAngle) < 0.5) return;
        realAngle = a;
        syncFold(true);
      });
      s.addEventListener("error", () => {});
      s.start();
    }
  } catch {}
  screen.fold?.addEventListener?.("change", () => { realAngle = readRealAngle(); syncFold(true); });

  const fold = { active: false, transient: false, frac: foldFrac, angle: 180, target: 180, vel: 0, source: "none", cls: "" };
  const foldCbs = [];
  let foldRaf = 0;
  const strengthOf = (deg) => clamp((180 - deg) / 90, 0, 1); // 180 flat .. 90 (or tighter) full V
  function foldState() {
    return {
      active: fold.active, transient: fold.transient, frac: fold.frac, source: fold.source,
      angle: fold.angle, target: fold.target, strength: fold.active ? strengthOf(fold.angle) : 0, settling: !!foldRaf,
    };
  }
  const notifyFold = () => { const st = foldState(); foldCbs.forEach((cb) => { try { cb(st); } catch {} }); };

  function syncFold(fromEvent) {
    const p = posture();
    const cls = viewportClass();
    const prev = fold.cls;
    fold.cls = cls;
    const folded = navigator.devicePosture?.type === "folded";
    const wasActive = fold.active;
    let active = false, target = 180, source = "none", from = null, transient = false;
    if (p.mode === "spanned-h") {
      // Every spine crosses a horizontal fold: motion.css shades the crease instead.
    } else if (simAngle != null) {
      active = true; source = "simulated"; target = simAngle;
    } else if (realAngle != null && (p.mode === "spanned-v" || cls !== "other")) {
      active = true; source = "sensor"; target = realAngle;
    } else if (p.mode === "spanned-v") {
      // With the Device Posture API, `continuous` + two segments means opened flat: a gentle bend.
      const flat = navigator.devicePosture?.type === "continuous";
      active = true; source = "segments"; target = folded ? FOLDED_ANGLE : flat ? REST_ANGLE : SPANNED_ANGLE;
    } else if (cls === "inner") {
      active = true; source = folded ? "posture" : "size"; target = folded ? FOLDED_ANGLE : REST_ANGLE;
    }
    fold.active = active;
    fold.transient = transient;
    fold.source = source;
    fold.frac = p.mode === "spanned-v" && p.fold ? (p.fold.x + p.fold.w / 2) / viewW() : foldFrac;
    fold.target = target;
    root.classList.toggle("tbm-unfolded", active && !transient && p.mode !== "spanned-v");
    const animate = fromEvent && !reducedMQ.matches;
    if (from != null && animate) { fold.angle = from; fold.vel = 0; }
    else if (!animate || !wasActive || !active) { fold.angle = target; fold.vel = 0; }
    kickFold();
  }

  // Lightly under-damped spring on the angle (one soft overshoot, settles in ~0.7s).
  function kickFold() {
    notifyFold();
    if (foldRaf || Math.abs(fold.angle - fold.target) < 0.05) {
      if (!foldRaf && fold.transient) { fold.transient = false; fold.active = false; notifyFold(); }
      return;
    }
    let last = performance.now();
    const K = 110, C = 2 * 0.68 * Math.sqrt(K);
    const tick = (t) => {
      const dt = clamp((t - last) / 1000, 0.001, 0.034);
      last = t;
      fold.vel += (-K * (fold.angle - fold.target) - C * fold.vel) * dt;
      fold.angle += fold.vel * dt;
      if (Math.abs(fold.angle - fold.target) < 0.15 && Math.abs(fold.vel) < 2) {
        fold.angle = fold.target; fold.vel = 0; foldRaf = 0;
        if (fold.transient) { fold.transient = false; fold.active = false; }
        notifyFold();
        return;
      }
      notifyFold();
      foldRaf = requestAnimationFrame(tick);
    };
    foldRaf = requestAnimationFrame(tick);
  }

  // Simulation hook (tests, demos): set or clear (null) the fold angle without reloading.
  function setFoldAngle(deg) {
    simAngle = readSim(deg);
    syncFold(true);
  }

  let foldQueued = 0;
  const queueFold = () => { cancelAnimationFrame(foldQueued); foldQueued = requestAnimationFrame(() => syncFold(true)); };
  addEventListener("resize", queueFold);
  addEventListener("orientationchange", queueFold);
  mqH.addEventListener?.("change", queueFold);
  window.viewport?.addEventListener?.("segmentschange", queueFold);
  navigator.devicePosture?.addEventListener?.("change", () => { queuePosture(); queueFold(); });
  syncFold(false);

  /* --------------------- Unfold / fold accordion (v35) ---------------------
   * Why v34's unfold never showed on the device: (1) its size test only knew a wide 4:3-3:2
   * "inner" view, so Pete's 704x1024 portrait inner screen never counted as unfolded; (2) it
   * compared each resize with the previous one, and iOS sends intermediate sizes while it
   * swaps screens, so the cover->inner step was usually lost; (3) it started on the very first
   * resize, while iOS still shows its own blur over the app, so the ~0.7s spring (70 -> 155deg,
   * gentle) finished unseen; (4) a relaunch at the new size skipped it entirely.
   * Now the size CLASS (outer / inner) is only taken once the viewport has settled (~120ms of
   * no change), it is remembered in session/local storage for 60s (so a page re-created at the
   * new size still knows it was folded), and the accordion starts only when the page is visible
   * and two frames have painted. No hinge angle is readable on iOS, so this is an animation of
   * the transition, not a live angle.
   * Unfold (~1.15s): the spines start packed into a tight zig-zag accordion at the fold line
   * (alternating +-68deg yaw, pulled in, pushed back, crease shaded), hold for a beat, then
   * fan out to their places with a soft overshoot, staggered by distance from the fold.
   * Fold (~1.0s): the reverse, briefly, on the cover screen, then it springs back to normal.
   * Debug: ?unfold=1 (or ?unfold=fold) on load, TreeBookMotion.playUnfold() / playFold(). */
  const VP_KEY = "tb.vpclass";
  const ACC_HOLD = 120, ACC_STAGGER = 220, ACC_SPRING = 820;
  let acc = null; // { kind, t0 }
  let accRaf = 0;
  let stableCls = "";
  const readStoredCls = () => {
    for (const st of [sessionStorage, localStorage]) {
      try { const v = JSON.parse(st.getItem(VP_KEY) || "null"); if (v && v.cls) return v; } catch {}
    }
    return null;
  };
  const storeCls = (cls) => {
    const v = JSON.stringify({ cls, t: Date.now() });
    for (const st of [sessionStorage, localStorage]) { try { st.setItem(VP_KEY, v); } catch {} }
  };
  // Spring from 0 to 1 with one ~9% overshoot (u = 0..1).
  const springU = (u) => (u <= 0 ? 0 : u >= 1 ? 1 : 1 - Math.exp(-6 * u) * Math.cos(8 * u));
  const easeOut = (u) => 1 - Math.pow(1 - clamp(u, 0, 1), 3);
  // Compression of one spine (1 = packed into the accordion, 0 = normal, < 0 = slightly spread)
  // at distance `near` (0 at the fold .. 1 at the shelf edge) from the fold line.
  function accAt(near) {
    if (!acc) return 0;
    const t = performance.now() - acc.t0;
    const delay = ACC_STAGGER * clamp(near, 0, 1);
    if (acc.kind === "unfold") return 1 - springU((t - ACC_HOLD - delay) / ACC_SPRING);
    // fold: pack in (edges first), hold, then release back to normal
    const IN = 340, HOLD = 140, OUT = 560;
    const d2 = ACC_STAGGER * 0.6 * (1 - clamp(near, 0, 1));
    if (t < IN + d2) return 0.9 * easeOut((t - d2 * 0.4) / IN);
    if (t < IN + d2 + HOLD) return 0.9;
    return 0.9 * (1 - springU((t - IN - d2 - HOLD) / OUT));
  }
  const accDuration = (kind) => (kind === "unfold" ? ACC_HOLD + ACC_STAGGER + ACC_SPRING : 340 + 132 + 140 + 560);
  function accordion() {
    return acc ? { kind: acc.kind, at: accAt, t: performance.now() - acc.t0 } : null;
  }
  function playAccordion(kind) {
    if (reducedMQ.matches) return false;
    const det = document.getElementById("detail");
    if (det && !det.hidden) return false; // a book is open: the shelf isn't on screen
    cancelAnimationFrame(accRaf);
    acc = { kind, t0: performance.now() };
    root.dataset.tbmAcc = kind;
    const total = accDuration(kind);
    const tick = () => {
      if (!acc) return;
      if (performance.now() - acc.t0 >= total) {
        acc = null; accRaf = 0;
        delete root.dataset.tbmAcc;
        notifyFold();
        return;
      }
      notifyFold();
      accRaf = requestAnimationFrame(tick);
    };
    notifyFold();
    accRaf = requestAnimationFrame(tick);
    return true;
  }
  // Visible + settled + two painted frames, then play.
  function playWhenVisible(kind) {
    const go = () => requestAnimationFrame(() => requestAnimationFrame(() => playAccordion(kind)));
    if (!document.hidden) return go();
    const onVis = () => {
      if (document.hidden) return;
      document.removeEventListener("visibilitychange", onVis);
      go();
    };
    document.addEventListener("visibilitychange", onVis);
    setTimeout(() => document.removeEventListener("visibilitychange", onVis), 4000);
  }
  function classSettled() {
    const cls = sizeClass(viewW(), viewH());
    const prev = stableCls;
    stableCls = cls;
    if (cls !== "other") storeCls(cls);
    if (prev === "outer" && cls === "inner") playWhenVisible("unfold");
    else if (prev === "inner" && cls === "outer") playWhenVisible("fold");
  }
  vpSettleCbs.push(classSettled);
  {
    const prev = readStoredCls();
    stableCls = sizeClass(viewW(), viewH());
    const fresh = prev && Date.now() - prev.t < 60000;
    const urlAcc = (qs.get("unfold") || "").toLowerCase();
    if (urlAcc) {
      setTimeout(() => playWhenVisible(urlAcc === "fold" ? "fold" : "unfold"), 350);
    } else if (fresh && prev.cls === "outer" && stableCls === "inner") {
      setTimeout(() => playWhenVisible("unfold"), 200); // re-created at the new size
    } else if (fresh && prev.cls === "inner" && stableCls === "outer") {
      setTimeout(() => playWhenVisible("fold"), 200);
    }
    if (stableCls !== "other") storeCls(stableCls);
  }

  /* --------------------- Book open / close (cover first) ---------------------
   * Open: the tapped book's front cover swings face-on out of its spine and pops up large over a
   * dimmed shelf (~250ms), holds briefly, then FLIPs to the real cover's place in the book view.
   * The title block slides out sideways from behind it and the rest of the page staggers in.
   * Close is the reverse. Transform/opacity only, one flat element (no shared 3D context). */
  const canAnimate = () => typeof Element.prototype.animate === "function";
  const reduced = () => reducedMQ.matches;

  let run = null;
  let lastTrace = null;

  function cancel() {
    if (run) run.finish();
  }

  const rectOf = (el) => {
    const r = el.getBoundingClientRect();
    return { left: r.left, top: r.top, width: r.width, height: r.height };
  };

  // A large cover centred on the screen that holds `anchor` (one screen of a spanned Duo).
  function stageRect(anchor, aspect, fill = 0.64, maxW = 0.74, cap = 620) {
    let box = { left: 0, top: 0, width: viewW(), height: viewH() };
    const p = posture();
    if (p.segments && anchor) {
      const cx = anchor.left + anchor.width / 2, cy = anchor.top + anchor.height / 2;
      const seg = p.segments.find((s) => cx >= s.x && cx <= s.x + s.w && cy >= s.y && cy <= s.y + s.h) || p.segments[1];
      box = { left: seg.x, top: seg.y, width: seg.w, height: seg.h };
    }
    let h = Math.min(box.height * fill, cap);
    let w = h * aspect;
    if (w > box.width * maxW) { w = box.width * maxW; h = w / aspect; }
    return { left: box.left + (box.width - w) / 2, top: box.top + (box.height - h) / 2, width: w, height: h };
  }

  // FLIP transform for an element laid out at F (transform-origin 0 0) to appear at R. Every
  // keyframe uses the same function list so WebKit and Chromium interpolate them alike.
  const flip = (F, R, turn = 0) =>
    `translate(${(R.left - F.left).toFixed(2)}px, ${(R.top - F.top).toFixed(2)}px) scale(${(R.width / F.width).toFixed(4)}, ${(R.height / F.height).toFixed(4)}) perspective(900px) rotateY(${turn}deg)`;
  // The cover hinged at the spine: edge-on enough to sit in the spine's footprint.
  const SPINE_TURN = 76;
  const spinePose = (S, F) => {
    const k = S.height / F.height;
    return { left: S.left, top: S.top, width: F.width * k, height: S.height };
  };

  function makeFly(F, book, cls = "tbm-fly") {
    const el = document.createElement("div");
    el.className = cls;
    el.setAttribute("aria-hidden", "true");
    el.style.cssText = `left:${F.left}px;top:${F.top}px;width:${F.width}px;height:${F.height}px;background-image:url("${String(book.cover || "").replace(/"/g, "%22")}")`;
    document.body.appendChild(el);
    return el;
  }

  function makeScrim() {
    const el = document.createElement("div");
    el.className = "tbm-scrim";
    el.setAttribute("aria-hidden", "true");
    document.body.appendChild(el);
    return el;
  }

  // Page content in reading order, grouped so the stagger stays ~55ms steps within ~1.1s.
  function contentGroups(detail) {
    const q = (s) => [...detail.querySelectorAll(s)].filter((el) => el.getClientRects().length);
    const items = q(".toc-item");
    return [
      q(".detail-bar, .edit-bar"),
      q(".trunk-card"),
      q(".toc-head"),
      items.slice(0, 2),
      items.slice(2, 4),
      [...items.slice(4, 12), ...q(".notes")],
    ].filter((g) => g.length);
  }

  // Where the title block starts: tucked behind the cover (it slides out sideways, or down when
  // the layout stacks it under the cover).
  function metaOffset(M, F) {
    const beside = M.left >= F.left + F.width - 6;
    const dx = beside ? F.left + F.width * 0.28 - M.left : 0;
    const dy = beside ? 0 : F.top + F.height * 0.45 - M.top;
    return `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px)`;
  }

  function makeRun(cleanup) {
    const anims = [];
    const timers = [];
    const nodes = [];
    let done = false;
    const r = {
      t0: performance.now(),
      add(a) { anims.push(a); return a; },
      node(n) { nodes.push(n); return n; },
      // Scheduled on the document timeline, so steps stay in sync with the animations even
      // when the timeline runs slow (Web Inspector / DevTools animation speed).
      at(ms, fn) {
        let a = null;
        try { a = new Animation(new KeyframeEffect(null, [], { duration: ms }), document.timeline); } catch {}
        if (!a) { const t = setTimeout(fn, ms); timers.push({ cancel: () => clearTimeout(t) }); return; }
        a.onfinish = () => { if (!done) fn(); };
        a.play();
        timers.push(a);
      },
      finish() {
        if (done) return;
        done = true;
        timers.forEach((t) => { try { t.cancel(); } catch {} });
        anims.forEach((a) => { try { a.cancel(); } catch {} });
        nodes.forEach((n) => n.remove());
        if (run === r) run = null;
        cleanup();
        document.dispatchEvent(new CustomEvent("tbm:settled"));
      },
    };
    return r;
  }

  const slotOf = (spineEl) => spineEl?.closest?.(".slot") || null;
  const EASE_OUT = "cubic-bezier(.2,.8,.2,1)";
  const EASE_POP = "cubic-bezier(.3,1.32,.5,1)";
  const EASE_GLIDE = "cubic-bezier(.45,.05,.2,1)";
  const EASE_SLIDE = "cubic-bezier(.22,1.16,.36,1)";

  /* v36: covers are decoded ahead of the open animation (spine pointerdown, and an idle warm-up
   * of every cover after the shelf loads), so the popped-up cover is never a blank frame. The
   * Image objects are kept so the decoded bitmap stays in WebKit's memory cache. */
  const COVER_WAIT_MS = 250;
  const coverImgs = new Map(); // url -> { img, ok, p }
  function preloadCover(url) {
    if (!url) return Promise.reject(new Error("no cover"));
    let c = coverImgs.get(url);
    if (c) return c.p;
    const img = new Image();
    img.decoding = "async";
    img.src = url;
    c = { img, ok: false, p: null };
    c.p = (img.decode ? img.decode() : new Promise((res, rej) => { img.onload = res; img.onerror = rej; }))
      .then(() => { c.ok = true; }, (err) => { coverImgs.delete(url); throw err; });
    coverImgs.set(url, c);
    return c.p;
  }
  function coverReady(url) {
    return !url || !!coverImgs.get(url)?.ok;
  }
  // Decode every cover (~320x500, ~0.6MB each decoded) one at a time while the browser is idle.
  function warmCovers(urls) {
    const list = (urls || []).filter(Boolean);
    const step = () => {
      const url = list.shift();
      if (!url) return;
      preloadCover(url).catch(() => {}).finally(() => idle(step));
    };
    const idle = (fn) => (window.requestIdleCallback ? requestIdleCallback(fn, { timeout: 1500 }) : setTimeout(fn, 120));
    idle(step);
  }

  function openBook({ spineEl, book, detail, shelf, onDone }) {
    cancel();
    closeZoom(true);
    const cover = detail.querySelector(".cover3d");
    const meta = detail.querySelector(".pane-left .meta");
    const face = spineEl?.querySelector?.(".spine-face") || spineEl;
    const F = cover ? rectOf(cover) : null;
    const S = face ? rectOf(face) : null;
    const slot = slotOf(spineEl);
    const onScreen = S && S.width > 1 && S.height > 20 && S.left < viewW() && S.left + S.width > 0;
    detail.classList.add("tbm-busy");

    const r = makeRun(() => {
      if (cover) cover.style.visibility = "";
      slot?.classList.remove("tbm-lifted-out");
      shelf?.classList.remove("tbm-shelf-recede");
      detail.classList.remove("tbm-busy");
      if (lastTrace && lastTrace.run === r) lastTrace.total = Math.round(performance.now() - r.t0);
      onDone?.();
    });
    run = r;
    lastTrace = { kind: "open", run: r, reduced: reduced() };

    const crossFade = () => {
      r.add(detail.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 180, easing: "ease-out", fill: "both" }));
      r.at(200, () => r.finish());
      return r;
    };
    // Reduced motion (or nothing to fly): a quick cross-fade.
    if (reduced() || !F || !F.width || !F.height) return crossFade();

    // v36: never fly a blank cover. Wait (briefly) for the image to be decoded; the book view is
    // held invisible meanwhile so the shelf stays put. Not decoded in time: skip the pop, fade.
    if (!coverReady(book.cover)) {
      lastTrace.waitedForCover = true;
      const hold = detail.animate([{ opacity: 0 }, { opacity: 0 }], { duration: 1e6, fill: "both" });
      r.add(hold);
      Promise.race([
        preloadCover(book.cover).then(() => true, () => false),
        new Promise((res) => setTimeout(() => res(false), COVER_WAIT_MS)),
      ]).then((ok) => {
        if (run !== r) return;
        hold.cancel();
        lastTrace.coverDecoded = ok;
        if (ok) flyOpen(); else crossFade();
      });
      return r;
    }
    flyOpen();
    return r;

    function flyOpen() {
    const POP = 250, HOLD = 270, FLY = 330;
    const FLY_AT = POP + HOLD; // 520
    const LAND = FLY_AT + FLY; // 850
    const B = stageRect(onScreen ? S : null, F.width / F.height);
    const start = onScreen ? spinePose(S, F) : { left: B.left + B.width * 0.4, top: B.top + B.height * 0.1, width: B.width * 0.2, height: B.height * 0.8 };

    const scrim = r.node(makeScrim());
    const fly = r.node(makeFly(F, book));
    cover.style.visibility = "hidden";
    slot?.classList.add("tbm-lifted-out");
    shelf?.classList.add("tbm-shelf-recede");

    r.add(scrim.animate(
      [{ opacity: 0 }, { opacity: 1, offset: 0.35 }, { opacity: 1, offset: 0.75 }, { opacity: 0 }],
      { duration: LAND, easing: "linear", fill: "both" }
    ));
    const flight = r.add(fly.animate(
      [
        { transform: flip(F, start, SPINE_TURN), opacity: 0.6, offset: 0, easing: EASE_POP },
        { transform: flip(F, B, 0), opacity: 1, offset: POP / LAND },
        { transform: flip(F, B, 0), offset: FLY_AT / LAND, easing: EASE_GLIDE },
        { transform: flip(F, F, 0), opacity: 1, offset: 1 },
      ],
      { duration: LAND, fill: "both" }
    ));
    flight.finished.then(() => {
      if (lastTrace?.run !== r) return;
      lastTrace.fly = rectOf(fly);
      lastTrace.cover = rectOf(cover);
      lastTrace.land = Math.round(performance.now() - r.t0);
    }, () => {});

    // The book view fades in under the cover as it starts to travel.
    r.add(detail.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 240, delay: FLY_AT - 10, easing: "ease-out", fill: "both" }));
    // Title block: out from behind the cover, sideways, with a little overshoot.
    if (meta) {
      const M = rectOf(meta);
      lastTrace.metaNatural = M;
      const m = r.add(meta.animate(
        [{ transform: metaOffset(M, F), opacity: 0 }, { opacity: 1, offset: 0.35 }, { transform: "translate(0px, 0px)", opacity: 1 }],
        { duration: 380, delay: FLY_AT + 90, easing: EASE_SLIDE, fill: "both" }
      ));
      m.finished.then(() => { if (lastTrace?.run === r) lastTrace.meta = rectOf(meta); }, () => {});
    }
    contentGroups(detail).forEach((g, k) => g.forEach((el) => r.add(el.animate(
      [{ opacity: 0, transform: "translateY(14px)" }, { opacity: 1, transform: "translateY(0px)" }],
      { duration: 260, delay: FLY_AT + 40 + k * 55, easing: EASE_OUT, fill: "both" }
    ))));
    const END = FLY_AT + 40 + 5 * 55 + 260;
    r.at(Math.max(LAND, END) + 20, () => r.finish());
    }
  }

  function closeBook({ spineEl, book, detail, shelf, onDone }) {
    cancel();
    closeZoom(true);
    const cover = detail.querySelector(".cover3d");
    const meta = detail.querySelector(".pane-left .meta");
    const face = spineEl?.querySelector?.(".spine-face") || spineEl;
    const slot = slotOf(spineEl);
    detail.classList.add("tbm-busy");

    const r = makeRun(() => {
      if (cover) cover.style.visibility = "";
      slot?.classList.remove("tbm-lifted-out");
      shelf?.classList.remove("tbm-shelf-recede");
      detail.classList.remove("tbm-busy");
      if (lastTrace && lastTrace.run === r) lastTrace.total = Math.round(performance.now() - r.t0);
      onDone?.();
    });
    run = r;
    lastTrace = { kind: "close", run: r, reduced: reduced() };

    let F = cover ? rectOf(cover) : null;
    if (reduced() || !F || !F.width || !face) {
      r.add(detail.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 170, easing: "ease-in", fill: "forwards" }));
      r.at(190, () => r.finish());
      return r;
    }
    // Scrolled away: fly from where the cover sits at the top of the page.
    if (F.top + F.height < 0 || F.top > viewH()) {
      const scrolled = (detail.querySelector("#detail-inner")?.scrollTop || 0) + (cover.closest(".pane")?.scrollTop || 0);
      F = { ...F, top: F.top + scrolled };
    }
    const S = rectOf(face);
    const onScreen = S.width > 1 && S.height > 20 && S.left < viewW() && S.left + S.width > 0;
    const end = onScreen ? spinePose(S, F) : { left: F.left + F.width * 0.4, top: F.top, width: F.width * 0.2, height: F.height };

    const fly = r.node(makeFly(F, book));
    cover.style.visibility = "hidden";
    slot?.classList.add("tbm-lifted-out");
    shelf?.classList.add("tbm-shelf-recede");

    const groups = contentGroups(detail).reverse();
    groups.forEach((g, k) => g.forEach((el) => r.add(el.animate(
      [{ opacity: 1, transform: "translateY(0px)" }, { opacity: 0, transform: "translateY(10px)" }],
      { duration: 170, delay: k * 35, easing: "ease-in", fill: "forwards" }
    ))));
    if (meta) {
      const M = rectOf(meta);
      r.add(meta.animate(
        [{ transform: "translate(0px, 0px)", opacity: 1 }, { opacity: 1, offset: 0.55 }, { transform: metaOffset(M, F), opacity: 0 }],
        { duration: 260, delay: 60, easing: "cubic-bezier(.5,0,.75,.4)", fill: "forwards" }
      ));
    }
    const FLY_AT = 280, FLY = 440;
    r.add(detail.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 220, delay: FLY_AT, easing: "ease-in-out", fill: "forwards" }));
    const flight = r.add(fly.animate(
      [
        { transform: flip(F, F, 0), opacity: 1 },
        { transform: flip(F, end, SPINE_TURN * 0.6), opacity: 1, offset: 0.8 },
        { transform: flip(F, end, SPINE_TURN), opacity: 0 },
      ],
      { duration: FLY, delay: FLY_AT, easing: "cubic-bezier(.4,0,.2,1)", fill: "both" }
    ));
    flight.finished.then(() => { if (lastTrace?.run === r) lastTrace.land = Math.round(performance.now() - r.t0); }, () => {});
    r.at(FLY_AT + 120, () => shelf?.classList.remove("tbm-shelf-recede"));
    r.at(FLY_AT + FLY * 0.82, () => slot?.classList.remove("tbm-lifted-out"));
    r.at(FLY_AT + FLY + 20, () => r.finish());
    return r;
  }

  /* --------------------------- Enlarged cover ---------------------------
   * Tap the cover in the book view: it FLIPs up to a large centred cover over a scrim. Tapping it
   * again, tapping the scrim or Escape FLIPs it back. A real modal dialog with focus kept inside. */
  let zoom = null;

  function zoomCover({ coverEl, book }) {
    if (zoom || !coverEl) return;
    const F = rectOf(coverEl);
    if (!F.width || !F.height) return;
    const B = stageRect(F, F.width / F.height, 0.84, 0.9, 1100);
    const label = `Cover of ${book.title}${book.author ? " by " + book.author : ""}`;
    const wrap = document.createElement("div");
    wrap.className = "tbm-zoom";
    wrap.setAttribute("role", "dialog");
    wrap.setAttribute("aria-modal", "true");
    wrap.setAttribute("aria-label", label);
    wrap.innerHTML = `<div class="tbm-zoom-scrim"></div><button type="button" class="tbm-zoom-cover" aria-label="Close enlarged cover"><img alt=""></button>`;
    const big = wrap.querySelector(".tbm-zoom-cover");
    const img = big.querySelector("img");
    img.alt = label;
    img.src = book.cover || "";
    big.style.cssText = `left:${B.left}px;top:${B.top}px;width:${B.width}px;height:${B.height}px`;
    document.body.appendChild(wrap);
    coverEl.style.visibility = "hidden";
    coverEl.setAttribute("aria-expanded", "true");

    const z = { wrap, big, coverEl, B, anims: [], closing: false };
    zoom = z;
    const scrim = wrap.querySelector(".tbm-zoom-scrim");
    if (reduced()) {
      z.anims.push(wrap.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 150, easing: "ease-out" }));
    } else {
      z.anims.push(scrim.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 300, easing: "ease-out" }));
      z.anims.push(big.animate(
        [{ transform: flip(B, F, 0) }, { transform: flip(B, B, 0) }],
        { duration: 360, easing: "cubic-bezier(.25,1.12,.4,1)" }
      ));
    }
    const dismiss = (e) => { e.preventDefault(); closeZoom(); };
    big.addEventListener("click", dismiss);
    scrim.addEventListener("click", dismiss);
    z.onKey = (e) => {
      if (e.key === "Escape" || e.key === "Backspace") { e.preventDefault(); e.stopImmediatePropagation(); closeZoom(); }
      else if (e.key === "Tab") { e.preventDefault(); e.stopImmediatePropagation(); big.focus({ preventScroll: true }); }
    };
    document.addEventListener("keydown", z.onKey, true);
    big.focus({ preventScroll: true });
  }

  function closeZoom(instant) {
    const z = zoom;
    if (!z || (z.closing && !instant)) return;
    z.closing = true;
    const done = () => {
      if (zoom !== z) return;
      zoom = null;
      document.removeEventListener("keydown", z.onKey, true);
      z.anims.forEach((a) => { try { a.cancel(); } catch {} });
      z.wrap.remove();
      document.dispatchEvent(new CustomEvent("tbm:settled"));
      z.coverEl.style.visibility = "";
      z.coverEl.setAttribute("aria-expanded", "false");
      if (!instant && z.coverEl.isConnected) z.coverEl.focus({ preventScroll: true });
    };
    if (instant) return done();
    const F = rectOf(z.coverEl);
    const fill = { fill: "forwards" };
    if (reduced() || !F.width) {
      const a = z.wrap.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 140, easing: "ease-in", ...fill });
      z.anims.push(a);
      a.finished.then(done, done);
      return;
    }
    z.anims.push(z.wrap.querySelector(".tbm-zoom-scrim").animate([{ opacity: 1 }, { opacity: 0 }], { duration: 260, easing: "ease-in", ...fill }));
    const a = z.big.animate([{ transform: flip(z.B, z.B, 0) }, { transform: flip(z.B, F, 0) }], { duration: 280, easing: "cubic-bezier(.4,0,.2,1)", ...fill });
    z.anims.push(a);
    a.finished.then(done, done);
  }

  window.TreeBookMotion = {
    viewport: () => ({ ...app }),
    syncViewport: queueViewport,
    onViewportChange: (cb) => vpCbs.push(cb),
    onViewportSettle: (cb) => vpSettleCbs.push(cb),
    posture,
    onPostureChange: (cb) => postureCbs.push(cb),
    foldState,
    onFoldChange: (cb) => foldCbs.push(cb),
    setFoldAngle,
    accordion,
    playUnfold: () => playAccordion("unfold"),
    playFold: () => playAccordion("fold"),
    sizeClass: () => sizeClass(viewW(), viewH()),
    canAnimate,
    openBook,
    closeBook,
    preloadCover: (url) => { preloadCover(url).catch(() => {}); },
    warmCovers,
    cancel,
    zoomCover,
    closeZoom,
    isZoomOpen: () => !!zoom,
    get lastTrace() {
      if (!lastTrace) return null;
      const { run: _r, ...t } = lastTrace;
      return { ...t, running: run !== null && run === _r };
    },
  };
})();
