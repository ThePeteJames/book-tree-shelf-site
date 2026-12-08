(() => {
  "use strict";

  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = (s = "") =>
    String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  const reducedMQ = matchMedia("(prefers-reduced-motion: reduce)");
  let reduceMotion = reducedMQ.matches;
  reducedMQ.addEventListener?.("change", (e) => { reduceMotion = e.matches; });

  const LEAF_ICON =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 4C11 4 5 8.5 5 15c0 1.6.4 3 1 4.1C8 14 12 10.5 16 9c-3.4 2.2-6.4 5.6-8.2 10.4.8.4 1.8.6 2.9.6C17 20 20 13 20 4z"/></svg>';
  const SPEAK_ICON =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M11 5L6 9H3v6h3l5 4V5zm4.5 3.5a5 5 0 0 1 0 7m2.8-9.8a9 9 0 0 1 0 12.6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

  const appShell = $("#app-shell");
  const shelf = $("#shelf");
  const now = $("#now");
  const detail = $("#detail");
  const detailInner = $("#detail-inner");
  const detailGrid = $("#detail-grid");
  const detailScrim = $("#detail-scrim");

  let books = [];
  let slots = [];
  let slotBtns = [];
  let slotCenters = [];
  let slotLastZ = [];
  let slotParked = [];
  let cachedShelfWidth = 0;
  let cachedFocusX = 0;
  let shelfTrack = null;
  let shelfX = 0;
  let shelfVel = 0; // px/ms
  let shelfTargetX = 0;
  let current = -1;
  let openIdx = -1;
  let activeBranch = 0;
  let leavesOpen = false;
  let lastFocus = null;
  let shelfDidDrag = false;
  let caughtMovingShelf = false;
  let lastShelfDragAt = 0;
  let lastShelfCatchAt = 0;
  let shelfAnimRaf = 0;
  let detailSpringRaf = 0;
  let activeSWReg = null;

  // Apple UIScrollView physics constants
  const DECEL_RATE = 0.998; // UIScrollView.DecelerationRate.normal (per ms)
  const DECEL_COEFF = DECEL_RATE / (1 - DECEL_RATE); // 499 ms
  const NEG_LN_DECEL = -Math.log(DECEL_RATE); // ~0.0020020027 ms^-1
  const RUBBER_C = 0.55; // Apple UIScrollView rubber-band constant

  function rubberBand(overshoot, dim) {
    if (overshoot <= 0 || dim <= 0) return 0;
    return (1 - 1 / ((overshoot * RUBBER_C) / dim + 1)) * dim;
  }

  function invRubberBand(stretched, dim) {
    if (stretched <= 0 || dim <= 0) return 0;
    const clamped = Math.min(stretched, dim * 0.985);
    return (dim * clamped) / (RUBBER_C * (dim - clamped));
  }

  /* ------------------------ Platform detection ------------------------ */
  const isIOS = () =>
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const isStandalone = () =>
    matchMedia("(display-mode: standalone)").matches ||
    matchMedia("(display-mode: window-controls-overlay)").matches ||
    navigator.standalone === true;

  /* --------------------- Toast & offline status ----------------------- */
  let statusToastTimer = 0;
  function showToast(msg, ms = 2200) {
    const el = $("#status-toast");
    if (!el) return;
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(statusToastTimer);
    statusToastTimer = setTimeout(() => { el.hidden = true; }, ms);
  }

  function syncOnlineBadge() {
    const pill = $("#offline-pill");
    if (pill) pill.hidden = navigator.onLine !== false;
  }
  addEventListener("online", () => {
    syncOnlineBadge();
    navigator.serviceWorker?.controller?.postMessage({ type: "CHECK_BOOKS" });
  });
  addEventListener("offline", syncOnlineBadge);
  syncOnlineBadge();

  /* ----------------------------- Haptics ------------------------------ */
  let lastHapticAt = 0;
  const iosSwitchLabel = $("#ios-haptic-label");
  function haptic(kind = "tick") {
    if (reduceMotion) return;
    const t = performance.now();
    if (kind === "tick" && t - lastHapticAt < 45) return;
    lastHapticAt = t;
    try {
      if (typeof navigator.vibrate === "function") {
        const pat = kind === "medium" ? [16, 24, 16] : kind === "light" ? 14 : 8;
        navigator.vibrate(pat);
        return;
      }
      if (iosSwitchLabel && navigator.maxTouchPoints > 0) {
        iosSwitchLabel.click();
      }
    } catch {
      // Ignore haptic errors on restricted platforms
    }
  }

  /* -------------- Local Progress (IndexedDB + localStorage) ----------- */
  const LS_KEY = "tb-progress-v1";
  const DB_NAME = "tree-book-db";
  const DB_STORE = "kv";

  const state = loadInitialState();
  let idbPromise = null;
  let persistRequested = false;

  function loadInitialState() {
    const fallback = { books: {}, meta: { wakeLock: true, a2hsDismissed: false, lastBookId: "" } };
    try {
      const raw = localStorage.getItem(LS_KEY);
      if (!raw) return fallback;
      const parsed = JSON.parse(raw);
      return {
        books: parsed && typeof parsed.books === "object" ? parsed.books : {},
        meta: { ...fallback.meta, ...(parsed && parsed.meta ? parsed.meta : {}) }
      };
    } catch {
      return fallback;
    }
  }

  function openIDB() {
    if (idbPromise) return idbPromise;
    if (typeof indexedDB === "undefined") return Promise.resolve(null);
    idbPromise = new Promise((resolve) => {
      try {
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(DB_STORE)) {
            db.createObjectStore(DB_STORE);
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
    return idbPromise;
  }

  async function hydrateFromIDB() {
    const db = await openIDB();
    if (!db) return;
    try {
      const saved = await new Promise((resolve) => {
        const tx = db.transaction(DB_STORE, "readonly");
        const req = tx.objectStore(DB_STORE).get("state");
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      });
      if (saved && saved.books) {
        for (const [id, entry] of Object.entries(saved.books)) {
          const cur = state.books[id] || {};
          state.books[id] = {
            openedAt: Math.max(cur.openedAt || 0, entry.openedAt || 0) || undefined,
            branches: [...new Set([...(cur.branches || []), ...(entry.branches || [])])],
            leaves: [...new Set([...(cur.leaves || []), ...(entry.leaves || [])])],
            recall: cur.recall !== undefined ? cur.recall : (entry.recall || "")
          };
        }
        state.meta = { ...state.meta, ...(saved.meta || {}) };
        persistLocalOnly();
        refreshShelfProgressUI();
      }
    } catch {
      // Fallback to localStorage copy
    }
  }

  function persistLocalOnly() {
    try {
      localStorage.setItem(LS_KEY, JSON.stringify(state));
    } catch {
      // Quota or private mode
    }
  }

  async function saveState() {
    persistLocalOnly();
    if (!persistRequested && navigator.storage?.persist) {
      persistRequested = true;
      navigator.storage.persisted()
        .then((already) => (already ? true : navigator.storage.persist()))
        .catch(() => {});
    }
    const db = await openIDB();
    if (!db) return;
    try {
      const tx = db.transaction(DB_STORE, "readwrite");
      tx.objectStore(DB_STORE).put(structuredClone(state), "state");
    } catch {
      // Ignore IDB write error
    }
  }

  function getBookProgress(bookId) {
    if (!state.books[bookId]) {
      state.books[bookId] = { branches: [], leaves: [], recall: "" };
    }
    return state.books[bookId];
  }

  function markBookOpened(bookId) {
    const p = getBookProgress(bookId);
    p.openedAt = Date.now();
    state.meta.lastBookId = bookId;
    saveState();
    updateAppBadge();
    refreshShelfProgressUI();
  }

  function markBranchSeen(bookId, branchIdx, withLeaves = false) {
    const p = getBookProgress(bookId);
    if (!p.branches.includes(branchIdx)) p.branches.push(branchIdx);
    if (withLeaves && !p.leaves.includes(branchIdx)) p.leaves.push(branchIdx);
    saveState();
    const tab = $("#tab-" + branchIdx);
    if (tab && !tab.querySelector(".seen-dot")) {
      tab.insertAdjacentHTML("beforeend", '<span class="seen-dot" aria-hidden="true"></span>');
    }
  }

  function updateAppBadge() {
    if (!books.length) return;
    const unread = books.filter((b) => !state.books[b.id]?.openedAt).length;
    try {
      if (unread > 0 && typeof navigator.setAppBadge === "function") {
        Promise.resolve(navigator.setAppBadge(unread)).catch(() => {});
      } else if (unread === 0 && typeof navigator.clearAppBadge === "function") {
        Promise.resolve(navigator.clearAppBadge()).catch(() => {});
      }
    } catch {
      // Ignore badging permission errors
    }
  }

  function refreshShelfProgressUI() {
    if (!books.length) return;
    const countEl = $("#count");
    if (countEl) {
      countEl.textContent = `${books.length} ${books.length === 1 ? "book" : "books"}`;
    }
    slots.forEach((slot, i) => {
      const b = books[i];
      if (!b) return;
      const spine = slot.querySelector(".spine-face");
      if (!spine) return;
      const dot = spine.querySelector(".spine-unread");
      const isUnread = !state.books[b.id]?.openedAt;
      if (isUnread && !dot) {
        spine.insertAdjacentHTML("afterbegin", '<span class="spine-unread" aria-hidden="true"></span>');
      } else if (!isUnread && dot) {
        dot.remove();
      }
    });
    if (current >= 0) showNow(true);
  }

  /* ---------------------- Data Loading & Init ------------------------- */
  hydrateFromIDB();

  fetch("books.json")
    .then((r) => r.json())
    .then((data) => {
      books = data.books || [];
      buildShelf({ skipAutoCenter: true });
      updateAppBadge();
      handleLaunchParams();
      const parsed = parseHash();
      const routeIdx = parsed ? books.findIndex((b) => b.id === parsed.id) : -1;
      const startIdx = routeIdx >= 0 ? routeIdx : Math.max(0, Math.floor((books.length - 1) / 2));
      centerOn(startIdx, true);
      route();
    })
    .catch((err) => {
      now.innerHTML =
        '<div class="t">Could not load books.json</div><div class="a">' + esc(err.message) + "</div>";
    });

  /* --------------------------- Bookshelf ------------------------------ */
  function buildShelf(opts = {}) {
    shelf.innerHTML = "";
    const track = document.createElement("div");
    track.className = "shelf-track";
    track.id = "shelf-track";

    books.forEach((b, i) => {
      const s = b.spine || {};
      const isUnread = !state.books[b.id]?.openedAt;
      const slot = document.createElement("div");
      slot.className = "slot";
      slot.setAttribute("role", "listitem");
      slot.innerHTML = `
        <button class="book3d ${b.kind === "essay" ? "essay" : ""}" type="button" style="--w:${s.width || 54}px" data-sw="${s.width || 54}" data-i="${i}"
          aria-label="Open ${esc(b.title)} ${esc(lastName(b.author))} — ${esc(b.author)}">
          <span class="face spine-face" aria-hidden="true" style="background:${s.bg};color:${s.fg}">
            ${isUnread ? '<span class="spine-unread" aria-hidden="true"></span>' : ""}
            <span class="spine-band" style="background:${s.accent}"></span>
            <span class="spine-title">${esc(b.title)}</span>
            <span class="spine-author">${esc(lastName(b.author))}</span>
          </span>
          <span class="face cover-face" style="background-image:url('${esc(b.cover)}')"></span>
          <span class="face back-face" style="background-color:${s.bg};background-image:url('${esc(b.cover)}')"></span>
          <span class="face top-face"></span>
        </button>`;
      slot.querySelector("button").addEventListener("click", (e) => {
        const nowTs = performance.now();
        if (
          shelfDidDrag ||
          caughtMovingShelf ||
          nowTs - lastShelfDragAt < 240 ||
          nowTs - lastShelfCatchAt < 340
        ) {
          return;
        }
        open(i, e.currentTarget);
      });
      track.appendChild(slot);
    });

    const ghost = document.createElement("div");
    ghost.className = "slot ghost";
    ghost.setAttribute("role", "listitem");
    ghost.innerHTML = `<button class="book3d" type="button" style="--w:46px" aria-label="Next book: ask the Books bot to run the book tree on another book">
        <span class="face spine-face" aria-hidden="true"><span class="plus">+</span><span class="spine-author">next book</span></span></button>`;
    ghost.querySelector("button").addEventListener("click", () => {
      const nowTs = performance.now();
      if (
        shelfDidDrag ||
        caughtMovingShelf ||
        nowTs - lastShelfDragAt < 240 ||
        nowTs - lastShelfCatchAt < 340
      ) {
        return;
      }
      centerOn(books.length);
    });
    track.appendChild(ghost);
    shelf.appendChild(track);
    shelfTrack = track;
    slots = $$(".slot", track);
    slotBtns = slots.map((s) => s.firstElementChild);
    slotLastZ = new Array(slots.length).fill(-1);
    slotParked = new Array(slots.length).fill(0);

    sizeSpines();
    measureSlots();
    layoutDualScreenLabels();
    refreshShelfProgressUI();

    if (!opts.skipAutoCenter) {
      const keep = current >= 0 && current < slots.length ? current : Math.max(0, Math.floor((books.length - 1) / 2));
      centerOn(keep, true);
    }
  }

  function sizeSpines() {
    if (!slots.length) return;
    const h = parseFloat(getComputedStyle(slots[0].firstElementChild).height) || 400;
    const f = Math.max(0.75, Math.min(1.35, h / 380));
    $$("[data-sw]", shelf).forEach((el) =>
      el.style.setProperty("--w", Math.round(el.dataset.sw * f) + "px")
    );
  }

  function measureSlots() {
    cachedShelfWidth = shelf.clientWidth || innerWidth || 390;
    const segs = window.viewport && window.viewport.segments;
    if (segs && segs.length === 2 && segs[0].y === segs[1].y && segs[1].x - (segs[0].x + segs[0].width) > 0) {
      const sr = shelf.getBoundingClientRect();
      cachedFocusX = segs[1].x + segs[1].width / 2 - sr.left;
    } else {
      cachedFocusX = cachedShelfWidth / 2;
    }
    slotCenters = slots.map((slot) => slot.offsetLeft + slot.offsetWidth / 2);
    slotLastZ = new Array(slots.length).fill(-1);
    slotParked = new Array(slots.length).fill(0);
  }

  const firstSentence = (t) => (t.match(/^.+?[.!?](\s|$)/) || [t])[0].trim();
  const lastName = (n) => n.split(/\s+(?:with|and|&)\s+/i)[0].trim().replace(/,.*$/, "").split(/\s+/).slice(-1)[0];

  function focusLocalX() {
    return cachedFocusX || (shelf.clientWidth || innerWidth) / 2;
  }

  function layoutDualScreenLabels() {
    if (!now) return;
    now.style.marginLeft = "";
    now.style.width = "";
    now.style.paddingRight = "";
    const segs = window.viewport && window.viewport.segments;
    if (segs && segs.length === 2 && segs[0].y === segs[1].y && segs[1].x > segs[0].width) {
      now.style.marginLeft = segs[1].x + "px";
      now.style.width = segs[1].width + "px";
      now.style.paddingRight = "max(1rem, calc(var(--safe-right) + 1rem))";
    }
  }

  function targetXForSlot(i) {
    if (!slotCenters.length) return 0;
    const idx = Math.max(0, Math.min(slotCenters.length - 1, i));
    return focusLocalX() - slotCenters[idx];
  }

  function nearestSlotAt(x, maxIdx = slots.length - 1) {
    if (!slotCenters.length) return 0;
    const mid = focusLocalX();
    const cap = Math.max(0, Math.min(slotCenters.length - 1, maxIdx));
    let best = 0;
    let bestD = Infinity;
    for (let i = 0; i <= cap; i++) {
      const d = Math.abs(x + slotCenters[i] - mid);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    return best;
  }

  function stopShelfAnimation() {
    if (shelfAnimRaf) {
      cancelAnimationFrame(shelfAnimRaf);
      shelfAnimRaf = 0;
    }
    shelfVel = 0;
    shelf.classList.remove("dragging");
    if (current >= 0) showNow(true);
  }

  function isShelfMovingNow() {
    return shelfAnimRaf !== 0 && (Math.abs(shelfVel) > 0.035 || Math.abs(shelfX - shelfTargetX) > 2.5);
  }

  function setShelfX(x, silentHaptic = false) {
    shelfX = x;
    if (shelfTrack) {
      shelfTrack.style.transform = `translate3d(${x.toFixed(2)}px, 0, 0)`;
    }
    fan(silentHaptic);
  }

  /**
   * Critically-damped harmonic spring: u'' + 2*w*u' + w^2*u = 0
   * Zero overshoot oscillation; settles smoothly in ~0.32–0.45s like iOS UIScrollView bounce-back.
   */
  function springShelfTo(destX, initVelPxPerMs = 0, omega = 14.5, onDone) {
    stopShelfAnimation();
    shelfTargetX = destX;
    const u0 = shelfX - destX;
    const v0s = initVelPxPerMs * 1000; // px/s
    if (reduceMotion || (Math.abs(u0) < 0.35 && Math.abs(v0s) < 8)) {
      setShelfX(destX, true);
      onDone?.();
      return;
    }
    const t0 = performance.now();
    const step = (nowTs) => {
      const ts = Math.min(2, Math.max(0, (nowTs - t0) / 1000));
      const expTerm = Math.exp(-omega * ts);
      const c2 = v0s + omega * u0;
      const u = (u0 + c2 * ts) * expTerm;
      const vs = (v0s - omega * c2 * ts) * expTerm;
      shelfVel = vs / 1000;

      if (Math.abs(u) < 0.25 && Math.abs(vs) < 6) {
        shelfAnimRaf = 0;
        shelfVel = 0;
        setShelfX(destX, true);
        onDone?.();
      } else {
        setShelfX(destX + u);
        shelfAnimRaf = requestAnimationFrame(step);
      }
    };
    shelfVel = initVelPxPerMs;
    shelfAnimRaf = requestAnimationFrame(step);
  }

  /**
   * Apple UIScrollView release physics:
   * - DecelerationRate.normal = 0.998/ms => projectedEnd = x + v * 0.998 / 0.002
   * - If projectedEnd stays in bounds: adjusts targetContentOffset to nearest spine
   *   and glides along exact 0.998^t curve to a gentle stop.
   * - If projectedEnd crosses either shelf end: decelerates to the edge at 0.998^dt,
   *   stretches into rubber-band proportional to impact speed, and bounces back
   *   via critically-damped spring with zero oscillation.
   */
  function startShelfMomentum(rawVelPxPerMs, startSlotHint = current) {
    stopShelfAnimation();
    const maxX = targetXForSlot(0);
    const minBookX = targetXForSlot(Math.max(0, books.length - 1));
    const ghostX = targetXForSlot(slots.length - 1);

    // Clamp extreme synthetic velocity spikes
    const v0 = Math.max(-4.5, Math.min(4.5, rawVelPxPerMs));

    if (reduceMotion) {
      const idx = nearestSlotAt(shelfX, Math.max(0, books.length - 1));
      setShelfX(targetXForSlot(idx), true);
      return;
    }

    // 1. Released while already stretched past left or right shelf end -> bounce back immediately
    if (shelfX > maxX + 0.5) {
      const vInit = v0 > 0 ? v0 * RUBBER_C : v0;
      springShelfTo(maxX, vInit, 13.5);
      return;
    }
    if (shelfX < minBookX - 0.5) {
      // Allow resting on '+ next book' ghost spine ONLY on a slow deliberate release right on it
      if (Math.abs(v0) < 0.08 && Math.abs(shelfX - ghostX) < 26) {
        springShelfTo(ghostX, v0, 16);
        return;
      }
      const vInit = v0 < 0 ? v0 * RUBBER_C : v0;
      springShelfTo(minBookX, vInit, 13.5);
      return;
    }

    // 2. Stationary / very slow release -> critically-damped settle to nearest spine
    if (Math.abs(v0) < 0.08) {
      const idx = nearestSlotAt(shelfX, Math.max(0, books.length - 1));
      springShelfTo(targetXForSlot(idx), v0, 16.5);
      return;
    }

    // 3. UIScrollView exponential momentum (rate = 0.998 per ms)
    const projectedX = shelfX + v0 * DECEL_COEFF;

    // 3A. Momentum will hit left or right end -> free 0.998^dt glide into edge + spring bounce-back!
    if (projectedX > maxX + 4 || projectedX < minBookX - 4) {
      const bound = projectedX > maxX ? maxX : minBookX;
      shelfTargetX = bound;
      let curX = shelfX;
      let curV = v0;
      let prevTs = performance.now();

      const stepEdgeGlide = (nowTs) => {
        const dt = Math.min(48, Math.max(1, nowTs - prevTs));
        prevTs = nowTs;
        const decay = Math.pow(DECEL_RATE, dt);
        const stepDist = curV * ((1 - decay) / NEG_LN_DECEL);
        const nextX = curX + stepDist;
        const nextV = curV * decay;

        const hitLeft = bound === maxX && nextX >= maxX;
        const hitRight = bound === minBookX && nextX <= minBookX;

        if (hitLeft || hitRight) {
          setShelfX(bound);
          // Hand off remaining impact velocity into Apple rubber-band critically-damped spring
          const vImpact = nextV * RUBBER_C;
          springShelfTo(bound, vImpact, 13.5);
          return;
        }

        if (Math.abs(nextV) < 0.02) {
          shelfAnimRaf = 0;
          const idx = nearestSlotAt(nextX, Math.max(0, books.length - 1));
          springShelfTo(targetXForSlot(idx), nextV, 16);
          return;
        }

        curX = nextX;
        curV = nextV;
        shelfVel = curV;
        setShelfX(curX);
        shelfAnimRaf = requestAnimationFrame(stepEdgeGlide);
      };

      shelfVel = v0;
      shelfAnimRaf = requestAnimationFrame(stepEdgeGlide);
      return;
    }

    // 3B. Projected rest is within shelf bounds -> targetContentOffset alignment to nearest spine
    let snapIdx = nearestSlotAt(projectedX, Math.max(0, books.length - 1));
    if (snapIdx === startSlotHint && Math.abs(v0) >= 0.2) {
      // v0 < 0 (finger moved left) -> next spine (+1); v0 > 0 (finger moved right) -> previous spine (-1)
      snapIdx = Math.max(0, Math.min(books.length - 1, startSlotHint + (v0 < 0 ? 1 : -1)));
    }
    const destX = targetXForSlot(snapIdx);
    const startX0 = shelfX;
    const totalDelta = destX - startX0;
    shelfTargetX = destX;

    if (Math.abs(totalDelta) < 0.5) {
      setShelfX(destX, true);
      return;
    }

    const t0 = performance.now();
    const stepGlide = (nowTs) => {
      const elapsed = Math.max(0, nowTs - t0);
      const decay = Math.pow(DECEL_RATE, elapsed);
      const x = destX - totalDelta * decay;
      const rem = destX - x;
      shelfVel = rem * NEG_LN_DECEL;

      if (Math.abs(rem) < 0.35 || elapsed > 2600) {
        shelfAnimRaf = 0;
        shelfVel = 0;
        setShelfX(destX, true);
      } else {
        setShelfX(x);
        shelfAnimRaf = requestAnimationFrame(stepGlide);
      }
    };

    shelfVel = totalDelta * NEG_LN_DECEL;
    shelfAnimRaf = requestAnimationFrame(stepGlide);
  }

  function centerOn(i, instant) {
    if (!slots.length) return;
    if (!slotCenters.length) measureSlots();
    const clamped = Math.max(0, Math.min(slots.length - 1, i));
    const dest = targetXForSlot(clamped);
    if (instant || reduceMotion) {
      stopShelfAnimation();
      shelfTargetX = dest;
      setShelfX(dest, true);
    } else {
      springShelfTo(dest, 0, 15.5);
    }
  }

  function fan(silentHaptic = false) {
    if (!slots.length || !slotCenters.length) return;
    const w = cachedShelfWidth || 390;
    const mid = cachedFocusX || w / 2;
    const denom = Math.max(220, w * 0.42);
    let best = 0;
    let bestD = Infinity;
    for (let i = 0; i < slots.length; i++) {
      const off = shelfX + slotCenters[i] - mid;
      const d = Math.abs(off);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
      const rawN = off / denom;
      // Skip redundant style writes for far off-screen spines already parked at ±1.6
      if (d > denom * 1.65) {
        const parkKey = off < 0 ? 1 : 2;
        if (slotParked[i] === parkKey) continue;
        slotParked[i] = parkKey;
        const c = off < 0 ? -1.6 : 1.6;
        slotBtns[i].style.transform = `translate3d(0, 0px, -112px) rotateY(${(-c * 32).toFixed(2)}deg)`;
        if (slotLastZ[i] !== 36) {
          slotLastZ[i] = 36;
          slots[i].style.zIndex = "36";
        }
        continue;
      }
      slotParked[i] = 0;
      const c = Math.max(-1.6, Math.min(1.6, rawN));
      const ang = -c * 32;
      const z = -Math.abs(c) * 70;
      // Smooth C1 cosine bell lift around center — zero step jump, no CSS transition needed
      const lift = d < 52 ? -7 * (1 + Math.cos(d * 0.06041524)) : 0;
      slotBtns[i].style.transform = `translate3d(0, ${lift.toFixed(2)}px, ${z.toFixed(1)}px) rotateY(${ang.toFixed(2)}deg)`;
      const zIdx = 100 - Math.round(Math.abs(c) * 40);
      if (slotLastZ[i] !== zIdx) {
        slotLastZ[i] = zIdx;
        slots[i].style.zIndex = String(zIdx);
      }
    }
    if (best !== current) {
      const hadPrev = current >= 0;
      current = best;
      showNow();
      if (hadPrev && !silentHaptic) haptic("tick");
    } else if (
      now.classList.contains("gliding") &&
      Math.abs(shelfVel) <= 0.22 &&
      Math.abs(instantDragSpeed) <= 0.3
    ) {
      showNow(true);
    }
  }

  const nowTitleEl = $("#now-title");
  const nowAuthorEl = $("#now-author");
  let displayedCaptionIdx = -2;
  let instantDragSpeed = 0;

  function renderCaption(idx) {
    displayedCaptionIdx = idx;
    const b = books[idx];
    if (!nowTitleEl || !nowAuthorEl) {
      now.innerHTML = b
        ? `<div class="t">${esc(b.title)}</div><div class="a">${esc(b.author)}</div>`
        : `<div class="t">Next book</div><div class="a">Ask the Books bot to add another book</div>`;
      return;
    }
    if (!b) {
      nowTitleEl.textContent = "Next book";
      nowAuthorEl.textContent = "Ask the Books bot to add another book";
    } else {
      nowTitleEl.textContent = b.title;
      nowAuthorEl.textContent = b.author;
    }
  }

  function showNow(forceImmediate = false) {
    const fast =
      !forceImmediate &&
      !reduceMotion &&
      (Math.abs(shelfVel) > 0.24 || Math.abs(instantDragSpeed) > 0.36);
    if (fast) {
      now.classList.add("gliding");
      return;
    }
    const wasGliding = now.classList.contains("gliding");
    now.classList.remove("gliding");
    if (displayedCaptionIdx !== current || wasGliding || forceImmediate) {
      renderCaption(current);
    }
  }

  /* -------------- Shelf Pointer Gestures, Momentum & Snap ------------- */
  let shelfGesturesWired = false;
  function wireShelfGestures() {
    if (shelfGesturesWired) return;
    shelfGesturesWired = true;

    let wheelSnapTimer = 0;
    let wheelUnconstrainedX = null;
    shelf.addEventListener("wheel", (e) => {
      if (!slotCenters.length) return;
      stopShelfAnimation();
      const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      e.preventDefault();
      const maxX = targetXForSlot(0);
      const minX = targetXForSlot(Math.max(0, books.length - 1));
      const dim = cachedShelfWidth || 390;

      if (wheelUnconstrainedX === null) {
        wheelUnconstrainedX =
          shelfX > maxX
            ? maxX + invRubberBand(shelfX - maxX, dim)
            : shelfX < minX
              ? minX - invRubberBand(minX - shelfX, dim)
              : shelfX;
      }
      wheelUnconstrainedX -= delta;
      const nextX =
        wheelUnconstrainedX > maxX
          ? maxX + rubberBand(wheelUnconstrainedX - maxX, dim)
          : wheelUnconstrainedX < minX
            ? minX - rubberBand(minX - wheelUnconstrainedX, dim)
            : wheelUnconstrainedX;
      setShelfX(nextX);

      clearTimeout(wheelSnapTimer);
      wheelSnapTimer = setTimeout(() => {
        wheelUnconstrainedX = null;
        startShelfMomentum(0, current);
      }, 115);
    }, { passive: false });

    shelf.addEventListener("keydown", (e) => {
      if (e.key === "ArrowRight") {
        centerOn(Math.min(current + 1, slots.length - 1));
        e.preventDefault();
      } else if (e.key === "ArrowLeft") {
        centerOn(Math.max(current - 1, 0));
        e.preventDefault();
      } else if (e.key === "Home") {
        centerOn(0);
        e.preventDefault();
      } else if (e.key === "End") {
        centerOn(Math.max(0, books.length - 1));
        e.preventDefault();
      } else if ((e.key === "Enter" || e.key === " ") && e.target === shelf && current < books.length) {
        open(current, slots[current].querySelector("button"), { keyboardFocus: true });
        e.preventDefault();
      }
    });

    let pId = null;
    let startX = 0;
    let startY = 0;
    let lastX = 0;
    let lastY = 0;
    let startUnconstrainedX = 0;
    let startSlot = 0;
    let axis = ""; // "" | "x" | "y"
    let samples = [];

    shelf.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 && e.pointerType === "mouse") return;
      if (!slotCenters.length) measureSlots();

      // Tap-to-stop: catch moving momentum/bounce immediately without opening any spine
      const wasMoving = isShelfMovingNow();
      stopShelfAnimation();
      if (wasMoving) {
        caughtMovingShelf = true;
        lastShelfCatchAt = performance.now();
      }

      const maxX = targetXForSlot(0);
      const minX = targetXForSlot(Math.max(0, books.length - 1));
      const dim = cachedShelfWidth || 390;

      pId = e.pointerId;
      startX = lastX = e.clientX;
      startY = lastY = e.clientY;
      // Invert rubber-band if caught while stretched so continuing drag has 0px jump
      startUnconstrainedX =
        shelfX > maxX
          ? maxX + invRubberBand(shelfX - maxX, dim)
          : shelfX < minX
            ? minX - invRubberBand(minX - shelfX, dim)
            : shelfX;
      startSlot = nearestSlotAt(shelfX, Math.max(0, books.length - 1));
      axis = "";
      samples = [{ x: e.clientX, t: performance.now() }];
    });

    // Prevent any vertical page scroll or rubber-band anywhere on the fixed single-screen shelf
    appShell?.addEventListener("touchmove", (e) => {
      if (openIdx < 0 && e.touches.length === 1 && e.cancelable) {
        e.preventDefault();
      }
    }, { passive: false });

    // Explicitly lock horizontal touch drag on iOS WebKit so UIScrollView never steals or cancels it
    shelf.addEventListener("touchmove", (e) => {
      if (e.touches.length !== 1) return;
      if (axis === "x") {
        if (e.cancelable) e.preventDefault();
        return;
      }
      if (axis === "" && pId !== null) {
        const dx = e.touches[0].clientX - startX;
        const dy = e.touches[0].clientY - startY;
        if (Math.abs(dx) > 6 && Math.abs(dx) >= Math.abs(dy) * 0.85) {
          if (e.cancelable) e.preventDefault();
        }
      }
    }, { passive: false });

    shelf.addEventListener("pointermove", (e) => {
      if (e.pointerId !== pId) return;
      lastX = e.clientX;
      lastY = e.clientY;
      const dx = lastX - startX;
      const dy = lastY - startY;

      if (axis === "") {
        if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx) * 1.15) {
          axis = "y";
          pId = null;
          shelfDidDrag = false;
          caughtMovingShelf = false;
          startShelfMomentum(0, current);
          return;
        }
        if (Math.abs(dx) > 6 && Math.abs(dx) >= Math.abs(dy) * 0.85) {
          axis = "x";
          shelfDidDrag = true;
          shelf.classList.add("dragging");
          try { shelf.setPointerCapture(e.pointerId); } catch {}
        } else {
          return;
        }
      }

      if (axis !== "x") return;

      const maxX = targetXForSlot(0);
      const minX = targetXForSlot(Math.max(0, books.length - 1));
      const dim = cachedShelfWidth || 390;
      const rawX = startUnconstrainedX + dx;
      const t = performance.now();
      if (samples.length >= 1) {
        const prevS = samples[samples.length - 1];
        const dtMove = Math.max(1, t - prevS.t);
        instantDragSpeed = (lastX - prevS.x) / dtMove;
      }
      // 1:1 finger tracking inside bounds; Apple f(x) = (1 - 1/(x*c/d + 1))*d rubber-band outside bounds
      const nextX =
        rawX > maxX
          ? maxX + rubberBand(rawX - maxX, dim)
          : rawX < minX
            ? minX - rubberBand(minX - rawX, dim)
            : rawX;
      setShelfX(nextX);

      if (samples.length >= 2) {
        const prev = samples[samples.length - 1];
        const prevDir = prev.x - samples[samples.length - 2].x;
        const curDir = lastX - prev.x;
        if (Math.abs(curDir) > 4 && prevDir * curDir < 0) {
          samples = [prev];
        }
      }
      samples.push({ x: lastX, t });
      while (samples.length > 1 && t - samples[0].t > 95) {
        samples.shift();
      }
    });

    const finishShelfDrag = (e) => {
      if (e.pointerId !== pId) return;
      const wasX = axis === "x";
      const wasCatch = caughtMovingShelf;
      pId = null;
      axis = "";
      instantDragSpeed = 0;
      shelf.classList.remove("dragging");

      if (!wasX) {
        if (wasCatch) {
          lastShelfCatchAt = performance.now();
          setTimeout(() => { caughtMovingShelf = false; }, 120);
          startShelfMomentum(0, current);
        }
        shelfDidDrag = false;
        return;
      }

      lastShelfDragAt = performance.now();
      setTimeout(() => {
        shelfDidDrag = false;
        caughtMovingShelf = false;
      }, 90);

      // On pointercancel (e.g. iOS system gesture), clientX is 0 — settle cleanly with zero velocity
      if (e.type === "pointercancel") {
        startShelfMomentum(0, current);
        return;
      }

      if (Number.isFinite(e.clientX) && (e.clientX !== 0 || Math.abs(lastX) < 30)) {
        lastX = e.clientX;
      }

      const tNow = performance.now();
      while (samples.length > 0 && tNow - samples[0].t > 95) {
        samples.shift();
      }

      // Compute velocity from last ~50–100ms of pointer samples (px/ms)
      let vx = 0;
      if (samples.length >= 1) {
        const dt = tNow - samples[0].t;
        if (dt >= 6 && dt <= 115) {
          vx = (lastX - samples[0].x) / dt;
        }
      }

      const dx = lastX - startX;
      if (Math.abs(dx) > 16 && vx !== 0 && Math.sign(vx) !== Math.sign(dx)) {
        vx = 0;
      }

      startShelfMomentum(vx, startSlot);
    };

    shelf.addEventListener("pointerup", finishShelfDrag);
    shelf.addEventListener("pointercancel", finishShelfDrag);
  }
  wireShelfGestures();

  let resizeRaf = 0;
  const handleViewportResize = () => {
    cancelAnimationFrame(resizeRaf);
    resizeRaf = requestAnimationFrame(() => {
      const keep = openIdx >= 0 ? openIdx : Math.max(0, current);
      sizeSpines();
      measureSlots();
      layoutDualScreenLabels();
      if (slots.length) centerOn(keep, true);
    });
  };
  addEventListener("resize", handleViewportResize);
  addEventListener("orientationchange", handleViewportResize);

  $("#random-btn")?.addEventListener("click", () => {
    if (!books.length) return;
    let pick = Math.floor(Math.random() * books.length);
    if (books.length > 1 && pick === current) pick = (pick + 1) % books.length;
    centerOn(pick);
    setTimeout(() => open(pick, slots[pick]?.querySelector("button")), reduceMotion ? 0 : 240);
  });

  /* ------------------ Open / Close / View Transitions ----------------- */
  const SHELF_BG = "#f4f0e8";

  function setAppSurfaceColor(color) {
    const c = color || SHELF_BG;
    document.documentElement.style.setProperty("--app-bg", c);
    document.documentElement.style.backgroundColor = c;
    document.body.style.backgroundColor = c;
    $$('meta[name="theme-color"]').forEach((m) => m.setAttribute("content", c));
  }

  function applyBookTheme(b) {
    const t = b.theme || {};
    const bg = t.bg || SHELF_BG;
    detail.style.setProperty("--bg", bg);
    detail.style.setProperty("--fg", t.fg);
    detail.style.setProperty("--muted", t.muted);
    detail.style.setProperty("--accent", t.accent);
    detail.style.setProperty("--tree", t.dark ? "color-mix(in srgb, " + t.fg + " 55%, " + bg + ")" : "#5b4636");
    detail.style.setProperty("--leaf", t.dark ? "#8fc27a" : "#6c9a4f");
    setAppSurfaceColor(bg);
  }

  function runViewTransition(fn, onDone) {
    const vt = document.startViewTransition(fn);
    vt.ready?.catch(() => {});
    vt.updateCallbackDone?.catch(() => {});
    vt.finished?.catch(() => {}).finally(() => onDone?.());
    return vt;
  }

  const swipePeekLeft = $("#swipe-peek-left");
  const swipePeekRight = $("#swipe-peek-right");

  function hideSwipePeeks() {
    if (swipePeekLeft) { swipePeekLeft.hidden = true; swipePeekLeft.style.opacity = "0"; }
    if (swipePeekRight) { swipePeekRight.hidden = true; swipePeekRight.style.opacity = "0"; }
  }

  function stopDetailSpring() {
    if (detailSpringRaf) {
      cancelAnimationFrame(detailSpringRaf);
      detailSpringRaf = 0;
    }
  }

  /**
   * Critically-damped spring settle for open-book horizontal swipe (zero oscillation).
   */
  function springDetailGridFrom(u0, initVelPxPerMs = 0, omega = 17) {
    stopDetailSpring();
    if (reduceMotion || (Math.abs(u0) < 0.5 && Math.abs(initVelPxPerMs) < 0.02)) {
      detailGrid.style.transform = "";
      detailGrid.style.opacity = "";
      return;
    }
    const v0s = initVelPxPerMs * 1000;
    const t0 = performance.now();
    const step = (nowTs) => {
      const ts = Math.min(2, Math.max(0, (nowTs - t0) / 1000));
      const expTerm = Math.exp(-omega * ts);
      const c2 = v0s + omega * u0;
      const u = (u0 + c2 * ts) * expTerm;
      const vs = (v0s - omega * c2 * ts) * expTerm;
      if (Math.abs(u) < 0.35 && Math.abs(vs) < 8) {
        detailSpringRaf = 0;
        detailGrid.style.transform = "";
        detailGrid.style.opacity = "";
      } else {
        detailGrid.style.transform = `translate3d(${u.toFixed(2)}px, 0, 0)`;
        detailGrid.style.opacity = "";
        detailSpringRaf = requestAnimationFrame(step);
      }
    };
    detailGrid.style.transform = `translate3d(${u0.toFixed(2)}px, 0, 0)`;
    detailSpringRaf = requestAnimationFrame(step);
  }

  function resetDetailGestureStyles() {
    stopDetailSpring();
    detail.classList.remove("gesturing");
    detail.style.transform = "";
    detail.style.borderRadius = "";
    detailGrid.style.transform = "";
    detailGrid.style.opacity = "";
    appShell.style.transform = "";
    detailScrim.hidden = true;
    detailScrim.style.opacity = "0";
    hideSwipePeeks();
  }

  function open(i, fromEl, opts = {}) {
    const b = books[i];
    if (!b) return;
    const prevOpen = openIdx;
    if (prevOpen >= 0 && prevOpen !== i) stopSpeech();

    openIdx = i;
    lastFocus = fromEl || document.activeElement;
    resetDetailGestureStyles();
    applyBookTheme(b);

    const spineEl = fromEl || slots[i]?.querySelector(".book3d");
    const r = spineEl
      ? spineEl.getBoundingClientRect()
      : { left: innerWidth / 2, top: innerHeight / 2, width: 0, height: 0 };
    const cxPx = r.left + r.width / 2 + "px";
    const cyPx = r.top + r.height / 2 + "px";
    detail.style.setProperty("--cx", cxPx);
    detail.style.setProperty("--cy", cyPx);
    document.documentElement.style.setProperty("--vt-x", cxPx);
    document.documentElement.style.setProperty("--vt-y", cyPx);

    const initialBranch =
      typeof opts.branch === "number" && opts.branch >= 0 && opts.branch < b.branches.length
        ? opts.branch
        : 0;

    // Avoid WebKit's slow ~1.4s ViewTransition snapshot lock on iOS so touch swipes remain 0ms responsive
    const canVT =
      typeof document.startViewTransition === "function" &&
      !isIOS() &&
      !reduceMotion &&
      !opts.skipVT;

    const commitDOM = () => {
      renderDetail(b, i, initialBranch, Boolean(opts.leaves));
      detail.hidden = false;
      document.body.classList.add("locked");
      detail.classList.add("open");
      detailInner.scrollTop = 0;
    };

    if (canVT && !opts.swap && spineEl) {
      const morphSrc = spineEl.querySelector(".spine-face") || spineEl;
      detail.classList.remove("fallback-open");
      morphSrc.style.viewTransitionName = "active-book-cover";
      detail.classList.add("vt-active");
      document.documentElement.dataset.vt = "open";
      runViewTransition(
        () => {
          morphSrc.style.viewTransitionName = "";
          commitDOM();
          const cov = $(".cover3d", detail);
          if (cov) cov.style.viewTransitionName = "active-book-cover";
        },
        () => {
          const cov = $(".cover3d", detail);
          if (cov) cov.style.viewTransitionName = "";
          detail.classList.remove("vt-active");
          delete document.documentElement.dataset.vt;
        }
      );
    } else if (canVT && opts.swap) {
      detail.classList.remove("fallback-open");
      detail.classList.add("vt-active");
      runViewTransition(commitDOM, () => detail.classList.remove("vt-active"));
    } else {
      commitDOM();
      if (!opts.swap && !opts.fromRoute) {
        detail.classList.remove("open", "fallback-open");
        void detail.offsetWidth;
        detail.classList.add("open", "fallback-open");
        flipCover(r);
      } else {
        detail.classList.remove("fallback-open");
        detail.classList.add("open");
        if (opts.swap && !opts.springFrom) flipCover(null, opts.dir);
      }
    }

    if (opts.springFrom) {
      springDetailGridFrom(opts.springFrom.u0, opts.springFrom.v0, 17);
    }

    markBookOpened(b.id);
    syncBookHash(b, initialBranch, Boolean(opts.fromRoute));
    document.title = b.title + " · Tree Book";
    ensureWakeLockForOpenBook();

    if (!opts.keepFocus) {
      detail.tabIndex = -1;
      setTimeout(() => {
        if (opts.keyboardFocus) $("#close")?.focus({ preventScroll: true });
        else detail.focus({ preventScroll: true });
      }, 50);
    }
  }

  function syncBookHash(b, branchIdx, replaceOnly = false) {
    const targetHash = branchIdx > 0 ? `#/${b.id}/branch-${branchIdx + 1}` : `#/${b.id}`;
    if (location.hash === targetHash) return;
    if (replaceOnly) {
      history.replaceState({ book: b.id, branch: branchIdx + 1 }, "", targetHash);
    } else {
      history.pushState({ book: b.id, branch: branchIdx + 1 }, "", targetHash);
    }
  }

  function flipCover(fromRect, dir = 0) {
    const cov = $(".cover3d", detail);
    if (!cov || reduceMotion) return;
    const to = cov.getBoundingClientRect();
    if (fromRect && fromRect.width) {
      const dx = fromRect.left - to.left;
      const dy = fromRect.top - to.top;
      const sy = fromRect.height / Math.max(1, to.height);
      cov.animate(
        [
          { transform: `translate(${dx}px, ${dy}px) scale(${sy}) rotateY(-88deg)`, opacity: 1 },
          { transform: "translate(0,0) scale(1) rotateY(-20deg)", offset: 0.7 },
          { transform: "none" }
        ],
        { duration: 760, easing: "cubic-bezier(.2,.8,.2,1)", fill: "backwards" }
      );
    } else if (dir !== 0) {
      detailGrid.animate(
        [
          { transform: `translateX(${dir > 0 ? 48 : -48}px)`, opacity: 0.25 },
          { transform: "none", opacity: 1 }
        ],
        { duration: 300, easing: "cubic-bezier(.2,.8,.2,1)" }
      );
    } else {
      cov.animate(
        [{ transform: "rotateY(-70deg)", opacity: 0 }, { transform: "none", opacity: 1 }],
        { duration: 580, easing: "cubic-bezier(.2,.8,.2,1)" }
      );
    }
  }

  function close(fromPop, opts = {}) {
    if (openIdx < 0) return;
    stopSpeech();
    releaseWakeLock();
    closeContextMenu();

    const idx = openIdx;
    openIdx = -1;
    setAppSurfaceColor(SHELF_BG);
    document.title = "Tree Book";
    centerOn(idx, true);

    const targetBtn = slots[idx]?.querySelector(".book3d");
    const cov = $(".cover3d", detail);
    const canVT =
      typeof document.startViewTransition === "function" &&
      !isIOS() &&
      !reduceMotion &&
      !opts.skipTransition;

    if (canVT && targetBtn && cov) {
      const morphDst = targetBtn.querySelector(".spine-face") || targetBtn;
      const tr = targetBtn.getBoundingClientRect();
      document.documentElement.style.setProperty("--vt-x", tr.left + tr.width / 2 + "px");
      document.documentElement.style.setProperty("--vt-y", tr.top + tr.height / 2 + "px");
      cov.style.viewTransitionName = "active-book-cover";
      detail.classList.add("vt-active");
      document.documentElement.dataset.vt = "close";
      runViewTransition(
        () => {
          cov.style.viewTransitionName = "";
          resetDetailGestureStyles();
          detail.classList.remove("open", "fallback-open");
          detail.hidden = true;
          document.body.classList.remove("locked");
          morphDst.style.viewTransitionName = "active-book-cover";
        },
        () => {
          morphDst.style.viewTransitionName = "";
          detail.classList.remove("vt-active");
          delete document.documentElement.dataset.vt;
        }
      );
    } else if (opts.skipTransition || reduceMotion) {
      resetDetailGestureStyles();
      detail.classList.remove("open", "fallback-open");
      detail.hidden = true;
      document.body.classList.remove("locked");
    } else {
      resetDetailGestureStyles();
      detail.classList.remove("open");
      document.body.classList.remove("locked");
      setTimeout(() => {
        detail.classList.remove("fallback-open");
        if (openIdx < 0) detail.hidden = true;
      }, 250);
    }

    if (!fromPop && location.hash) {
      history.pushState({}, "", location.pathname + location.search);
    }
    (targetBtn || shelf).focus({ preventScroll: true });
  }

  /* -------------------------- Detail Rendering ------------------------ */
  function renderDetail(b, i, initialBranch = 0, initialLeaves = false) {
    const left = $("#pane-left");
    const right = $("#pane-right");
    const prog = getBookProgress(b.id);

    left.innerHTML = `
      <div class="left-head">
        <div class="cover-stage"><div class="cover3d" role="img" aria-label="Cover of ${esc(b.title)}" style="background-image:url('${esc(b.cover)}')"></div></div>
        <div class="meta">
          <span class="kind">${b.kind === "essay" ? "Essay · booklet" : "Book"} · ${esc(String(b.year || ""))}${b.tag ? ` · <span class="kind-tag">${esc(b.tag)}</span>` : ""}</span>
          <h2 class="d-title" id="d-title">${esc(b.title)}</h2>
          ${b.subtitle ? `<p class="d-sub">${esc(b.subtitle)}</p>` : ""}
          <p class="d-author">${esc(b.author)}</p>
        </div>
      </div>
      <div class="trunk-card" id="trunk">
        <div class="card-head">
          <p class="label">${treeGlyph()} Trunk</p>
          ${"speechSynthesis" in window ? `<button class="pill-btn" id="speak-trunk" type="button" aria-pressed="false">${SPEAK_ICON}<span>Read trunk</span></button>` : ""}
        </div>
        <p class="trunk-text">${esc(b.trunk)}</p>
        ${b.trunkQuote ? `<blockquote class="quote">“${esc(b.trunkQuote.text)}”<cite>— ${esc(b.trunkQuote.by)}</cite></blockquote>` : ""}
        <p class="credit">${esc(b.coverCredit || "")}${b.link ? ` · <a href="${esc(b.link)}" target="_blank" rel="noopener">Read the original</a>` : ""}</p>
      </div>`;

    right.innerHTML = `
      <div class="tree-head">
        <p class="label">Branches &amp; leaves · tap, swipe or pinch</p>
        <div class="tree-zoom-bar" aria-label="Tree zoom controls">
          <button class="zoom-btn" id="zoom-out" type="button" aria-label="Zoom out tree">−</button>
          <button class="zoom-btn" id="zoom-in" type="button" aria-label="Zoom in tree">+</button>
          <button class="zoom-btn" id="zoom-reset" type="button" aria-label="Reset tree zoom" hidden>1×</button>
        </div>
      </div>
      <div class="tree-wrap" id="tree-viewport">
        <div class="tree-canvas" id="tree-canvas">${treeSVG(b)}</div>
      </div>
      <div class="branch-tabs" role="tablist" aria-label="Branches" data-no-book-swipe>
        ${b.branches
          .map((br, k) => {
            const seen = (prog.branches || []).includes(k);
            return `<button class="tab" type="button" role="tab" id="tab-${k}" aria-controls="branch-panel" aria-selected="false" data-k="${k}"><span>${k + 1}. ${esc(br.short || br.title)}</span>${seen ? '<span class="seen-dot" aria-hidden="true"></span>' : ""}</button>`;
          })
          .join("")}
      </div>
      <div class="branch-card" id="branch-panel" role="tabpanel" aria-live="polite"></div>
      <div class="notes">
        <div class="note" id="recall-note-card">
          <p class="label">Recall check</p>
          <p>${esc(b.recall)}</p>
          <div class="recall-box" data-no-book-swipe>
            <textarea class="recall-input" id="recall-input" aria-label="Your recall answer" placeholder="Jot your answer from memory (saved locally)…">${esc(prog.recall || "")}</textarea>
            <span class="recall-status" id="recall-status">${prog.recall && prog.recall.trim() ? "Saved on this device" : ""}</span>
          </div>
        </div>
        <div class="note"><p class="label">Critique</p><p>${esc(b.critique)}</p></div>
        ${b.verdict ? `<div class="note wide"><p class="label">Read it or skip it?</p><p>${esc(b.verdict)}</p></div>` : ""}
      </div>`;

    $("#speak-trunk", left)?.addEventListener("click", () => toggleSpeakSection(b, -1));

    const recallInput = $("#recall-input", right);
    const recallStatus = $("#recall-status", right);
    let recallSaveTimer = 0;
    recallInput?.addEventListener("input", () => {
      const val = recallInput.value;
      getBookProgress(b.id).recall = val;
      if (recallStatus) recallStatus.textContent = "Saving…";
      clearTimeout(recallSaveTimer);
      recallSaveTimer = setTimeout(() => {
        saveState();
        if (recallStatus) recallStatus.textContent = val.trim() ? "Saved on this device" : "";
        refreshShelfProgressUI();
      }, 280);
    });

    $$(".tab", right).forEach((t) => {
      const k = +t.dataset.k;
      t.addEventListener("click", () => {
        haptic("tick");
        const toggleLeaves = k === activeBranch ? !leavesOpen : false;
        selectBranch(b, k, toggleLeaves, false, true);
      });
      attachLongPress(t, () => branchContextPayload(b, k));
    });

    $(".branch-tabs", right).addEventListener("keydown", (e) => {
      if (!["ArrowRight", "ArrowLeft"].includes(e.key)) return;
      const k = (activeBranch + (e.key === "ArrowRight" ? 1 : -1) + b.branches.length) % b.branches.length;
      selectBranch(b, k, false, false, true);
      $("#tab-" + k)?.focus();
      e.preventDefault();
    });

    wireTreeInteractions(b, right);
    selectBranch(b, initialBranch, initialLeaves, true, false);
  }

  function selectBranch(b, k, showLeaves, silent, withTransition = false) {
    const updateDOM = () => {
      activeBranch = k;
      leavesOpen = Boolean(showLeaves);
      const br = b.branches[k];
      const panel = $("#branch-panel");
      if (!panel || !br) return;

      panel.setAttribute("aria-labelledby", `tab-${k}`);
      $$(".tab").forEach((t, j) => {
        t.setAttribute("aria-selected", j === k ? "true" : "false");
        t.tabIndex = j === k ? 0 : -1;
      });
      $$(".tree-svg .grp").forEach((g, j) => {
        g.classList.toggle("active", j === k);
        g.classList.toggle("dim", j !== k);
      });
      $$(".tree-svg .node").forEach((g, j) => g.classList.toggle("active", j === k));

      const n = (br.leaves || []).length;
      panel.innerHTML = `
        <div class="card-head branch-head">
          <p class="label">Branch ${k + 1} of ${b.branches.length}</p>
          ${"speechSynthesis" in window ? `<button class="pill-btn" id="speak-branch" type="button" aria-pressed="false">${SPEAK_ICON}<span>Read branch</span></button>` : ""}
        </div>
        <h3 id="branch-heading">${esc(br.title)}</h3>
        <p>${esc(br.text)}</p>
        ${
          n
            ? `<button class="leaf-toggle" type="button" data-no-book-swipe aria-expanded="${leavesOpen}" aria-controls="leaves-sheet-${k}">${LEAF_ICON}<span>${leavesOpen ? "Hide leaves" : `Show ${n} leaves · tap or swipe`}</span></button>
               <div class="leaves-sheet" id="leaves-sheet-${k}" ${leavesOpen ? "" : "hidden"}>
                 <div class="leaves-grabber" role="button" tabindex="0" aria-label="Pull down or tap to hide leaves">
                   <span>Leaves (${n})</span>
                   <span class="leaves-grabber-pill" aria-hidden="true"></span>
                   <span>Pull down to close</span>
                 </div>
                 <ul class="leaves" id="leaves-${k}">
                   ${br.leaves.map((l, j) => `<li class="leaf-item" data-leaf="${j}" style="--i:${j}">${LEAF_ICON}<span>${esc(l)}</span></li>`).join("")}
                 </ul>
               </div>`
            : ""
        }`;

      $("#speak-branch", panel)?.addEventListener("click", () => toggleSpeakSection(b, k));
      attachLongPress($(".branch-head", panel), () => branchContextPayload(b, k));
      attachLongPress($("#branch-heading", panel), () => branchContextPayload(b, k));

      $$(".leaf-item", panel).forEach((li) => {
        const j = +li.dataset.leaf;
        attachLongPress(li, () => leafContextPayload(b, k, j));
      });

      wireLeafPanelGestures(b, k, panel, n);
      markBranchSeen(b.id, k, leavesOpen);
      syncSpeechButtons();

      if (!silent) {
        history.replaceState(
          { book: b.id, branch: k + 1 },
          "",
          k > 0 ? `#/${b.id}/branch-${k + 1}` : `#/${b.id}`
        );
      }
      const tab = $("#tab-" + k);
      if (tab && !silent) {
        tab.scrollIntoView({ block: "nearest", inline: "center", behavior: reduceMotion ? "auto" : "smooth" });
      }
      if (!silent && innerWidth < 860 && !matchMedia("(horizontal-viewport-segments: 2)").matches) {
        const pr = panel.getBoundingClientRect();
        if (pr.top > innerHeight * 0.82 || pr.top < 0) {
          panel.scrollIntoView({ block: "start", behavior: reduceMotion ? "auto" : "smooth" });
        }
      }
    };

    if (withTransition && typeof document.startViewTransition === "function" && !isIOS() && !reduceMotion) {
      document.documentElement.dataset.vt = "branch";
      runViewTransition(updateDOM, () => { delete document.documentElement.dataset.vt; });
    } else {
      updateDOM();
    }
  }

  function setLeavesVisible(b, k, on) {
    leavesOpen = on;
    const panel = $("#branch-panel");
    if (!panel) return;
    const tog = $(".leaf-toggle", panel);
    const sheet = $(`#leaves-sheet-${k}`, panel);
    const n = (b.branches[k]?.leaves || []).length;
    if (!tog || !sheet) return;
    sheet.style.transform = "";
    sheet.style.opacity = "";
    sheet.hidden = !on;
    tog.setAttribute("aria-expanded", String(on));
    tog.querySelector("span").textContent = on ? "Hide leaves" : `Show ${n} leaves · tap or swipe`;
    if (on) markBranchSeen(b.id, k, true);
    haptic("tick");
  }

  /* ------- Leaf Toggle Swipe & Open Leaf Sheet Pull-Down Dismiss ------- */
  function wireLeafPanelGestures(b, k, panel, n) {
    if (!n) return;
    const tog = $(".leaf-toggle", panel);
    const sheet = $(`#leaves-sheet-${k}`, panel);
    const grabber = $(".leaves-grabber", panel);

    if (tog) {
      let tActive = false;
      let tStartX = 0;
      let tStartY = 0;
      let swiped = false;
      tog.addEventListener("pointerdown", (e) => {
        tActive = true;
        tStartX = e.clientX;
        tStartY = e.clientY;
        swiped = false;
        try { tog.setPointerCapture(e.pointerId); } catch {}
      });
      const onTogMove = (e) => {
        if (!tActive || swiped) return;
        const dx = e.clientX - tStartX;
        const dy = e.clientY - tStartY;
        if (Math.hypot(dx, dy) > 18) {
          swiped = true;
          tActive = false;
          setLeavesVisible(b, k, dy < -8 || dx > 8 ? true : !leavesOpen);
        }
      };
      const onTogEnd = () => { tActive = false; };
      panel.addEventListener("pointermove", onTogMove);
      panel.addEventListener("pointerup", onTogEnd);
      panel.addEventListener("pointercancel", onTogEnd);
      tog.addEventListener("click", () => {
        if (swiped) { swiped = false; return; }
        setLeavesVisible(b, k, !leavesOpen);
      });
    }

    if (grabber) {
      grabber.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          setLeavesVisible(b, k, false);
        }
      });
    }

    if (sheet) {
      let lpId = null;
      let sy = 0;
      let sx = 0;
      let pulling = false;
      let t0 = 0;
      let crossed = false;

      const onDown = (e) => {
        if (sheet.hidden) return;
        if (e.button !== 0 && e.pointerType === "mouse") return;
        lpId = e.pointerId;
        sy = e.clientY;
        sx = e.clientX;
        t0 = performance.now();
        pulling = false;
        crossed = false;
      };

      const onMove = (e) => {
        if (e.pointerId !== lpId) return;
        const dy = e.clientY - sy;
        const dx = e.clientX - sx;
        if (!pulling) {
          const fromGrabber = Boolean(e.target?.closest?.(".leaves-grabber"));
          if ((dy > 8 && dy > Math.abs(dx) * 1.2) || (fromGrabber && Math.abs(dy) > 5)) {
            pulling = true;
            cancelLongPress();
            e.stopPropagation();
            try { sheet.setPointerCapture(e.pointerId); } catch {}
          } else if (Math.abs(dx) > 14) {
            lpId = null;
            return;
          } else {
            return;
          }
        }
        e.stopPropagation();
        const ry =
          dy < 0
            ? -Math.sqrt(-dy) * 2.4
            : dy < 70
              ? dy * 0.8
              : 56 + Math.sqrt(dy - 70) * 5;
        sheet.style.transform = `translate3d(0, ${ry}px, 0)`;
        sheet.style.opacity = String(Math.max(0.32, 1 - Math.max(0, dy) / 220));
        if (dy > 58 && !crossed) {
          crossed = true;
          haptic("tick");
        } else if (dy <= 58) {
          crossed = false;
        }
      };

      const onUp = (e) => {
        if (e.pointerId !== lpId) return;
        lpId = null;
        if (!pulling) {
          if (e.target?.closest?.(".leaves-grabber") && e.type === "pointerup") {
            setLeavesVisible(b, k, false);
          }
          return;
        }
        e.stopPropagation();
        pulling = false;
        const isCancel = e.type === "pointercancel";
        const dy = isCancel ? 0 : e.clientY - sy;
        const vy = isCancel ? 0 : dy / Math.max(1, performance.now() - t0);
        if (!isCancel && (dy > 58 || (dy > 22 && vy > 0.38))) {
          if (!reduceMotion) {
            const anim = sheet.animate(
              [
                { transform: sheet.style.transform || "none", opacity: sheet.style.opacity || 1 },
                { transform: "translate3d(0, 48px, 0)", opacity: 0 }
              ],
              { duration: 170, easing: "cubic-bezier(.2,.8,.2,1)" }
            );
            anim.onfinish = () => setLeavesVisible(b, k, false);
          } else {
            setLeavesVisible(b, k, false);
          }
        } else {
          if (!reduceMotion) {
            sheet.animate(
              [{ transform: sheet.style.transform || "none", opacity: sheet.style.opacity || 1 }, { transform: "none", opacity: 1 }],
              { duration: 200, easing: "cubic-bezier(.2,.8,.2,1)" }
            );
          }
          sheet.style.transform = "";
          sheet.style.opacity = "";
        }
      };

      sheet.addEventListener("pointerdown", onDown);
      sheet.addEventListener("pointermove", onMove);
      sheet.addEventListener("pointerup", onUp);
      sheet.addEventListener("pointercancel", onUp);
      sheet.addEventListener("touchmove", (e) => {
        if (pulling && e.cancelable) e.preventDefault();
      }, { passive: false });
    }
  }

  /* --------- Tree SVG, Branch Tap/Swipe & Pinch-Zoom + Pan ------------ */
  let treeZoomState = { scale: 1, tx: 0, ty: 0, apply: null };

  function treeSVG(b) {
    const W = 640, H = 500, cx = W / 2, groundY = 470, trunkTop = 300;
    const n = b.branches.length;
    const spread = n <= 3 ? 100 : 150;
    let out = "";
    out += `<path class="root" stroke-width="5" d="M${cx - 8} ${groundY} C ${cx - 40} ${groundY + 8}, ${cx - 80} ${groundY + 6}, ${cx - 120} ${groundY + 22}"/>`;
    out += `<path class="root" stroke-width="4" d="M${cx + 8} ${groundY} C ${cx + 40} ${groundY + 10}, ${cx + 70} ${groundY + 8}, ${cx + 110} ${groundY + 24}"/>`;
    out += `<line class="ground" x1="${cx - 220}" y1="${groundY}" x2="${cx + 220}" y2="${groundY}"/>`;
    out += `<path class="trunk-shape" d="M${cx - 30} ${groundY} C ${cx - 22} ${groundY - 60}, ${cx - 14} ${trunkTop + 60}, ${cx - 10} ${trunkTop - 20} L ${cx + 10} ${trunkTop - 20} C ${cx + 14} ${trunkTop + 60}, ${cx + 22} ${groundY - 60}, ${cx + 30} ${groundY} Z"/>`;
    out += `<text class="trunk-label" x="${cx}" y="${groundY - 70}" transform="rotate(-90 ${cx} ${groundY - 70})" aria-hidden="true">TRUNK</text>`;

    b.branches.forEach((br, k) => {
      const t = n === 1 ? 0.5 : k / (n - 1);
      const ang = ((-spread / 2 + t * spread) * Math.PI) / 180;
      const startY = trunkTop + 40 + Math.abs(t - 0.5) * 2 * 60 - (Math.abs(t - 0.5) < 0.2 ? 50 : 0);
      const sx = cx + Math.sin(ang) * 6, sy = startY;
      const R = 205 - Math.abs(Math.sin(ang)) * 10;
      const ex = cx + Math.sin(ang) * R * 1.25, ey = trunkTop + 30 - Math.cos(ang) * R;
      const c1x = cx + Math.sin(ang) * 40, c1y = sy - 70;
      const c2x = ex - Math.sin(ang) * 50, c2y = ey + 40;
      const len = Math.round(Math.hypot(ex - sx, ey - sy) * 1.35);
      const d = (0.45 + k * 0.12).toFixed(2) + "s";
      let leaves = "";
      const L = (br.leaves || []).length;
      const P = (u) => {
        const m = 1 - u;
        return [
          m * m * m * sx + 3 * m * m * u * c1x + 3 * m * u * u * c2x + u * u * u * ex,
          m * m * m * sy + 3 * m * m * u * c1y + 3 * m * u * u * c2y + u * u * u * ey
        ];
      };
      for (let j = 0; j < L; j++) {
        const u = 0.5 + (j + 1) * (0.4 / (L + 1));
        const [px, py] = P(u), [qx, qy] = P(u + 0.02);
        const dir = (Math.atan2(qy - py, qx - px) * 180) / Math.PI;
        const side = j % 2 ? 1 : -1;
        const a = dir + side * 55;
        leaves += `<ellipse class="leaf" style="--ld:${(j * 0.08).toFixed(2)}s" cx="${(px + 13).toFixed(1)}" cy="${py.toFixed(1)}" rx="13" ry="6" transform="rotate(${a.toFixed(1)} ${px.toFixed(1)} ${py.toFixed(1)})"/>`;
      }
      const sn = Math.sin(ang);
      const side = Math.abs(sn) > 0.35;
      const anchor = sn < -0.05 ? "end" : sn > 0.05 ? "start" : "middle";
      const lblX = ex + (side ? (sn < 0 ? -26 : 26) : anchor === "end" ? 10 : anchor === "start" ? -10 : 0);
      const lblY = side ? ey + 5 : ey - 30;
      out += `<g class="grp" data-k="${k}" style="--d:${d}">
        <path class="branch" data-k="${k}" style="--len:${len}" stroke-width="${9 - Math.min(4, Math.abs(t - 0.5) * 6)}" d="M${sx.toFixed(1)} ${sy.toFixed(1)} C ${c1x.toFixed(1)} ${c1y.toFixed(1)}, ${c2x.toFixed(1)} ${c2y.toFixed(1)}, ${ex.toFixed(1)} ${ey.toFixed(1)}"/>
        <g class="leafhit" data-k="${k}" style="cursor:pointer" aria-hidden="true">${leaves}</g>
        <g class="node" style="--d:${d}" data-k="${k}" tabindex="0" role="button" aria-label="Branch ${k + 1}: ${esc(br.title)}">
          <circle class="halo" cx="${ex.toFixed(1)}" cy="${ey.toFixed(1)}" r="26"/>
          <circle cx="${ex.toFixed(1)}" cy="${ey.toFixed(1)}" r="16"/>
          <text class="num" x="${ex.toFixed(1)}" y="${ey.toFixed(1)}" aria-hidden="true">${k + 1}</text>
          <text class="lbl" x="${lblX.toFixed(1)}" y="${lblY.toFixed(1)}" text-anchor="${anchor}" aria-hidden="true">${esc(br.short || "")}</text>
        </g>
      </g>`;
    });
    return `<svg class="tree-svg ${reduceMotion ? "" : "grow"}" viewBox="-90 -10 ${W + 180} ${H + 30}" role="group" aria-label="Tree diagram of ${esc(b.title)}: a trunk with ${n} branches">${out}</svg>`;
  }

  function wireTreeInteractions(b, right) {
    const viewport = $("#tree-viewport", right);
    const canvas = $("#tree-canvas", right);
    const resetBtn = $("#zoom-reset", right);
    const zoomInBtn = $("#zoom-in", right);
    const zoomOutBtn = $("#zoom-out", right);
    if (!viewport || !canvas) return;

    let scale = 1;
    let tx = 0;
    let ty = 0;
    let suppressTreeClick = false;

    const clampPan = (s, x, y) => {
      if (s <= 1.01) return { x: 0, y: 0 };
      const rect = viewport.getBoundingClientRect();
      const minX = rect.width * (1 - s);
      const minY = rect.height * (1 - s);
      return {
        x: Math.min(rect.width * 0.12, Math.max(minX - rect.width * 0.12, x)),
        y: Math.min(rect.height * 0.12, Math.max(minY - rect.height * 0.12, y))
      };
    };

    const applyTransform = (animate = false) => {
      const clamped = clampPan(scale, tx, ty);
      tx = clamped.x;
      ty = clamped.y;
      canvas.style.transition = animate && !reduceMotion ? "transform .24s cubic-bezier(.2,.8,.2,1)" : "none";
      canvas.style.transform = scale <= 1.005 && tx === 0 && ty === 0
        ? ""
        : `translate3d(${tx.toFixed(1)}px, ${ty.toFixed(1)}px, 0) scale(${scale.toFixed(3)})`;
      const zoomed = scale > 1.02;
      viewport.classList.toggle("is-zoomed", zoomed);
      if (zoomed) viewport.setAttribute("data-no-book-swipe", "");
      else viewport.removeAttribute("data-no-book-swipe");
      if (resetBtn) {
        resetBtn.hidden = !zoomed;
        resetBtn.textContent = `${scale.toFixed(1)}×`;
      }
      treeZoomState = { scale, tx, ty, apply: setZoomAround };
    };

    function setZoomAround(nextScale, focalClientX, focalClientY, animate = true) {
      const rect = viewport.getBoundingClientRect();
      const fx = (focalClientX ?? rect.left + rect.width / 2) - rect.left;
      const fy = (focalClientY ?? rect.top + rect.height / 2) - rect.top;
      const clampedScale = Math.max(1, Math.min(3.5, nextScale));
      const ratio = clampedScale / scale;
      tx = fx - (fx - tx) * ratio;
      ty = fy - (fy - ty) * ratio;
      scale = clampedScale;
      if (scale <= 1.01) {
        scale = 1;
        tx = 0;
        ty = 0;
      }
      applyTransform(animate);
    }

    zoomInBtn?.addEventListener("click", () => setZoomAround(scale * 1.35));
    zoomOutBtn?.addEventListener("click", () => setZoomAround(scale / 1.35));
    resetBtn?.addEventListener("click", () => setZoomAround(1));

    viewport.addEventListener("wheel", (e) => {
      if (!e.ctrlKey && !e.metaKey && scale <= 1.02) return;
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) {
        const factor = Math.exp(-e.deltaY * 0.004);
        setZoomAround(scale * factor, e.clientX, e.clientY, false);
      } else {
        tx -= e.deltaX;
        ty -= e.deltaY;
        applyTransform(false);
      }
    }, { passive: false });

    // Prevent browser page zoom during 2-finger pinch on the tree SVG
    viewport.addEventListener("touchmove", (e) => {
      if (e.touches.length >= 2 && e.cancelable) {
        e.preventDefault();
      }
    }, { passive: false });

    const pts = new Map();
    let pinchStartDist = 0;
    let pinchStartScale = 1;
    let pinchMidX = 0;
    let pinchMidY = 0;
    let pinchStartTx = 0;
    let pinchStartTy = 0;
    let panStartX = 0;
    let panStartY = 0;
    let panStartTx = 0;
    let panStartTy = 0;
    let branchSwipeK = -1;
    let branchStartX = 0;
    let branchStartY = 0;
    let lastTapAt = 0;
    let lastTapX = 0;
    let lastTapY = 0;

    viewport.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 && e.pointerType === "mouse") return;
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (pts.size === 2) {
        cancelLongPress();
        suppressTreeClick = true;
        const [p1, p2] = [...pts.values()];
        pinchStartDist = Math.max(10, Math.hypot(p2.x - p1.x, p2.y - p1.y));
        pinchStartScale = scale;
        const rect = viewport.getBoundingClientRect();
        pinchMidX = (p1.x + p2.x) / 2 - rect.left;
        pinchMidY = (p1.y + p2.y) / 2 - rect.top;
        pinchStartTx = tx;
        pinchStartTy = ty;
        try { viewport.setPointerCapture(e.pointerId); } catch {}
      } else if (pts.size === 1) {
        panStartX = e.clientX;
        panStartY = e.clientY;
        panStartTx = tx;
        panStartTy = ty;
        const grp = e.target?.closest?.(".grp");
        branchSwipeK = grp && scale <= 1.02 ? +grp.dataset.k : -1;
        branchStartX = e.clientX;
        branchStartY = e.clientY;
      }
    });

    viewport.addEventListener("pointermove", (e) => {
      if (!pts.has(e.pointerId)) return;
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (pts.size === 2) {
        e.stopPropagation();
        const [p1, p2] = [...pts.values()];
        const dist = Math.max(10, Math.hypot(p2.x - p1.x, p2.y - p1.y));
        const rawScale = pinchStartScale * (dist / pinchStartDist);
        const nextScale =
          rawScale < 1
            ? Math.max(0.85, 1 - (1 - rawScale) * 0.4)
            : rawScale > 3.5
              ? 3.5 + Math.sqrt(rawScale - 3.5) * 0.45
              : rawScale;
        const rect = viewport.getBoundingClientRect();
        const curMidX = (p1.x + p2.x) / 2 - rect.left;
        const curMidY = (p1.y + p2.y) / 2 - rect.top;
        const ratio = nextScale / pinchStartScale;
        scale = nextScale;
        tx = curMidX - (pinchMidX - pinchStartTx) * ratio;
        ty = curMidY - (pinchMidY - pinchStartTy) * ratio;
        canvas.style.transition = "none";
        canvas.style.transform = `translate3d(${tx.toFixed(1)}px, ${ty.toFixed(1)}px, 0) scale(${scale.toFixed(3)})`;
        return;
      }

      if (pts.size === 1 && scale > 1.02) {
        const dx = e.clientX - panStartX;
        const dy = e.clientY - panStartY;
        if (Math.hypot(dx, dy) > 6) {
          suppressTreeClick = true;
          cancelLongPress();
          e.stopPropagation();
          tx = panStartTx + dx;
          ty = panStartTy + dy;
          applyTransform(false);
        }
        return;
      }
    });

    const endTreePointer = (e) => {
      if (!pts.has(e.pointerId)) return;
      const wasSingleTap =
        pts.size === 1 &&
        !suppressTreeClick &&
        Math.hypot(e.clientX - panStartX, e.clientY - panStartY) < 10;
      pts.delete(e.pointerId);

      if (pts.size === 0) {
        if (scale < 1 || scale > 3.5) {
          scale = Math.max(1, Math.min(3.5, scale));
          if (scale <= 1.02) { scale = 1; tx = 0; ty = 0; }
          applyTransform(true);
        } else {
          applyTransform(false);
        }
        if (wasSingleTap && e.type === "pointerup" && !e.target?.closest?.(".node, .leafhit, .branch")) {
          const nowTs = performance.now();
          if (nowTs - lastTapAt < 300 && Math.hypot(e.clientX - lastTapX, e.clientY - lastTapY) < 28) {
            setZoomAround(scale > 1.2 ? 1 : 2, e.clientX, e.clientY, true);
            lastTapAt = 0;
          } else {
            lastTapAt = nowTs;
            lastTapX = e.clientX;
            lastTapY = e.clientY;
          }
        }
        setTimeout(() => { suppressTreeClick = false; }, 40);
      } else if (pts.size === 1) {
        const rem = [...pts.values()][0];
        panStartX = rem.x;
        panStartY = rem.y;
        panStartTx = tx;
        panStartTy = ty;
      }
    };

    viewport.addEventListener("pointerup", endTreePointer);
    viewport.addEventListener("pointercancel", endTreePointer);

    // Branch & leaf click + keyboard + long-press
    $$(".node, .leafhit, .branch", right).forEach((el) => {
      const k = +el.dataset.k;
      const activate = () => {
        if (suppressTreeClick || longPressTriggered) return;
        haptic("tick");
        const reveal = el.classList.contains("leafhit") || k !== activeBranch || !leavesOpen;
        selectBranch(b, k, reveal, false, true);
      };
      el.addEventListener("click", activate);
      if (el.classList.contains("node")) {
        el.addEventListener("keydown", (e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            activate();
          }
        });
        attachLongPress(el, () => branchContextPayload(b, k));
      }
    });

    applyTransform(false);
  }

  const treeGlyph = () =>
    '<svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M11 22v-6.1A6 6 0 0 1 6 10a6 6 0 0 1 4-5.7 4 4 0 0 1 4 0A6 6 0 0 1 18 10a6 6 0 0 1-5 5.9V22z"/></svg>';

  /* --- Open Book Gestures: Edge-Back, Book Swipe, Sheet Pull-Down ------ */
  let detailGesturesWired = false;
  function wireDetailGestures() {
    if (detailGesturesWired) return;
    detailGesturesWired = true;

    let gId = null;
    let mode = ""; // "" | "edge-pending" | "edge-back" | "book-swipe" | "sheet-down"
    let sx = 0;
    let sy = 0;
    let lastX = 0;
    let lastY = 0;
    let lastTx = 0;
    let samples = [];
    let thresholdCrossed = false;
    let startedAtTop = false;
    let startedOnGrabber = false;
    let startedNoBookSwipe = false;
    let startedInLeafOrInput = false;
    let cancelAnim = null;

    const getEdgeMax = () => Math.max(16, $("#edge-back-zone")?.offsetWidth || 16);

    const isAtScrollTop = (target) => {
      if (detailInner.scrollTop > 2) return false;
      const pane = target?.closest?.(".pane");
      if (pane && pane.scrollTop > 2) return false;
      return true;
    };

    document.addEventListener("pointerdown", (e) => {
      if (openIdx < 0) return;
      if (e.button !== 0 && e.pointerType === "mouse") return;
      if (e.target?.closest?.("#ctx-backdrop:not([hidden]), .toast:not([hidden]), .speech-bar, .leaves-grabber")) return;

      if (cancelAnim) {
        try { cancelAnim.cancel(); } catch {}
        cancelAnim = null;
        resetDetailGestureStyles();
      }
      if (detailSpringRaf) {
        stopDetailSpring();
        detailGrid.style.transform = "";
        detailGrid.style.opacity = "";
      }

      // Multi-touch cancels single-pointer book gesture cleanly
      if (gId !== null && e.pointerId !== gId) {
        cleanupPartialGesture();
        return;
      }

      gId = e.pointerId;
      sx = lastX = e.clientX;
      sy = lastY = e.clientY;
      lastTx = 0;
      const edgeMax = getEdgeMax();
      mode = e.target?.id === "edge-back-zone" || sx <= edgeMax ? "edge-pending" : "";
      thresholdCrossed = false;
      startedOnGrabber = Boolean(e.target?.closest?.("#sheet-grabber, #detail-bar"));
      startedNoBookSwipe = Boolean(e.target?.closest?.("[data-no-book-swipe], textarea, input"));
      startedInLeafOrInput = Boolean(e.target?.closest?.(".leaves-sheet:not([hidden]), textarea, input"));
      startedAtTop = isAtScrollTop(e.target);
      samples = [{ x: sx, y: sy, t: performance.now() }];
    });

    // Prevent iOS WebKit UIScrollView from hijacking active horizontal book swipes, edge-back, or top pull-down
    document.addEventListener("touchmove", (e) => {
      if (openIdx < 0 || e.touches.length !== 1) return;
      if (mode === "sheet-down" || mode === "edge-back" || mode === "book-swipe") {
        if (e.cancelable) e.preventDefault();
        return;
      }
      if (gId !== null && (!mode || mode === "edge-pending")) {
        const dx = e.touches[0].clientX - sx;
        const dy = e.touches[0].clientY - sy;
        if (mode === "edge-pending" && dx > 7 && dx > Math.abs(dy)) {
          if (e.cancelable) e.preventDefault();
          return;
        }
        if (!startedNoBookSwipe && sx > getEdgeMax() && Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy) * 1.15) {
          if (e.cancelable) e.preventDefault();
          return;
        }
        if (startedAtTop && !startedInLeafOrInput && dy > 9 && dy > Math.abs(dx) * 1.25 && detailInner.scrollTop <= 0) {
          if (e.cancelable) e.preventDefault();
        }
      }
    }, { passive: false });

    document.addEventListener("pointermove", (e) => {
      if (e.pointerId !== gId || openIdx < 0) return;
      lastX = e.clientX;
      lastY = e.clientY;
      const dx = lastX - sx;
      const dy = lastY - sy;
      const t = performance.now();
      if (samples.length >= 2) {
        const prev = samples[samples.length - 1];
        const prevDir = prev.x - samples[samples.length - 2].x;
        const curDir = lastX - prev.x;
        if (Math.abs(curDir) > 4 && prevDir * curDir < 0) {
          samples = [prev];
        }
      }
      samples.push({ x: lastX, y: lastY, t });
      while (samples.length > 1 && t - samples[0].t > 90) {
        samples.shift();
      }

      if (!mode || mode === "edge-pending") {
        const edgeMax = getEdgeMax();
        // 1. Narrow left-bezel interactive back swipe (distinct from swipe-right for previous book)
        if ((mode === "edge-pending" || sx <= edgeMax) && dx > 8 && dx > Math.abs(dy) * 1.1) {
          mode = "edge-back";
          cancelLongPress();
          detail.classList.add("gesturing");
          detailScrim.hidden = false;
          try { detail.setPointerCapture(e.pointerId); } catch {}
        }
        // 2. Sheet pull-down dismiss
        else if (
          (startedOnGrabber || startedAtTop) &&
          !startedInLeafOrInput &&
          dy > 12 &&
          dy > Math.abs(dx) * 1.25 &&
          detailInner.scrollTop <= 2
        ) {
          mode = "sheet-down";
          cancelLongPress();
          detail.classList.add("gesturing");
          detailScrim.hidden = false;
          try { detail.setPointerCapture(e.pointerId); } catch {}
        }
        // 3. Horizontal 1:1 swipe left/right to switch books (drag left -> next book; drag right -> previous book)
        else if (
          sx > edgeMax &&
          !startedNoBookSwipe &&
          Math.abs(dx) > 12 &&
          Math.abs(dx) > Math.abs(dy) * 1.2
        ) {
          mode = "book-swipe";
          cancelLongPress();
          try { detail.setPointerCapture(e.pointerId); } catch {}
        }
        // Let vertical native scroll proceed undisturbed
        else if (Math.abs(dy) > 14 && Math.abs(dy) > Math.abs(dx) * 1.15) {
          gId = null;
          mode = "";
          return;
        } else {
          return;
        }
      }

      if (mode === "edge-back") {
        const x = Math.max(0, dx);
        const p = Math.min(1, x / Math.max(280, innerWidth));
        detail.style.borderRadius = "20px 0 0 20px";
        detail.style.transform = `translate3d(${x.toFixed(1)}px, 0, 0)`;
        detailScrim.style.opacity = String(((1 - p) * 0.4).toFixed(3));
        appShell.style.transform = `scale(${(0.965 + 0.035 * p).toFixed(4)})`;
        const shouldCommit = x >= innerWidth * 0.32;
        if (shouldCommit && !thresholdCrossed) {
          thresholdCrossed = true;
          haptic("tick");
        } else if (!shouldCommit) {
          thresholdCrossed = false;
        }
      } else if (mode === "sheet-down") {
        const dampedY =
          dy <= 0
            ? -Math.sqrt(-dy) * 2
            : dy < 140
              ? dy * 0.82
              : 114.8 + Math.pow(dy - 140, 0.72) * 2.2;
        const sc = Math.max(0.92, 1 - Math.max(0, dampedY) / 1800);
        detail.style.borderRadius = "22px 22px 0 0";
        detail.style.transform = `translate3d(0, ${dampedY.toFixed(1)}px, 0) scale(${sc.toFixed(4)})`;
        detailScrim.style.opacity = String(Math.max(0, 0.42 * (1 - dampedY / 360)).toFixed(3));
        const shouldCommit = dy >= 115;
        if (shouldCommit && !thresholdCrossed) {
          thresholdCrossed = true;
          haptic("light");
        } else if (!shouldCommit) {
          thresholdCrossed = false;
        }
      } else if (mode === "book-swipe") {
        const hasNext = openIdx < books.length - 1;
        const hasPrev = openIdx > 0;
        const canMove = (dx < 0 && hasNext) || (dx > 0 && hasPrev);
        // 1:1 finger tracking when neighbor exists; Apple 0.55 rubber-band at shelf ends
        const tx = canMove
          ? dx
          : Math.sign(dx) * rubberBand(Math.abs(dx), Math.max(240, innerWidth * 0.5));
        lastTx = tx;
        const op = canMove
          ? 1 - Math.min(0.18, (Math.abs(dx) / Math.max(320, innerWidth)) * 0.22)
          : 1;
        detailGrid.style.transform = `translate3d(${tx.toFixed(1)}px, 0, 0)`;
        detailGrid.style.opacity = String(op.toFixed(3));

        if (dx < -18 && hasNext && swipePeekRight) {
          swipePeekRight.textContent = `${books[openIdx + 1].title} →`;
          swipePeekRight.hidden = false;
          swipePeekRight.style.opacity = String(Math.min(1, (-dx - 18) / 56).toFixed(2));
          if (swipePeekLeft) swipePeekLeft.hidden = true;
        } else if (dx > 18 && hasPrev && swipePeekLeft) {
          swipePeekLeft.textContent = `← ${books[openIdx - 1].title}`;
          swipePeekLeft.hidden = false;
          swipePeekLeft.style.opacity = String(Math.min(1, (dx - 18) / 56).toFixed(2));
          if (swipePeekRight) swipePeekRight.hidden = true;
        } else {
          hideSwipePeeks();
        }

        const commitDist = Math.min(95, innerWidth * 0.22);
        const shouldCommit = canMove && Math.abs(dx) >= commitDist;
        if (shouldCommit && !thresholdCrossed) {
          thresholdCrossed = true;
          haptic("tick");
        } else if (!shouldCommit) {
          thresholdCrossed = false;
        }
      }
    });

    function cleanupPartialGesture() {
      gId = null;
      mode = "";
      resetDetailGestureStyles();
    }

    const endGesture = (e) => {
      if (e.pointerId !== gId) return;
      const activeMode = mode;
      gId = null;
      mode = "";
      if (!activeMode || activeMode === "edge-pending") return;

      const isCancel = e.type === "pointercancel";
      if (!isCancel && Number.isFinite(e.clientX) && (e.clientX !== 0 || Math.abs(lastX) < 30)) {
        lastX = e.clientX;
        lastY = e.clientY;
      }

      const tNow = performance.now();
      while (samples.length > 0 && tNow - samples[0].t > 90) {
        samples.shift();
      }
      let vx = 0;
      let vy = 0;
      if (!isCancel && samples.length >= 1) {
        const dt = tNow - samples[0].t;
        if (dt >= 8 && dt <= 110) {
          vx = (lastX - samples[0].x) / dt;
          vy = (lastY - samples[0].y) / dt;
        }
      }

      const dx = lastX - sx;
      const dy = lastY - sy;

      if (activeMode === "edge-back") {
        const curTr = detail.style.transform || "translate3d(0, 0, 0)";
        const commit = !isCancel && ((dx >= innerWidth * 0.32 && vx >= -0.1) || (dx > 28 && vx >= 0.45));
        if (commit) {
          haptic("light");
          if (!reduceMotion) {
            let done = false;
            const finish = () => {
              if (done) return;
              done = true;
              anim.cancel();
              close(false, { skipTransition: true });
            };
            const anim = detail.animate(
              [{ transform: curTr }, { transform: `translate3d(${innerWidth}px, 0, 0)` }],
              { duration: 200, easing: "cubic-bezier(.2,.8,.2,1)", fill: "forwards" }
            );
            detailScrim.style.opacity = "0";
            anim.onfinish = finish;
            setTimeout(finish, 220);
          } else {
            close(false, { skipTransition: true });
          }
        } else {
          resetDetailGestureStyles();
          if (!reduceMotion) {
            cancelAnim = detail.animate(
              [{ transform: curTr }, { transform: "translate3d(0, 0, 0)" }],
              { duration: 210, easing: "cubic-bezier(.2,.8,.2,1)" }
            );
            cancelAnim.onfinish = () => { cancelAnim = null; };
          }
        }
      } else if (activeMode === "sheet-down") {
        const curTr = detail.style.transform || "translate3d(0, 0, 0)";
        const commit = !isCancel && ((dy >= 115 && vy >= -0.1) || (dy > 40 && vy >= 0.48));
        if (commit) {
          haptic("light");
          if (!reduceMotion) {
            let done = false;
            const finish = () => {
              if (done) return;
              done = true;
              anim.cancel();
              close(false, { skipTransition: true });
            };
            const anim = detail.animate(
              [{ transform: curTr }, { transform: `translate3d(0, ${innerHeight}px, 0) scale(0.94)` }],
              { duration: 210, easing: "cubic-bezier(.2,.8,.2,1)", fill: "forwards" }
            );
            detailScrim.style.opacity = "0";
            anim.onfinish = finish;
            setTimeout(finish, 230);
          } else {
            close(false, { skipTransition: true });
          }
        } else {
          resetDetailGestureStyles();
          if (!reduceMotion) {
            cancelAnim = detail.animate(
              [{ transform: curTr }, { transform: "translate3d(0, 0, 0) scale(1)" }],
              { duration: 220, easing: "cubic-bezier(.2,.8,.2,1)" }
            );
            cancelAnim.onfinish = () => { cancelAnim = null; };
          }
        }
      } else if (activeMode === "book-swipe") {
        const fromTx = lastTx;
        detailGrid.style.transform = "";
        detailGrid.style.opacity = "";
        hideSwipePeeks();

        if (!isCancel && books.length > 1) {
          const commitDist = Math.min(95, innerWidth * 0.22);
          // Drag LEFT (dx < 0) -> NEXT book (+1, strictly at most 1 book, spring-settled)
          if (
            openIdx < books.length - 1 &&
            ((dx <= -commitDist && vx <= 0.08) || (dx <= -26 && vx <= -0.32))
          ) {
            haptic("tick");
            const startOffset = Math.max(56, Math.min(innerWidth * 0.7, innerWidth + fromTx));
            centerOn(openIdx + 1, true);
            open(openIdx + 1, null, {
              swap: true,
              skipVT: true,
              dir: 1,
              keepFocus: true,
              springFrom: { u0: startOffset, v0: Math.min(0, vx) }
            });
            return;
          }
          // Drag RIGHT (dx > 0) -> PREVIOUS book (-1, strictly at most 1 book, spring-settled)
          if (
            openIdx > 0 &&
            ((dx >= commitDist && vx >= -0.08) || (dx >= 26 && vx >= 0.32))
          ) {
            haptic("tick");
            const startOffset = -Math.max(56, Math.min(innerWidth * 0.7, innerWidth - fromTx));
            centerOn(openIdx - 1, true);
            open(openIdx - 1, null, {
              swap: true,
              skipVT: true,
              dir: -1,
              keepFocus: true,
              springFrom: { u0: startOffset, v0: Math.max(0, vx) }
            });
            return;
          }
        }

        if (Math.abs(fromTx) > 0.5) {
          springDetailGridFrom(fromTx, vx, 16.5);
        }
      }
    };

    document.addEventListener("pointerup", endGesture);
    document.addEventListener("pointercancel", endGesture);

    // Desktop trackpad two-finger horizontal swipe on open book (bounded, max 1 book)
    let wheelNavCooldown = 0;
    detail.addEventListener("wheel", (e) => {
      if (openIdx < 0 || books.length < 2) return;
      if (e.ctrlKey || e.metaKey) return;
      if (e.target?.closest?.("[data-no-book-swipe]")) return;
      if (Math.abs(e.deltaX) > 48 && Math.abs(e.deltaX) > Math.abs(e.deltaY) * 1.8) {
        const nowTs = performance.now();
        if (nowTs - wheelNavCooldown < 550) return;
        const dir = e.deltaX > 0 ? 1 : -1;
        const nextIdx = openIdx + dir;
        if (nextIdx < 0 || nextIdx >= books.length) return;
        wheelNavCooldown = nowTs;
        centerOn(nextIdx, true);
        open(nextIdx, null, { swap: true, skipVT: true, dir, keepFocus: true });
      }
    }, { passive: true });
  }
  wireDetailGestures();

  /* ---------------- Long-Press & Context Action Sheet ----------------- */
  let longPressTimer = 0;
  let longPressTriggered = false;
  let activeCtxPayload = null;

  function cancelLongPress() {
    clearTimeout(longPressTimer);
    longPressTimer = 0;
  }

  function attachLongPress(el, getPayload) {
    if (!el) return;
    let sx = 0;
    let sy = 0;

    el.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 && e.pointerType === "mouse") return;
      sx = e.clientX;
      sy = e.clientY;
      longPressTriggered = false;
      cancelLongPress();
      longPressTimer = setTimeout(() => {
        longPressTimer = 0;
        longPressTriggered = true;
        haptic("medium");
        openContextMenu(getPayload());
      }, 450);
    });

    const checkCancel = (e) => {
      if (longPressTimer && Math.hypot(e.clientX - sx, e.clientY - sy) > 10) {
        cancelLongPress();
      }
    };
    el.addEventListener("pointermove", checkCancel);
    el.addEventListener("pointerup", () => {
      cancelLongPress();
      if (longPressTriggered) {
        setTimeout(() => { longPressTriggered = false; }, 60);
      }
    });
    el.addEventListener("pointercancel", cancelLongPress);

    el.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      cancelLongPress();
      haptic("light");
      openContextMenu(getPayload());
    });
  }

  function canonicalBookUrl(bookId, branchIdx = -1) {
    const base = new URL("./", location.href).href;
    return branchIdx >= 0 ? `${base}#/${bookId}/branch-${branchIdx + 1}` : `${base}#/${bookId}`;
  }

  function branchContextPayload(b, k) {
    const br = b.branches[k];
    return {
      heading: `${b.title} · Branch ${k + 1}`,
      preview: `${br.title} — ${br.text}`,
      copyText: `${b.title} (${b.author}) — Branch ${k + 1}: ${br.title}\n${br.text}`,
      shareTitle: `${b.title} · ${br.title}`,
      url: canonicalBookUrl(b.id, k),
      speakText: `${br.title}. ${br.text}`
    };
  }

  function leafContextPayload(b, k, j) {
    const br = b.branches[k];
    const leaf = br.leaves[j];
    return {
      heading: `${b.title} · ${br.short || br.title} · Leaf ${j + 1}`,
      preview: leaf,
      copyText: `“${leaf}” — from ${b.title} (${b.author}, ${br.title})`,
      shareTitle: `${b.title} · Leaf`,
      url: canonicalBookUrl(b.id, k),
      speakText: leaf
    };
  }

  function openContextMenu(payload) {
    activeCtxPayload = payload;
    const backdrop = $("#ctx-backdrop");
    $("#ctx-title").textContent = payload.heading;
    $("#ctx-preview").textContent = payload.preview;
    backdrop.hidden = false;
    $('[data-ctx="copy"]', backdrop)?.focus({ preventScroll: true });
  }

  function closeContextMenu() {
    const backdrop = $("#ctx-backdrop");
    if (backdrop && !backdrop.hidden) {
      backdrop.hidden = true;
      activeCtxPayload = null;
    }
  }

  $("#ctx-cancel")?.addEventListener("click", closeContextMenu);
  $("#ctx-backdrop")?.addEventListener("click", (e) => {
    if (e.target.id === "ctx-backdrop") closeContextMenu();
  });
  (() => {
    const sheet = $("#ctx-sheet");
    if (!sheet) return;
    let pid = null, sy = 0;
    sheet.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 && e.pointerType === "mouse") return;
      pid = e.pointerId; sy = e.clientY;
    });
    sheet.addEventListener("pointermove", (e) => {
      if (e.pointerId !== pid) return;
      const dy = Math.max(0, e.clientY - sy);
      if (dy > 6) sheet.style.transform = `translate3d(0, ${(dy * 0.75).toFixed(1)}px, 0)`;
    });
    const done = (e) => {
      if (e.pointerId !== pid) return;
      pid = null;
      const dy = e.type === "pointercancel" ? 0 : e.clientY - sy;
      sheet.style.transform = "";
      if (dy > 65) closeContextMenu();
    };
    sheet.addEventListener("pointerup", done);
    sheet.addEventListener("pointercancel", done);
  })();

  $$("[data-ctx]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const p = activeCtxPayload;
      closeContextMenu();
      if (!p) return;
      const act = btn.dataset.ctx;
      if (act === "copy") {
        await copyToClipboard(p.copyText, "Copied to clipboard");
      } else if (act === "link") {
        await copyToClipboard(p.url, "Deep link copied");
      } else if (act === "share") {
        await sharePayload({ title: p.shareTitle, text: p.copyText, url: p.url });
      } else if (act === "speak") {
        const b = books[openIdx];
        if (b) speakCustomText(b, p.heading, p.speakText);
      }
    });
  });

  /* --------------------- Web Share & Clipboard ------------------------ */
  async function copyToClipboard(text, toastLabel = "Copied") {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        showToast(toastLabel);
        return true;
      }
    } catch {
      // Fallback below
    }
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand("copy"); showToast(toastLabel); } catch {}
    ta.remove();
    return true;
  }

  async function sharePayload({ title, text, url }) {
    if (typeof navigator.share === "function") {
      try {
        await navigator.share({ title, text, url });
        return;
      } catch (err) {
        if (err && err.name === "AbortError") return;
      }
    }
    await copyToClipboard(`${text}\n${url}`, "Trunk & link copied");
  }

  $("#share-btn")?.addEventListener("click", () => {
    if (openIdx < 0) return;
    const b = books[openIdx];
    const url = canonicalBookUrl(b.id, activeBranch > 0 ? activeBranch : -1);
    sharePayload({
      title: `${b.title} · Tree Book`,
      text: `${b.title} (${b.author}) — Trunk: ${b.trunk}`,
      url
    });
  });

  /* ----------------------- Screen Wake Lock --------------------------- */
  let wakeSentinel = null;
  const wakeBtn = $("#wake-btn");
  if (wakeBtn && "wakeLock" in navigator) {
    wakeBtn.hidden = false;
    wakeBtn.addEventListener("click", async () => {
      state.meta.wakeLock = !state.meta.wakeLock;
      saveState();
      if (state.meta.wakeLock && openIdx >= 0) {
        const ok = await requestWakeLock();
        showToast(ok ? "Screen will stay awake while reading" : "Wake Lock unavailable right now");
      } else {
        await releaseWakeLock();
        showToast("Screen sleep restored");
      }
    });
  }

  function syncWakeButton() {
    if (!wakeBtn) return;
    const active = Boolean(wakeSentinel && !wakeSentinel.released);
    wakeBtn.setAttribute("aria-pressed", String(active));
  }

  async function requestWakeLock() {
    if (!("wakeLock" in navigator) || openIdx < 0 || !state.meta.wakeLock) return false;
    if (wakeSentinel && !wakeSentinel.released) {
      syncWakeButton();
      return true;
    }
    try {
      wakeSentinel = await navigator.wakeLock.request("screen");
      wakeSentinel.addEventListener("release", () => {
        syncWakeButton();
      });
      syncWakeButton();
      return true;
    } catch {
      wakeSentinel = null;
      syncWakeButton();
      return false;
    }
  }

  async function releaseWakeLock() {
    if (!wakeSentinel) {
      syncWakeButton();
      return;
    }
    try {
      await wakeSentinel.release();
    } catch {}
    wakeSentinel = null;
    syncWakeButton();
  }

  function ensureWakeLockForOpenBook() {
    if (state.meta.wakeLock && openIdx >= 0 && document.visibilityState === "visible") {
      requestWakeLock();
    } else {
      syncWakeButton();
    }
  }

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      if (openIdx >= 0 && state.meta.wakeLock) {
        requestWakeLock();
      }
      navigator.serviceWorker?.controller?.postMessage({ type: "CHECK_BOOKS" });
      activeSWReg?.update().catch(() => {});
    }
  });

  addEventListener("pageshow", () => {
    activeSWReg?.update().catch(() => {});
  });

  /* --------- Speech Synthesis + Media Session + Audio Session --------- */
  let speechQueue = [];
  let speechSectionIdx = -2; // -1 = trunk, 0..N-1 = branch
  let speechActive = false;
  let speechPaused = false;
  let speechToken = 0;

  const PAUSE_SVG = '<path d="M9 6v12M15 6v12" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/>';
  const PLAY_SVG = '<path d="M8 6l10 6-10 6V6z" fill="currentColor"/>';

  function buildSectionsForBook(b) {
    const list = [
      {
        idx: -1,
        title: `Trunk · ${b.title}`,
        text: `${b.title}, by ${b.author}. Trunk: ${b.trunk}` +
          (b.trunkQuote ? ` Quote by ${b.trunkQuote.by}: ${b.trunkQuote.text}` : "")
      }
    ];
    b.branches.forEach((br, k) => {
      const leavesText = (br.leaves || []).length
        ? " Leaves: " + br.leaves.join(" ")
        : "";
      list.push({
        idx: k,
        title: `Branch ${k + 1}: ${br.short || br.title}`,
        text: `Branch ${k + 1}, ${br.title}. ${br.text}${leavesText}`
      });
    });
    return list;
  }

  function configureAudioAndMediaSession(b, sectionTitle) {
    try {
      if (navigator.audioSession) {
        navigator.audioSession.type = "playback";
      }
    } catch {}
    if (!("mediaSession" in navigator) || typeof MediaMetadata === "undefined") return;
    try {
      const coverUrl = new URL(b.cover, location.href).href;
      const iconUrl = new URL("icons/icon-512.png", location.href).href;
      const coverType = b.cover.endsWith(".svg") ? "image/svg+xml" : "image/jpeg";
      navigator.mediaSession.metadata = new MediaMetadata({
        title: sectionTitle,
        artist: b.author,
        album: `${b.title} · Tree Book`,
        artwork: [
          { src: coverUrl, sizes: "512x512", type: coverType },
          { src: iconUrl, sizes: "512x512", type: "image/png" }
        ]
      });
      navigator.mediaSession.playbackState = speechPaused ? "paused" : "playing";
      const handlers = {
        play: () => resumeSpeech(),
        pause: () => pauseSpeech(),
        stop: () => stopSpeech(),
        previoustrack: () => stepSpeech(-1),
        nexttrack: () => stepSpeech(1)
      };
      for (const [action, fn] of Object.entries(handlers)) {
        try { navigator.mediaSession.setActionHandler(action, fn); } catch {}
      }
    } catch {}
  }

  function syncSpeechButtons() {
    const trunkBtn = $("#speak-trunk");
    if (trunkBtn) {
      const on = speechActive && speechSectionIdx === -1;
      trunkBtn.setAttribute("aria-pressed", String(on));
      const sp = trunkBtn.querySelector("span");
      if (sp) sp.textContent = on ? (speechPaused ? "Paused" : "Stop") : "Read trunk";
    }
    const brBtn = $("#speak-branch");
    if (brBtn) {
      const on = speechActive && speechSectionIdx === activeBranch;
      brBtn.setAttribute("aria-pressed", String(on));
      const sp = brBtn.querySelector("span");
      if (sp) sp.textContent = on ? (speechPaused ? "Paused" : "Stop") : "Read branch";
    }
    const bar = $("#speech-bar");
    if (bar) {
      bar.hidden = !speechActive;
      bar.classList.toggle("paused", speechPaused);
    }
    const icon = $("#speech-toggle-icon");
    const toggleBtn = $("#speech-toggle");
    if (icon && toggleBtn) {
      icon.innerHTML = speechPaused ? PLAY_SVG : PAUSE_SVG;
      toggleBtn.setAttribute("aria-label", speechPaused ? "Resume reading" : "Pause reading");
    }
  }

  function speakFromQueueIndex(b, pos) {
    if (!("speechSynthesis" in window)) return;
    if (pos < 0 || pos >= speechQueue.length) {
      stopSpeech();
      return;
    }
    const item = speechQueue[pos];
    speechSectionIdx = item.idx;
    speechActive = true;
    speechPaused = false;
    const myToken = ++speechToken;

    if (item.idx >= 0 && item.idx !== activeBranch && openIdx >= 0) {
      selectBranch(b, item.idx, leavesOpen, false, false);
    }

    $("#speech-label").textContent = item.title;
    configureAudioAndMediaSession(b, item.title);
    syncSpeechButtons();

    try { speechSynthesis.cancel(); } catch {}
    const utter = new SpeechSynthesisUtterance(item.text);
    utter.lang = "en-US";
    utter.rate = 1.0;
    utter.onend = () => {
      if (myToken !== speechToken) return;
      if (pos + 1 < speechQueue.length) {
        speakFromQueueIndex(b, pos + 1);
      } else {
        stopSpeech();
      }
    };
    utter.onerror = (ev) => {
      if (myToken !== speechToken) return;
      stopSpeech();
      if (ev && ev.error && ev.error !== "interrupted" && ev.error !== "canceled") {
        showToast("Voice narration unavailable on this device");
      }
    };
    try {
      speechSynthesis.speak(utter);
    } catch {
      stopSpeech();
    }
  }

  function toggleSpeakSection(b, sectionIdx) {
    if (!("speechSynthesis" in window)) {
      showToast("Speech synthesis not supported on this browser");
      return;
    }
    if (speechActive && speechSectionIdx === sectionIdx) {
      stopSpeech();
      return;
    }
    speechQueue = buildSectionsForBook(b);
    const pos = speechQueue.findIndex((s) => s.idx === sectionIdx);
    speakFromQueueIndex(b, Math.max(0, pos));
  }

  function speakCustomText(b, label, text) {
    if (!("speechSynthesis" in window)) return;
    speechQueue = [{ idx: -99, title: label, text }];
    speakFromQueueIndex(b, 0);
  }

  function pauseSpeech() {
    if (!speechActive || speechPaused) return;
    try { speechSynthesis.pause(); } catch {}
    speechPaused = true;
    if (navigator.mediaSession) navigator.mediaSession.playbackState = "paused";
    syncSpeechButtons();
  }

  function resumeSpeech() {
    if (!speechActive || !speechPaused) return;
    try { speechSynthesis.resume(); } catch {}
    speechPaused = false;
    if (navigator.mediaSession) navigator.mediaSession.playbackState = "playing";
    syncSpeechButtons();
  }

  function stepSpeech(delta) {
    if (!speechActive || openIdx < 0) return;
    const b = books[openIdx];
    const curPos = speechQueue.findIndex((s) => s.idx === speechSectionIdx);
    if (curPos < 0) return;
    const nextPos = Math.max(0, Math.min(speechQueue.length - 1, curPos + delta));
    speakFromQueueIndex(b, nextPos);
  }

  function stopSpeech() {
    speechToken++;
    speechActive = false;
    speechPaused = false;
    speechSectionIdx = -2;
    try { window.speechSynthesis?.cancel(); } catch {}
    try {
      if (navigator.mediaSession) navigator.mediaSession.playbackState = "none";
    } catch {}
    syncSpeechButtons();
  }

  $("#speech-toggle")?.addEventListener("click", () => (speechPaused ? resumeSpeech() : pauseSpeech()));
  $("#speech-prev")?.addEventListener("click", () => stepSpeech(-1));
  $("#speech-next")?.addEventListener("click", () => stepSpeech(1));
  $("#speech-stop")?.addEventListener("click", stopSpeech);

  /* ------------------ Method Info Sheet ------------------------------- */
  const methodBackdrop = $("#method-backdrop");
  const methodSheet = $("#method-sheet");
  function openMethodSheet() {
    if (!methodBackdrop) return;
    methodBackdrop.hidden = false;
    $("#method-close")?.focus({ preventScroll: true });
  }
  function closeMethodSheet() {
    if (methodBackdrop && !methodBackdrop.hidden) {
      methodBackdrop.hidden = true;
      $("#method-btn")?.focus({ preventScroll: true });
    }
  }
  $("#method-btn")?.addEventListener("click", openMethodSheet);
  $("#method-close")?.addEventListener("click", closeMethodSheet);
  methodBackdrop?.addEventListener("click", (e) => {
    if (e.target === methodBackdrop) closeMethodSheet();
  });
  if (methodSheet) {
    let mPid = null, mSy = 0;
    methodSheet.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 && e.pointerType === "mouse") return;
      mPid = e.pointerId; mSy = e.clientY;
    });
    methodSheet.addEventListener("pointermove", (e) => {
      if (e.pointerId !== mPid) return;
      const dy = Math.max(0, e.clientY - mSy);
      if (dy > 6) methodSheet.style.transform = `translate3d(0, ${(dy * 0.75).toFixed(1)}px, 0)`;
    });
    const mDone = (e) => {
      if (e.pointerId !== mPid) return;
      mPid = null;
      const dy = e.type === "pointercancel" ? 0 : e.clientY - mSy;
      methodSheet.style.transform = "";
      if (dy > 65) closeMethodSheet();
    };
    methodSheet.addEventListener("pointerup", mDone);
    methodSheet.addEventListener("pointercancel", mDone);
  }

  /* ------------------ Keyboard & Button Wiring ------------------------ */
  $("#close")?.addEventListener("click", () => close(false));
  $("#prev")?.addEventListener("click", () =>
    open((openIdx - 1 + books.length) % books.length, null, { swap: true, dir: -1 })
  );
  $("#next")?.addEventListener("click", () =>
    open((openIdx + 1) % books.length, null, { swap: true, dir: 1 })
  );

  document.addEventListener("keydown", (e) => {
    const inEditable = Boolean(e.target?.matches?.("textarea, input, [contenteditable]"));

    if (methodBackdrop && !methodBackdrop.hidden) {
      if (e.key === "Escape") {
        closeMethodSheet();
        e.preventDefault();
      }
      return;
    }

    if (!$("#ctx-backdrop")?.hidden) {
      if (e.key === "Escape") {
        closeContextMenu();
        e.preventDefault();
      }
      return;
    }

    if (openIdx < 0) {
      if (!inEditable && e.key === "r" && !e.metaKey && !e.ctrlKey && !e.altKey) {
        $("#random-btn")?.click();
      }
      return;
    }

    if (e.key === "Escape" || (!inEditable && e.key === "Backspace")) {
      if (treeZoomState.scale > 1.02 && treeZoomState.apply) {
        treeZoomState.apply(1);
      } else if (leavesOpen) {
        setLeavesVisible(books[openIdx], activeBranch, false);
      } else {
        close(false);
      }
      e.preventDefault();
      return;
    }

    if (e.key === "Tab") {
      const f = $$('button, [tabindex="0"], a[href], textarea', detail).filter((el) => !el.closest("[hidden]"));
      if (!f.length) return;
      if (e.shiftKey && document.activeElement === f[0]) {
        f[f.length - 1].focus();
        e.preventDefault();
      } else if (!e.shiftKey && document.activeElement === f[f.length - 1]) {
        f[0].focus();
        e.preventDefault();
      }
      return;
    }

    if (inEditable) return;

    const inTabs = Boolean(e.target?.closest?.(".branch-tabs"));
    if (!inTabs && e.key === "ArrowLeft" && !e.metaKey && !e.ctrlKey) {
      open((openIdx - 1 + books.length) % books.length, null, { swap: true, dir: -1 });
      e.preventDefault();
    } else if (!inTabs && e.key === "ArrowRight" && !e.metaKey && !e.ctrlKey) {
      open((openIdx + 1) % books.length, null, { swap: true, dir: 1 });
      e.preventDefault();
    } else if (e.key >= "1" && e.key <= "9") {
      const b = books[openIdx];
      const idx = Number(e.key) - 1;
      if (b && idx < b.branches.length) {
        selectBranch(b, idx, leavesOpen, false, true);
      }
    } else if (e.key === "l" || e.key === "L") {
      const b = books[openIdx];
      if (b) setLeavesVisible(b, activeBranch, !leavesOpen);
    } else if (e.key === "+" || e.key === "=") {
      treeZoomState.apply?.(treeZoomState.scale * 1.3);
    } else if (e.key === "-") {
      treeZoomState.apply?.(treeZoomState.scale / 1.3);
    } else if (e.key === "0") {
      treeZoomState.apply?.(1);
    } else if (e.key === "s" || e.key === "S") {
      const b = books[openIdx];
      if (b) toggleSpeakSection(b, -1);
    }
  });

  /* ------------ Deep Links, Shortcuts & Share Target ------------------ */
  function parseHash() {
    const m = location.hash.match(/^#\/([^/?#]+)(?:\/branch-(\d+))?/);
    if (!m) return null;
    return {
      id: decodeURIComponent(m[1]),
      branch: m[2] ? Math.max(0, parseInt(m[2], 10) - 1) : 0
    };
  }

  function handleLaunchParams(targetUrl = location.href) {
    if (!books.length) return;
    let urlObj;
    try {
      urlObj = new URL(targetUrl, location.href);
    } catch {
      return;
    }
    const params = urlObj.searchParams;
    const shortcut = params.get("shortcut");
    const sharedTitle = params.get("title") || "";
    const sharedText = params.get("text") || "";
    const sharedUrl = params.get("url") || "";

    if (shortcut) {
      let idx = -1;
      if (shortcut === "latest") {
        idx = books.length - 1;
      } else if (shortcut === "random") {
        idx = Math.floor(Math.random() * books.length);
      } else if (shortcut === "continue") {
        idx = books.findIndex((b) => b.id === state.meta.lastBookId);
        if (idx < 0) idx = books.findIndex((b) => !state.books[b.id]?.openedAt);
        if (idx < 0) idx = books.length - 1;
      }
      if (idx >= 0 && books[idx]) {
        history.replaceState({ book: books[idx].id }, "", `${urlObj.pathname}#/${books[idx].id}`);
      }
      return;
    }

    if (sharedTitle || sharedText || sharedUrl) {
      const needle = `${sharedTitle} ${sharedText} ${sharedUrl}`.toLowerCase();
      const matchIdx = books.findIndex(
        (b) =>
          needle.includes(b.title.toLowerCase()) ||
          needle.includes(b.id.toLowerCase()) ||
          (b.link && sharedUrl && b.link.toLowerCase() === sharedUrl.toLowerCase())
      );
      history.replaceState({}, "", urlObj.pathname + urlObj.hash);
      if (matchIdx >= 0) {
        history.replaceState({ book: books[matchIdx].id }, "", `${urlObj.pathname}#/${books[matchIdx].id}`);
      } else {
        requestAnimationFrame(() => {
          centerOn(books.length);
          showToast(`Shared: ${(sharedTitle || sharedUrl || sharedText).slice(0, 42)}`, 3200);
        });
      }
    }
  }

  if ("launchQueue" in window && window.launchQueue?.setConsumer) {
    window.launchQueue.setConsumer((launchParams) => {
      if (launchParams?.targetURL) {
        handleLaunchParams(launchParams.targetURL);
        route();
      }
    });
  }

  function route() {
    if (!books.length) return;
    const parsed = parseHash();
    if (!parsed) {
      if (openIdx >= 0) close(true);
      return;
    }
    if (parsed.id === "latest") {
      const last = books[books.length - 1];
      if (last) history.replaceState({}, "", `#/${last.id}`);
      return route();
    }
    if (parsed.id === "random") {
      const pick = books[Math.floor(Math.random() * books.length)];
      if (pick) history.replaceState({}, "", `#/${pick.id}`);
      return route();
    }

    const i = books.findIndex((b) => b.id === parsed.id);
    if (i >= 0) {
      const branch = Math.min(parsed.branch, books[i].branches.length - 1);
      if (i !== openIdx) {
        if (openIdx >= 0) {
          open(i, null, { swap: true, branch, fromRoute: true });
        } else {
          centerOn(i, true);
          requestAnimationFrame(() =>
            open(i, slots[i]?.querySelector("button"), { branch, fromRoute: true })
          );
        }
      } else if (branch !== activeBranch) {
        selectBranch(books[i], branch, false, true, true);
      }
    } else if (openIdx >= 0) {
      close(true);
    }
  }

  addEventListener("popstate", route);
  addEventListener("hashchange", route);

  /* ------------- Install Prompt & iOS Add to Home Screen -------------- */
  let deferredInstallPrompt = null;
  const installBtn = $("#install-btn");

  addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    if (installBtn && !isStandalone()) installBtn.hidden = false;
  });

  installBtn?.addEventListener("click", async () => {
    if (!deferredInstallPrompt) return;
    deferredInstallPrompt.prompt();
    try { await deferredInstallPrompt.userChoice; } catch {}
    deferredInstallPrompt = null;
    installBtn.hidden = true;
  });

  addEventListener("appinstalled", () => {
    deferredInstallPrompt = null;
    if (installBtn) installBtn.hidden = true;
    showToast("Tree Book installed");
  });

  const iosBanner = $("#ios-a2hs");
  if (iosBanner && isIOS() && !isStandalone() && !state.meta.a2hsDismissed) {
    iosBanner.hidden = false;
    $("#ios-a2hs-close")?.addEventListener("click", () => {
      iosBanner.hidden = true;
      state.meta.a2hsDismissed = true;
      saveState();
    });
  }

  /* -------------- Dynamic iOS Apple Startup Splash Screens ------------ */
  function generateIOSSplashScreens() {
    if (!isIOS() || isStandalone()) return;
    const dpr = window.devicePixelRatio || 2;
    const sw = screen.width;
    const sh = screen.height;
    if (!sw || !sh) return;

    const img = new Image();
    img.src = "icons/icon-512.png";
    img.onload = () => {
      try {
        const makeSplash = (w, h) => {
          const c = document.createElement("canvas");
          c.width = w * dpr;
          c.height = h * dpr;
          const ctx = c.getContext("2d");
          ctx.fillStyle = "#f4f0e8";
          ctx.fillRect(0, 0, c.width, c.height);
          const size = Math.round(Math.min(c.width, c.height) * 0.28);
          ctx.drawImage(img, (c.width - size) / 2, (c.height - size) / 2, size, size);
          return c.toDataURL("image/png");
        };
        const pUrl = makeSplash(sw, sh);
        const lUrl = makeSplash(sh, sw);
        const pLink = document.createElement("link");
        pLink.rel = "apple-touch-startup-image";
        pLink.media = `screen and (device-width: ${sw}px) and (device-height: ${sh}px) and (-webkit-device-pixel-ratio: ${dpr}) and (orientation: portrait)`;
        pLink.href = pUrl;
        const lLink = document.createElement("link");
        lLink.rel = "apple-touch-startup-image";
        lLink.media = `screen and (device-width: ${sw}px) and (device-height: ${sh}px) and (-webkit-device-pixel-ratio: ${dpr}) and (orientation: landscape)`;
        lLink.href = lUrl;
        document.head.append(pLink, lLink);
      } catch {
        // Ignore canvas memory limits
      }
    };
  }
  generateIOSSplashScreens();

  /* -------------- Service Worker Registration & Update Toast ---------- */
  if ("serviceWorker" in navigator) {
    let waitingWorker = null;
    let refreshing = false;
    const updateToast = $("#update-toast");

    let swUpgraded = false;
    const updateActionBtn = $("#update-refresh");

    const showUpdateToast = (worker = null, label = "New books available · tap to refresh") => {
      if (worker) waitingWorker = worker;
      if (updateActionBtn) updateActionBtn.textContent = label;
      if (updateToast) updateToast.hidden = false;
    };

    $("#update-dismiss")?.addEventListener("click", () => {
      if (updateToast) updateToast.hidden = true;
    });

    $("#update-refresh")?.addEventListener("click", async () => {
      if (updateToast) updateToast.hidden = true;
      if (waitingWorker) {
        waitingWorker.postMessage({ type: "SKIP_WAITING" });
        return;
      }
      if (swUpgraded) {
        location.reload();
        return;
      }
      try {
        const res = await fetch("books.json", { cache: "no-store" });
        if (res.ok) {
          const keepId = openIdx >= 0 ? books[openIdx]?.id : null;
          const data = await res.json();
          books = data.books || [];
          buildShelf();
          updateAppBadge();
          if (keepId) {
            const ni = books.findIndex((b) => b.id === keepId);
            if (ni >= 0) open(ni, null, { swap: true, branch: activeBranch, fromRoute: true });
          }
          showToast("Shelf updated");
        }
      } catch {
        location.reload();
      }
    });

    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (!waitingWorker || refreshing) return;
      refreshing = true;
      location.reload();
    });

    navigator.serviceWorker.addEventListener("message", (event) => {
      if (event.data?.type === "SW_UPDATED") {
        swUpgraded = true;
        showUpdateToast(null, "App updated · tap to reload");
      } else if (event.data?.type === "BOOKS_UPDATED") {
        if (!swUpgraded) showUpdateToast(null, "New books available · tap to refresh");
      } else if (event.data?.type === "NETWORK_OFFLINE") {
        const pill = $("#offline-pill");
        if (pill) pill.hidden = false;
      }
    });

    addEventListener("load", async () => {
      try {
        const reg = await navigator.serviceWorker.register("sw.js", { scope: "./" });
        activeSWReg = reg;
        if (reg.waiting && navigator.serviceWorker.controller) {
          showUpdateToast(reg.waiting, "App updated · tap to reload");
        }
        reg.addEventListener("updatefound", () => {
          const installing = reg.installing;
          if (!installing) return;
          installing.addEventListener("statechange", () => {
            if (installing.state === "installed" && navigator.serviceWorker.controller) {
              showUpdateToast(installing, "App updated · tap to reload");
            }
          });
        });
      } catch {
        // SW unavailable on insecure non-localhost origins
      }
    });
  }
})();
