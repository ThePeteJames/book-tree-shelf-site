/* Tree Book motion: foldable posture detection + the physical "pull out, swing open" book
 * choreography. Vanilla, no dependencies. app.js talks to it through window.TreeBookMotion and
 * falls back to its own transitions if this file is missing.
 *
 *  - posture(): { mode: "single" | "spanned-v" | "spanned-h", fold, segments }
 *      spanned-v = two screens side by side (vertical hinge, Duo held like a book)
 *      spanned-h = two screens stacked (horizontal hinge, Duo held like a laptop)
 *  - onPostureChange(cb): fires when spanning/unspanning or rotating changes the posture.
 *  - openBook / closeBook: Web Animations choreography from a shelf spine to the open book.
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
  const viewW = () => document.documentElement.clientWidth || innerWidth;
  const viewH = () => document.documentElement.clientHeight || innerHeight;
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

  /* ------------------------- Book choreography ------------------------- */
  // A temporary 3D book (spine, front board, pages) flies from the shelf to a "closed book"
  // rect, then its front board swings open about the spine. On a spanned Duo the spine sits on
  // the fold, so the board swings across the hinge onto the other screen.
  const canAnimate = () =>
    !reducedMQ.matches && typeof Element.prototype.animate === "function";

  let run = null;

  function cancel() {
    if (run) run.finish(true);
  }

  function openGeometry() {
    const vw = viewW();
    const vh = viewH();
    const p = posture();
    if (p.mode === "spanned-v") {
      const s1 = p.segments[1];
      const hinge = p.fold.x + p.fold.w / 2;
      let H = Math.min(s1.h * 0.84, 900);
      const W = Math.min(H * 0.66, s1.x + s1.w - hinge - 28);
      H = Math.min(H, W / 0.6);
      return { mode: p.mode, axis: "y", W, H, left: hinge, top: s1.y + (s1.h - H) / 2, ox: hinge, oy: s1.y + s1.h / 2 };
    }
    if (p.mode === "spanned-h") {
      const s1 = p.segments[1];
      const hinge = p.fold.y + p.fold.h / 2;
      let H = Math.min(s1.y + s1.h - hinge - 32, 760);
      const W = Math.min(H * 0.66, s1.w - 64);
      H = Math.min(H, W / 0.6);
      return { mode: p.mode, axis: "x", W, H, left: (vw - W) / 2, top: hinge, ox: vw / 2, oy: hinge };
    }
    const W = Math.max(90, Math.min((vw - 40) / 2, vh * 0.58 * 0.66, 300));
    const H = W / 0.66;
    return { mode: p.mode, axis: "y", W, H, left: vw / 2, top: (vh - H) / 2, ox: vw / 2, oy: vh / 2 };
  }

  function buildBook(book, spineEl, g) {
    const s = book.spine || {};
    const t = book.theme || {};
    const face = spineEl?.querySelector(".spine-face");
    const r = (face || spineEl)?.getBoundingClientRect?.();
    const onScreen = r && r.width > 2 && r.height > 20 && r.right > 0 && r.left < viewW() && r.bottom > 0 && r.top < viewH();
    const spine = onScreen
      ? { cx: r.left + r.width / 2, cy: r.top + r.height / 2, w: r.width, h: r.height }
      : { cx: g.left + g.W / 2, cy: g.top + g.H / 2, w: g.W * 0.18, h: g.H * 0.7 };
    const scale = spine.h / g.H;
    const D = clamp(spine.w / scale, 18, g.W * 0.4);
    const trunk = String(book.trunk || "").split(/(?<=[.!?])\s/).slice(0, 2).join(" ");

    const stage = document.createElement("div");
    stage.className = "tbm-stage";
    stage.setAttribute("aria-hidden", "true");
    stage.style.perspectiveOrigin = `${g.ox}px ${g.oy}px`;
    stage.innerHTML = `
      <div class="tbm-book tbm-axis-${g.axis}" style="left:${g.left}px;top:${g.top}px;width:${g.W}px;height:${g.H}px;--d:${D}px;--sbg:${s.bg || "#333"};--sfg:${s.fg || "#fff"};--tbg:${t.bg || "#222"};--tfg:${t.fg || "#fff"};--tacc:${t.accent || s.accent || "#f0b44c"}">
        <div class="tbm-back"></div>
        <div class="tbm-edge"></div>
        <div class="tbm-page">
          <p class="tbm-page-label">Trunk</p>
          <p class="tbm-page-text">${esc(trunk)}</p>
          <i class="tbm-page-shade"></i>
        </div>
        <div class="tbm-spine" style="--w:${D}px">${face ? face.innerHTML : ""}</div>
        <div class="tbm-cover">
          <div class="tbm-cover-front" style="background-image:url('${esc(book.cover)}')"></div>
          <div class="tbm-cover-back">
            <span class="tbm-cover-kind">${book.kind === "essay" ? "Essay" : "Book"}${book.year ? " · " + esc(String(book.year)) : ""}</span>
            <span class="tbm-cover-title">${esc(book.title)}</span>
            <span class="tbm-cover-author">${esc(book.author)}</span>
          </div>
        </div>
      </div>`;
    document.body.appendChild(stage);
    const el = stage.firstElementChild;
    const dx = spine.cx - (g.left + g.W / 2);
    const dy = spine.cy - (g.top + g.H / 2);
    const spineOn = (z = 0, k = 1, lift = 0) =>
      `translate3d(${dx}px, ${dy - lift}px, ${z}px) scale(${scale * k}) rotateY(90deg) translateX(${g.W / 2}px)`;
    const closed = "translate3d(0px, 0px, 0px) scale(1) rotateY(0deg) translateX(0px)";
    const rot = g.axis === "y" ? "rotateY" : "rotateX";
    const sign = g.axis === "y" ? -1 : 1;
    const board = (deg) => `translateZ(${D / 2}px) ${rot}(${sign * deg}deg)`;
    return {
      stage,
      el,
      cover: el.querySelector(".tbm-cover"),
      shade: el.querySelector(".tbm-page-shade"),
      spineOn,
      closed,
      board,
      spineH: spine.h,
    };
  }

  function slotOf(spineEl) {
    return spineEl?.closest?.(".slot") || null;
  }

  function makeRun(parts, cleanup) {
    const anims = [];
    const timers = [];
    let done = false;
    const r = {
      anims,
      add(a) { anims.push(a); return a; },
      at(ms, fn) { timers.push(setTimeout(fn, ms)); },
      finish() {
        if (done) return;
        done = true;
        timers.forEach(clearTimeout);
        anims.forEach((a) => { try { a.cancel(); } catch {} });
        parts?.stage.remove();
        cleanup();
        if (run === r) run = null;
      },
    };
    return r;
  }

  const EASE_OUT = "cubic-bezier(.2,.8,.2,1)";
  const EASE_SWING = "cubic-bezier(.55,.02,.3,1)";

  /**
   * Shelf spine -> pulled out toward the viewer -> turns face-on -> front board swings open
   * about the spine (across the hinge when spanned) -> detail content staggers in.
   */
  function openBook({ spineEl, book, detail, shelf, onDone }) {
    cancel();
    const g = openGeometry();
    const parts = buildBook(book, spineEl, g);
    const slot = slotOf(spineEl);
    if (slot) slot.classList.add("tbm-lifted-out");
    shelf?.classList.add("tbm-shelf-recede");
    detail.classList.add("tbm-hold");
    detail.classList.remove("tbm-stagger");

    const r = makeRun(parts, () => {
      slot?.classList.remove("tbm-lifted-out");
      shelf?.classList.remove("tbm-shelf-recede");
      detail.classList.remove("tbm-hold");
      onDone?.();
    });
    run = r;

    const FLY = 560;
    const SWING_AT = 470;
    const SWING = 580;
    r.add(parts.el.animate(
      [
        { transform: parts.spineOn(0, 1), offset: 0 },
        { transform: parts.spineOn(110, 1.04, parts.spineH * 0.05), offset: 0.3, easing: "cubic-bezier(.45,.05,.2,1)" },
        { transform: parts.closed, offset: 1 },
      ],
      { duration: FLY, easing: "cubic-bezier(.25,.7,.3,1)", fill: "both" }
    ));
    r.add(parts.cover.animate(
      [
        { transform: parts.board(0) },
        { transform: parts.board(186), offset: 0.84 },
        { transform: parts.board(180) },
      ],
      { duration: SWING, delay: SWING_AT, easing: EASE_SWING, fill: "both" }
    ));
    r.add(parts.shade.animate([{ opacity: 0.55 }, { opacity: 0 }], { duration: SWING, delay: SWING_AT, easing: "ease-out", fill: "both" }));
    // The page behind fades to the book's theme colour (the reference's colour wash).
    r.add(detail.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 380, delay: 120, easing: "ease-out", fill: "both" }));
    const handoff = SWING_AT + SWING - 230;
    r.at(handoff, () => {
      detail.classList.remove("tbm-hold");
      detail.classList.add("tbm-stagger");
      r.add(parts.stage.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 260, easing: "ease-in", fill: "both" }));
    });
    r.at(handoff + 280, () => r.finish());
    setTimeout(() => detail.classList.remove("tbm-stagger"), handoff + 1100);
    return r;
  }

  /** The reverse: content folds away, the board swings shut, the book slides back into its slot. */
  function closeBook({ spineEl, book, detail, shelf, onDone }) {
    cancel();
    detail.classList.remove("tbm-stagger");
    const g = openGeometry();
    const parts = buildBook(book, spineEl, g);
    const slot = slotOf(spineEl);
    if (slot) slot.classList.add("tbm-lifted-out");
    shelf?.classList.add("tbm-shelf-recede");
    detail.classList.add("tbm-hold", "tbm-closing");

    const r = makeRun(parts, () => {
      slot?.classList.remove("tbm-lifted-out");
      shelf?.classList.remove("tbm-shelf-recede");
      detail.classList.remove("tbm-hold", "tbm-closing");
      onDone?.();
    });
    run = r;

    const SWING = 460;
    const FLY_AT = 470;
    const FLY = 500;
    r.add(parts.stage.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 160, easing: "ease-out", fill: "both" }));
    r.add(parts.cover.animate(
      [{ transform: parts.board(180) }, { transform: parts.board(0) }],
      { duration: SWING, delay: 90, easing: "cubic-bezier(.5,0,.25,1)", fill: "both" }
    ));
    r.add(parts.shade.animate([{ opacity: 0 }, { opacity: 0.55 }], { duration: SWING, delay: 90, fill: "both" }));
    r.add(detail.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 260, delay: 380, easing: "ease-in-out", fill: "both" }));
    r.add(parts.el.animate(
      [
        { transform: parts.closed },
        { transform: parts.spineOn(110, 1.04, parts.spineH * 0.05), offset: 0.68, easing: "cubic-bezier(.4,0,.2,1)" },
        { transform: parts.spineOn(0, 1) },
      ],
      { duration: FLY, delay: FLY_AT, easing: "cubic-bezier(.45,.05,.3,1)", fill: "both" }
    ));
    r.at(FLY_AT + FLY * 0.55, () => shelf?.classList.remove("tbm-shelf-recede"));
    r.at(FLY_AT + FLY + 10, () => r.finish());
    return r;
  }

  window.TreeBookMotion = { posture, onPostureChange: (cb) => postureCbs.push(cb), canAnimate, openBook, closeBook, cancel };
})();
