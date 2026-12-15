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
  let activeCategory = "all"; // all | start-here | category slug
  let searchQuery = "";
  let visibleBookIdxs = [];
  let dataOrderIds = [];
  // Shelf arrange (v57), see the "Shelf arrange" section.
  const arrange = {
    on: false, // a book is carried, or keyboard arranging is on
    s: null, // the carried book's gesture: { id, kb, ac } (null = nothing carried)
    kbMode: false, // the Arrange chip: keyboard arranging (Done / Escape end it)
    press: null, // a pending long press
    anim: false, held: -1, settling: -1, // slot offsets are live (carrying, or the set-down after it)
    off: [], vel: [], tgt: [], pend: [], startAt: [], lean: [], wx: [], wl: [],
    vis: [], others: [], pos: 0, startPos: 0, ow: [], ml: [], half: [], prefix: [], x0: 0, shelfL: 0, shelfR: 0,
    px: 0, grab: 0, tilt: 0, lastPx: 0, lastPt: 0, pvel: 0,
    liftK: 0, liftV: 0, lift0: null, setK: 0, setV: 0, setTilt: 0, setFrom: null, foldPending: null,
    raf: 0, lastTs: 0, swallowUntil: 0, pointers: new Set(), nListen: 0, lastId: -1,
  };
  const CATEGORY_KEY = "treebook.categoryFilter";
  const CATEGORY_DEFS = [
    { slug: "build-the-company", label: "Build the Company" },
    { slug: "craft-and-taste", label: "Craft & Taste" },
    { slug: "health-and-longevity", label: "Health & Longevity" },
    { slug: "money-and-risk", label: "Money & Risk" },
    { slug: "people", label: "People" },
    { slug: "judgment-and-execution", label: "Judgment & Execution" },
    { slug: "biography", label: "Biography" }
  ];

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
  // v36: iPhone installed app: CSS reserves the top-right corner where iOS draws its window control
  if (isIOS() && isStandalone()) document.documentElement.classList.add("ios-standalone");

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

  /* ---------------------- Text edits (pencil) -------------------------- */
  // Per-book overlays on the original books.json text, stored in localStorage (mirrored to
  // IndexedDB). Shape: { [bookId]: { trunk?, branches?: { [k]: text }, leaves?: { [k]: { [j]: text } } } }
  const EDITS_LS_KEY = "tb-text-edits-v1";
  let textEdits = {};
  try {
    textEdits = JSON.parse(localStorage.getItem(EDITS_LS_KEY) || "{}") || {};
  } catch {
    textEdits = {};
  }
  let editMode = false;

  function saveTextEdits() {
    try { localStorage.setItem(EDITS_LS_KEY, JSON.stringify(textEdits)); } catch {}
    openIDB().then((db) => {
      if (!db) return;
      try {
        db.transaction(DB_STORE, "readwrite").objectStore(DB_STORE).put(structuredClone(textEdits), "text-edits");
      } catch {}
    }).catch(() => {});
  }

  async function hydrateTextEditsFromIDB() {
    const db = await openIDB();
    if (!db) return;
    try {
      const saved = await new Promise((resolve) => {
        const req = db.transaction(DB_STORE, "readonly").objectStore(DB_STORE).get("text-edits");
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      });
      if (saved && typeof saved === "object" && !Object.keys(textEdits).length) {
        textEdits = saved;
        try { localStorage.setItem(EDITS_LS_KEY, JSON.stringify(textEdits)); } catch {}
      }
    } catch {}
  }

  function trunkText(b) {
    const e = textEdits[b.id];
    return e && typeof e.trunk === "string" ? e.trunk : b.trunk;
  }
  function branchText(b, k) {
    const e = textEdits[b.id]?.branches?.[k];
    return typeof e === "string" ? e : b.branches[k].text;
  }
  function leafText(b, k, j) {
    const e = textEdits[b.id]?.leaves?.[k]?.[j];
    return typeof e === "string" ? e : String(b.branches[k].leaves[j]);
  }
  function bookHasEdits(id) {
    const e = textEdits[id];
    if (!e) return false;
    if (typeof e.trunk === "string") return true;
    if (e.branches && Object.keys(e.branches).length) return true;
    if (e.leaves && Object.values(e.leaves).some((m) => m && Object.keys(m).length)) return true;
    return false;
  }
  function setEdit(bookId, kind, k, j, value, original) {
    const e = (textEdits[bookId] ||= {});
    const same = value.trim() === String(original ?? "").trim();
    if (kind === "trunk") {
      if (same) delete e.trunk; else e.trunk = value;
    } else if (kind === "branch") {
      e.branches ||= {};
      if (same) delete e.branches[k]; else e.branches[k] = value;
      if (!Object.keys(e.branches).length) delete e.branches;
    } else if (kind === "leaf") {
      e.leaves ||= {};
      e.leaves[k] ||= {};
      if (same) delete e.leaves[k][j]; else e.leaves[k][j] = value;
      if (!Object.keys(e.leaves[k]).length) delete e.leaves[k];
      if (!Object.keys(e.leaves).length) delete e.leaves;
    }
    if (!bookHasEdits(bookId)) delete textEdits[bookId];
    saveTextEdits();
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

  function categorySlugify(label) {
    return String(label || "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/&/g, " and ")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
  }

  function foldText(s) {
    return String(s || "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "");
  }

  function bookMatchesSearch(b, q) {
    if (!q) return true;
    const hay = foldText(`${b.title} ${b.author} ${b.subtitle || ""}`);
    const words = hay.split(/[^a-z0-9]+/).filter(Boolean);
    if (words.some((w) => w.startsWith(q))) return true;
    return hay.includes(q);
  }

  function bookMatchesCategory(b, cat) {
    if (!cat || cat === "all") return true;
    if (cat === "start-here") return b.tag === "Start here";
    if (cat.startsWith(USER_CAT_PREFIX)) return bookUserCatIds(b.id).includes(cat);
    const labels = b.categories || [];
    return labels.some((label) => categorySlugify(label) === cat);
  }

  function computeVisibleBookIdxs() {
    const q = foldText(searchQuery).trim();
    const idxs = [];
    books.forEach((b, i) => {
      if (bookMatchesCategory(b, activeCategory) && bookMatchesSearch(b, q)) idxs.push(i);
    });
    return idxs;
  }

  function firstVisibleSlotIndex() {
    if (!visibleBookIdxs.length) return -1;
    return visibleBookIdxs[0];
  }

  // v43: a saved/hashed user category that was deleted or emptied falls back to All.
  function normalizeActiveCategory() {
    if (!activeCategory.startsWith(USER_CAT_PREFIX)) return;
    const known = getUserCat(activeCategory) && (!books.length || booksInUserCat(activeCategory).length);
    if (known) return;
    activeCategory = "all";
    try { localStorage.setItem(CATEGORY_KEY, "all"); } catch {}
    if (/^#\/c\//.test(location.hash) && openIdx < 0) history.replaceState({}, "", location.pathname + location.search);
  }

  function applyShelfFilter({ center = true, syncHash = false } = {}) {
    if (arrange.on || arrange.anim) stopArranging();
    normalizeActiveCategory();
    visibleBookIdxs = computeVisibleBookIdxs();
    const visible = new Set(visibleBookIdxs);
    const empty = $("#shelf-empty");
    slots.forEach((slot, i) => {
      const b = books[i];
      const isGhost = slot.classList.contains("ghost") || !b;
      if (isGhost) {
        const showGhost = activeCategory === "all" && !searchQuery.trim();
        slot.classList.toggle("is-filtered-out", !showGhost);
        return;
      }
      slot.classList.toggle("is-filtered-out", !visible.has(i));
    });
    if (empty) empty.hidden = visibleBookIdxs.length > 0;
    refreshShelfProgressUI();
    const after = () => {
      measureSlots();
      if (center) {
        const idx = firstVisibleSlotIndex();
        if (idx >= 0) centerOn(idx, true);
        else if (slots.length) {
          // keep shelf calm when empty
          shelfX = 0;
          if (shelfTrack) shelfTrack.style.transform = "translate3d(0,0,0)";
        }
      } else if (current >= 0 && slots[current]?.classList.contains("is-filtered-out")) {
        const idx = firstVisibleSlotIndex();
        if (idx >= 0) centerOn(idx, true);
      }
    };
    if (reduceMotion) after();
    else setTimeout(after, 300);
    if (syncHash) syncFilterHash();
    renderCategoryChips();
  }

  function syncFilterHash() {
    if (openIdx >= 0) return;
    if (activeCategory && activeCategory !== "all") {
      const target = `#/c/${activeCategory}`;
      if (location.hash !== target) history.replaceState({ category: activeCategory }, "", target);
    } else if (/^#\/c\//.test(location.hash)) {
      history.replaceState({}, "", location.pathname + location.search);
    }
  }

  // polish2: the chip row's left fade shows only once it has scrolled off its start.
  (function bindChipFade() {
    const row = $("#cat-chips");
    const wrap = row?.closest(".cat-chips-wrap");
    if (!row || !wrap) return;
    const sync = () => wrap.classList.toggle("scrolled", row.scrollLeft > 1);
    row.addEventListener("scroll", sync, { passive: true });
    sync();
  })();

  function renderCategoryChips() {
    const host = $("#cat-chips");
    if (!host || !books.length) return;
    const startCount = books.filter((b) => b.tag === "Start here").length;
    const items = [
      { slug: "all", label: "All", count: books.length },
      { slug: "start-here", label: "Start here", count: startCount }
    ];
    CATEGORY_DEFS.forEach((def) => {
      const count = books.filter((b) => (b.categories || []).some((c) => categorySlugify(c) === def.slug)).length;
      if (count) items.push({ ...def, count });
    });
    // v43: user categories follow the built-in chips; empty ones are not shown.
    liveUserCats().forEach((c) => {
      const count = booksInUserCat(c.id).length;
      if (count) items.push({ slug: c.id, label: c.name, count, user: true });
    });
    host.innerHTML = items
      .map(
        (it) =>
          `<button type="button" class="cat-chip${it.user ? " is-user" : ""}" data-cat="${esc(it.slug)}" aria-pressed="${activeCategory === it.slug ? "true" : "false"}"${it.user ? ` aria-label="Your category ${esc(it.label)}, ${it.count} ${it.count === 1 ? "book" : "books"}"` : ""}>${it.user ? '<span class="uc-dot" aria-hidden="true"></span>' : ""}<span>${esc(it.label)}</span><span class="chip-count">${it.count}</span></button>`
      )
      .join("") +
      // v56: the quiet way into arranging for mouse and keyboard users (touch: hold a book)
      `<button type="button" class="arrange-chip" id="arrange-btn" aria-pressed="${arrange.on ? "true" : "false"}" aria-label="Arrange shelf: change the order of your books"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 7h13M7 7l3-3M7 7l3 3M17 17H4m13 0l-3-3m3 3l-3 3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg><span>Arrange</span></button>`;
    $("#arrange-btn", host)?.addEventListener("click", toggleArrangeFromButton);
    $$(".cat-chip", host).forEach((btn) => {
      btn.addEventListener("click", () => {
        // v36: tapping the active chip unselects it (back to All, which may be scrolled out of view)
        const slug = btn.dataset.cat === activeCategory ? "all" : btn.dataset.cat;
        activeCategory = slug;
        try { localStorage.setItem(CATEGORY_KEY, slug); } catch {}
        haptic("tick");
        applyShelfFilter({ center: true, syncHash: true });
        if (slug === "all") host.scrollTo({ left: 0, behavior: reduceMotion ? "auto" : "smooth" });
      });
    });
  }

  function refreshShelfProgressUI() {
    if (!books.length) return;
    const countEl = $("#count");
    if (countEl) {
      const n = visibleBookIdxs.length || (searchQuery || activeCategory !== "all" ? 0 : books.length);
      const showingFiltered = Boolean(searchQuery.trim()) || activeCategory !== "all";
      if (showingFiltered) {
        countEl.textContent = n === books.length
          ? `${n} ${n === 1 ? "book" : "books"}`
          : `${n} of ${books.length}`;
      } else {
        countEl.textContent = `${books.length} ${books.length === 1 ? "book" : "books"}`;
      }
    }
    // v36: the visible count lives in the search field (placeholder when idle, a quiet
    // "3 of 17" inside the field while searching) instead of floating in the header.
    const inCat = books.filter((b) => bookMatchesCategory(b, activeCategory)).length;
    const input = $("#search-input");
    if (input) input.placeholder = `Search ${inCat} ${inCat === 1 ? "book" : "books"} or authors`;
    const searchCount = $("#search-count");
    if (searchCount) {
      const q = Boolean(searchQuery.trim());
      searchCount.hidden = !q;
      if (q) searchCount.textContent = `${visibleBookIdxs.length} of ${inCat}`;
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
  hydrateTextEditsFromIDB();

  try {
    const savedCat = localStorage.getItem(CATEGORY_KEY);
    if (savedCat) activeCategory = savedCat;
  } catch {}

  fetch("books.json")
    .then((r) => r.json())
    .then((data) => {
      books = applySavedShelfOrder(data.books || []);
      buildShelf({ skipAutoCenter: true });
      updateAppBadge();
      handleLaunchParams();
      const parsed = parseHash();
      if (parsed?.kind === "category") {
        activeCategory = parsed.category;
        try { localStorage.setItem(CATEGORY_KEY, activeCategory); } catch {}
        applyShelfFilter({ center: true, syncHash: false });
      }
      const routeIdx = parsed?.kind === "book" ? books.findIndex((b) => b.id === parsed.id) : -1;
      const startIdx = routeIdx >= 0 ? routeIdx : Math.max(0, firstVisibleSlotIndex());
      if (startIdx >= 0) centerOn(startIdx, true);
      route();
      wireShelfSearch();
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
        <button class="book3d ${b.kind === "essay" || b.kind === "article" ? "essay" : ""}" type="button" style="--w:${s.width || 54}px" data-sw="${s.width || 54}" data-i="${i}" data-id="${esc(b.id)}"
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
        if (nowTs - spineTapAt < 700 && e.currentTarget === spineTapBtn) return; // the tap already opened it
        if (arrangeSwallowsClick()) return; // v56: books never open while (or just after) arranging
        if (
          shelfDidDrag ||
          caughtMovingShelf ||
          nowTs - lastShelfDragAt < 240 ||
          nowTs - lastShelfCatchAt < 340
        ) {
          return;
        }
        open(+e.currentTarget.dataset.i, e.currentTarget); // live index: arranging re-orders the slots
      });
      track.appendChild(slot);
    });

    const ghost = document.createElement("div");
    ghost.className = "slot ghost";
    ghost.setAttribute("role", "listitem");
    ghost.innerHTML = `<button class="book3d" type="button" style="--w:46px" aria-label="Next book: ask the Books bot to run the book tree on another book">
        <span class="face spine-face" aria-hidden="true"><span class="plus">+</span><span class="spine-author">next book</span></span></button>`;
    ghost.querySelector("button").addEventListener("click", (e) => {
      const nowTs = performance.now();
      if (nowTs - spineTapAt < 700 && e.currentTarget === spineTapBtn) return;
      if (arrangeSwallowsClick()) return;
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
    // v36: decode every cover while idle (the SW already caches them for offline)
    window.TreeBookMotion?.warmCovers?.(books.map((b) => b.cover));
    shelf.appendChild(track);
    shelfTrack = track;
    slots = $$(".slot", track);
    slotBtns = slots.map((s) => s.firstElementChild);
    slotLastZ = new Array(slots.length).fill(-1);
    slotParked = new Array(slots.length).fill(0);

    sizeSpines();
    measureSlots();
    refreshShelfProgressUI();

    visibleBookIdxs = books.map((_, i) => i);
    renderCategoryChips();
    applyShelfFilter({ center: false, syncHash: false });

    if (!opts.skipAutoCenter) {
      const keep = current >= 0 && current < slots.length && !slots[current].classList.contains("is-filtered-out")
        ? current
        : Math.max(0, firstVisibleSlotIndex());
      if (keep >= 0) centerOn(keep, true);
    }
  }

  // Books are the hero: scale spine height to fill the shelf area (between chips and the
  // title/author + bottom search), leaving a little breathing room above the tallest spine.
  // The measured viewport (motion.js --app-w/--app-h; iOS can report stale inner sizes).
  function viewSize() {
    const v = window.TreeBookMotion?.viewport?.();
    return v && v.w && v.h ? v : { w: document.documentElement.clientWidth || innerWidth, h: document.documentElement.clientHeight || innerHeight };
  }
  function isPhonePortrait() {
    const { w, h } = viewSize();
    return w <= 480 && h > w;
  }

  function fitShelfHeight() {
    const root = document.documentElement;
    // The share of spare space given back below the caption (see below) is part of the area too.
    const spareNow = parseFloat(root.style.getPropertyValue("--shelf-spare-b")) || 0;
    const avail = shelf.clientHeight + spareNow;
    if (!shelf.clientHeight) return;
    const cs = getComputedStyle(shelf);
    const padB = parseFloat(cs.paddingBottom) || 0;
    // Reserve room for the focused spine's lift (up to 14px) so its top isn't clipped.
    let h = Math.max(110, Math.floor(avail - padB - 16));
    let spareB = 0;
    // Phone portrait (narrow, tall screens, incl. the iPhone Duo's cover screen): spines at
    // two-thirds of the filled height. The freed cream space is split for an even rhythm: most
    // of it between the header and the books, the rest between the caption and the search.
    // v35: on short phone screens (the iPhone Duo's ~382x678 cover screen) two-thirds left the
    // books small with a lot of empty cream; there they take ~90% of the free height.
    if (isPhonePortrait()) {
      const full = h;
      const short = viewSize().h <= 760;
      h = Math.max(110, Math.floor(h * (short ? 0.9 : 2 / 3)));
      spareB = Math.round((full - h) * (short ? 0.45 : 0.36));
    }
    root.style.setProperty("--shelf-h", h + "px");
    if (Math.abs(spareB - spareNow) > 0.5) root.style.setProperty("--shelf-spare-b", spareB + "px");
  }

  function sizeSpines() {
    fitShelfHeight();
    if (!slots.length) return;
    const h = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--shelf-h")) || 380;
    const f = Math.max(0.75, Math.min(1.7, h / 380));
    $$("[data-sw]", shelf).forEach((el) =>
      el.style.setProperty("--w", Math.round(el.dataset.sw * f) + "px")
    );
  }

  const firstSentence = (t) => (t.match(/^.+?[.!?](\s|$)/) || [t])[0].trim();
  const lastName = (n) => n.split(/\s+(?:with|and|&)\s+/i)[0].trim().replace(/,.*$/, "").split(/\s+/).slice(-1)[0];

  function measureSlots() {
    cachedShelfWidth = shelf.clientWidth || document.documentElement.clientWidth || 390;
    // The focused spine sits at the exact centre of the shelf (Pete: "the highlighted book is
    // not centered"). measureShelfBend() moves it to the centre of the right screen on a Duo
    // spanned across a vertical hinge, so it is never hidden in the hinge.
    cachedFocusX = cachedShelfWidth / 2;
    slotCenters = slots.map((slot) => slot.offsetLeft + slot.offsetWidth / 2);
    slotLastZ = new Array(slots.length).fill(-1);
    slotParked = new Array(slots.length).fill(0);
    slots.forEach((slot) => slot.style.removeProperty("visibility"));
    shelfPersp = null;
    measureShelfBend();
    updateLite3d();
  }

  /* ---- Shelf motion: hinge bend (spanned Duo) + velocity lean. See motion.js / motion.css. ---- */
  let shelfBend = null; // { foldX (shelf-local), halfW } when spanned with a vertical hinge
  let shelfLean = 0; // deg, decays after the shelf stops
  let shelfYawKick = 0; // extra deg of flip while moving fast
  let leanRaf = 0;
  let leanVel = 0; // smoothed px/ms
  let leanPrevX = 0;
  let leanPrevTs = 0;
  let wheelFollowing = false;

  // shelfBend: { foldX (shelf-local), halfW, reach, s (0 flat .. 1 tight V), spanned }
  //  - Duo spanned across a vertical hinge: bend at the hinge; the focus moves to the right screen.
  //  - Unfolded iPhone Duo (or ?fold= / ?foldangle=): a V about the fold line whose depth follows
  //    the fold angle from motion.js (springs open when the device unfolds). The focus stays at
  //    the centre, pushed forward out of the V like the reference's nearest sleeve.
  function measureShelfBend() {
    shelfBend = null;
    const tbm = window.TreeBookMotion;
    const p = tbm?.posture?.();
    const left = shelf.getBoundingClientRect().left;
    if (p && p.mode === "spanned-v" && p.fold) {
      const s1 = p.segments[1];
      shelfBend = { foldX: p.fold.x + p.fold.w / 2 - left, halfW: Math.max(200, p.fold.x), spanned: true, s: 1 };
      shelfBend.reach = shelfBend.halfW * 0.45;
      cachedFocusX = s1.x + s1.w / 2 - left;
    }
    applyFoldState(tbm?.foldState?.(), left);
  }

  function applyFoldState(st, shelfLeft) {
    const wrap = shelf.parentElement;
    if (!st || !st.active) {
      if (shelfBend && !shelfBend.spanned) shelfBend = null;
      if (shelfBend) shelfBend.s = 1;
      wrap?.classList.remove("tbm-fold-cont");
      return;
    }
    if (!shelfBend || !shelfBend.spanned) {
      const w = cachedShelfWidth || shelf.clientWidth || 390;
      const left = shelfLeft ?? shelf.getBoundingClientRect().left;
      const foldX = st.frac * document.documentElement.clientWidth - left;
      shelfBend = { foldX, halfW: Math.max(200, w / 2), reach: Math.max(160, w * 0.48), spanned: false, s: st.strength };
      wrap?.classList.add("tbm-fold-cont");
      wrap?.style.setProperty("--tbm-fold-x", foldX.toFixed(1) + "px");
    } else {
      wrap?.classList.remove("tbm-fold-cont");
    }
    shelfBend.s = st.strength;
    wrap?.style.setProperty("--tbm-fold-s", (shelfBend.spanned ? 0 : Math.min(1, st.strength * 1.6)).toFixed(3));
  }

  /* ---- Per-spine 3D: each book is its own small 3D scene (flat .slot), so the browser never
     depth-sorts intersecting planes from different books. Core Animation on iOS sorts layers
     by depth without splitting them, so with one shared preserve-3d shelf the covers and
     spines of neighbouring books swapped order frame to frame while scrolling (the flicker
     on the right). The shared vanishing point is kept by putting the shelf's perspective into
     each book's own transform, pivoting at the shelf's perspective origin. ---- */
  let shelfPersp = null; // { d, oy } cached per layout
  function perspFor() {
    if (!shelfPersp) {
      const h = shelf.clientHeight || 400;
      const padB = parseFloat(getComputedStyle(shelf).paddingBottom) || 0;
      // vanishing point 40% down the shelf; book transform-origin is its bottom centre
      // cull: how far past either edge a spine can sit and still show its turned cover
      shelfPersp = { d: shelfBend?.spanned ? 900 : 1100, oy: h * 0.4 - (h - padB), cull: 120 + h * 0.7 };
    }
    return shelfPersp;
  }

  /* ---- Lite 3D for very large surfaces / spanned screens / slow frames: no blurred drop
     shadows, no per-spine shading writes, no back/top faces. Looks almost the same. ---- */
  let lite3d = false;
  let slowFrames = 0;
  function updateLite3d(force) {
    const dpr = window.devicePixelRatio || 1;
    const px = (document.documentElement.clientWidth || innerWidth) * (document.documentElement.clientHeight || innerHeight) * dpr * dpr;
    const p = window.TreeBookMotion?.posture?.();
    const want = force || slowFrames >= 6 || px > 4.5e6 || (p && p.mode !== "single");
    if (want === lite3d) return;
    lite3d = want;
    shelf.classList.toggle("lite3d", lite3d);
    if (lite3d) slotBtns.forEach((b) => b.style.removeProperty("--tbm-shade"));
  }

  // One rAF loop measures the shelf's real velocity (drag, wheel, momentum and springs alike)
  // and turns it into a lean/flip that decays smoothly once the shelf settles.
  function kickShelfLean() {
    if (leanRaf || reduceMotion) return;
    leanPrevX = shelfX;
    leanPrevTs = performance.now();
    const tick = (ts) => {
      const dt = Math.max(1, Math.min(64, ts - leanPrevTs));
      const v = (shelfX - leanPrevX) / dt;
      const moved = shelfX !== leanPrevX;
      leanPrevX = shelfX;
      leanPrevTs = ts;
      // Frame-time monitor: repeated >25ms frames while the shelf moves switch to lite 3D.
      if (moved && !lite3d) {
        slowFrames = dt > 25 ? slowFrames + 1 : Math.max(0, slowFrames - 0.25);
        if (slowFrames >= 6) updateLite3d();
      }
      leanVel += (v - leanVel) * (1 - Math.exp(-dt / 80));
      const nextLean = Math.max(-7, Math.min(7, -leanVel * 2.4));
      const nextYaw = Math.max(-9, Math.min(9, -leanVel * 4));
      const changed = Math.abs(nextLean - shelfLean) > 0.01 || Math.abs(nextYaw - shelfYawKick) > 0.01;
      shelfLean = nextLean;
      shelfYawKick = nextYaw;
      if (!moved && changed) fan(true);
      if (!moved && Math.abs(leanVel) < 0.004) {
        leanVel = 0;
        if (shelfLean || shelfYawKick) {
          shelfLean = 0;
          shelfYawKick = 0;
          fan(true);
        }
        leanRaf = 0;
        return;
      }
      leanRaf = requestAnimationFrame(tick);
    };
    leanRaf = requestAnimationFrame(tick);
  }

  function focusForShelfX() {
    return cachedFocusX || (shelf.clientWidth || document.documentElement.clientWidth) / 2;
  }

  function focusLocalX() {
    return focusForShelfX();
  }

  function targetXForSlot(i) {
    if (!slotCenters.length) return 0;
    const idx = Math.max(0, Math.min(slotCenters.length - 1, i));
    return focusLocalX() - slotCenters[idx];
  }

  // v48: slots hidden by the category/search filter collapse to zero width but keep a
  // position, so every "which book is centred / next / at the edge" lookup must skip them.
  function slotOnShelf(i) {
    const slot = slots[i];
    return Boolean(slot) && !slot.classList.contains("is-filtered-out");
  }
  function firstShelfSlot() {
    for (let i = 0; i < slots.length; i++) if (slotOnShelf(i)) return i;
    return 0;
  }
  // Last book on the shelf (never the "+ next book" ghost).
  function lastShelfBookSlot() {
    for (let i = Math.min(slots.length, books.length) - 1; i >= 0; i--) if (slotOnShelf(i)) return i;
    return Math.max(0, books.length - 1);
  }
  function stepShelfSlot(from, dir) {
    for (let i = from + dir; i >= 0 && i < slots.length; i += dir) if (slotOnShelf(i)) return i;
    return from;
  }

  function nearestSlotAt(x, maxIdx = slots.length - 1) {
    if (!slotCenters.length) return 0;
    const mid = focusForShelfX(x);
    const cap = Math.max(0, Math.min(slotCenters.length - 1, maxIdx));
    let best = -1;
    let bestD = Infinity;
    for (let i = 0; i <= cap; i++) {
      if (!slotOnShelf(i)) continue;
      const d = Math.abs(x + slotCenters[i] - mid);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    return best < 0 ? firstShelfSlot() : best;
  }

  function stopShelfAnimation() {
    if (shelfAnimRaf) {
      cancelAnimationFrame(shelfAnimRaf);
      shelfAnimRaf = 0;
    }
    shelfVel = 0;
    wheelFollowing = false;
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
    kickShelfLean();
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
    const maxX = targetXForSlot(firstShelfSlot());
    const minBookX = targetXForSlot(lastShelfBookSlot());
    const ghostX = targetXForSlot(slots.length - 1);

    // Clamp extreme synthetic velocity spikes
    const v0 = Math.max(-4.5, Math.min(4.5, rawVelPxPerMs));

    if (reduceMotion) {
      const idx = nearestSlotAt(shelfX, slots.length - 1);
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
      const idx = nearestSlotAt(shelfX, slots.length - 1);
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
          const idx = nearestSlotAt(nextX, slots.length - 1);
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
    let snapIdx = nearestSlotAt(projectedX, slots.length - 1);
    if (snapIdx === startSlotHint && Math.abs(v0) >= 0.2) {
      // v0 < 0 (finger moved left) -> next spine (+1); v0 > 0 (finger moved right) -> previous spine (-1)
      snapIdx = stepShelfSlot(startSlotHint, v0 < 0 ? 1 : -1);
      if (snapIdx >= books.length) snapIdx = lastShelfBookSlot(); // never rest on the ghost from a flick
    }
    const destX = targetXForSlot(snapIdx);
    const startX0 = shelfX;
    const totalDelta = destX - startX0;
    shelfTargetX = destX;

    if (Math.abs(totalDelta) < 0.5) {
      setShelfX(destX, true);
      return;
    }

    // Match the release velocity so the glide into the snapped spine has no speed jump
    // (the snap target can differ from the free projection, which used to cause a lurch).
    const kMatch = v0 / totalDelta;
    const k = kMatch > 0 ? Math.max(0.0016, Math.min(0.006, kMatch)) : NEG_LN_DECEL;
    const t0 = performance.now();
    const stepGlide = (nowTs) => {
      const elapsed = Math.max(0, nowTs - t0);
      const decay = Math.exp(-k * elapsed);
      const x = destX - totalDelta * decay;
      const rem = destX - x;
      shelfVel = rem * k;

      if (Math.abs(rem) < 0.35) {
        shelfAnimRaf = 0;
        shelfVel = 0;
        setShelfX(destX, true);
      } else if (elapsed > 2600) {
        shelfAnimRaf = 0;
        springShelfTo(destX, shelfVel, 16);
      } else {
        setShelfX(x);
        shelfAnimRaf = requestAnimationFrame(stepGlide);
      }
    };

    shelfVel = totalDelta * k;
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

  // Shelf geometry shared by every pose written in one frame (fan() and the arrange loop).
  function fanParams() {
    const w = cachedShelfWidth || 390;
    const { d: persp, oy, cull } = perspFor();
    return {
      w,
      mid: focusForShelfX(shelfX),
      // Capped so wide shelves turn their spines as much as a phone does; with the focus centred,
      // a wider normaliser let the perspective cancel the turn and the covers vanished.
      denom: Math.max(220, Math.min(w * 0.42, 320)),
      persp, oy, cull,
      // Vanishing point: the shelf centre, or the fold on a spanned Duo.
      vpX: shelfBend ? shelfBend.foldX : w / 2,
      // Unfold / fold accordion (motion.js, v35): per-spine compression around the fold line.
      acc: reduceMotion ? null : window.TreeBookMotion?.accordion?.(),
      accX: shelfBend && !shelfBend.spanned ? shelfBend.foldX : w / 2,
      accReach: Math.max(180, w * 0.5),
      accMax: 0,
    };
  }

  // One book's 3D pose for where it sits on screen (screenX, shelf-local). Writes its transform,
  // shade and paint order; parks it (visibility: hidden) when it is well off-screen.
  function poseSlot(i, P, screenX) {
    const { w, persp, oy, cull, vpX, acc } = P;
    const off = screenX - P.mid;
    const d = Math.abs(off);
    // Well off-screen: hide the spine so it is not composited at all.
    const reach = acc ? cull + w : cull; // the accordion pulls far spines in to the fold
    if (screenX < -reach || screenX > w + reach) {
      if (slotParked[i] !== 3) {
        slotParked[i] = 3;
        slots[i].style.visibility = "hidden";
      }
      return;
    }
    if (slotParked[i] === 3) slots[i].style.visibility = "";
    slotParked[i] = 0;
    const rawN = off / P.denom;
    const c = Math.max(-1.6, Math.min(1.6, rawN));
    let ang = -c * 32;
    let z = -Math.abs(c) * 70;
    // Smooth C1 cosine bell lift around center — zero step jump, no CSS transition needed
    let lift = d < 52 ? -7 * (1 + Math.cos(d * 0.06041524)) : 0;
    if (shelfBend && shelfBend.s > 0) {
      // Folded: near the fold each half of the shelf yaws toward it (a V, like the reference's
      // folded crate) and recedes in depth; away from it the normal fan. s scales it with the
      // fold angle. On an unfolded iPhone the focused book stands forward out of the V.
      const s = shelfBend.s;
      const hx = screenX - shelfBend.foldX;
      const near = Math.max(0, 1 - Math.abs(hx) / shelfBend.reach) * s;
      const [yawMax, depth] = shelfBend.spanned ? [24, 150] : [36, 210];
      ang = ang * (1 - near) + -Math.tanh(hx / 60) * yawMax * near;
      z = z * (1 - near) - depth * Math.pow(near, 1.4);
      if (!shelfBend.spanned) z += 90 * s * Math.max(0, 1 - d / 90);
    }
    if (reduceMotion) {
      ang = 0;
      z = 0;
    } else {
      ang += shelfYawKick * (1 - 0.35 * Math.min(1, Math.abs(c)));
    }
    // Unfolded iPhone: while the fold closes the books pack in toward it (the reference's crate
    // is tight when folded and spreads out as it opens). Transform only, no re-layout.
    let pack = shelfBend && !shelfBend.spanned && !reduceMotion ? -(screenX - shelfBend.foldX) * 0.16 * shelfBend.s : 0;
    if (acc) {
      // Folded paper: the books are pulled in to the fold line, overlap, and turn alternately
      // left/right (a zig-zag), recede, and fan back out (c < 0 = the soft overshoot).
      const ax = screenX - P.accX;
      const k = acc.at(Math.abs(ax) / P.accReach);
      if (k > P.accMax) P.accMax = k;
      const kp = Math.max(-0.12, k);
      const alt = i % 2 ? 1 : -1;
      pack += -ax * 0.72 * kp;
      ang = ang * (1 - Math.min(1, Math.abs(kp))) + alt * 68 * kp - Math.tanh(ax / 80) * 18 * Math.max(0, kp);
      z += -170 * Math.max(0, kp) - 40 * Math.abs(Math.min(0, kp));
    }
    let lean = reduceMotion ? 0 : shelfLean;
    // v57: a book lifted by arranging turns square-on to the reader as it rises (and back into the
    // fan as it sets down); its slot carries the lift, scale and tilt.
    const up = i === arrange.held ? arrange.liftK : i === arrange.settling ? arrange.setK : 0;
    if (up) {
      const f = Math.max(0, 1 - Math.min(1, up));
      ang *= f; z *= f; lift *= f; pack *= f; lean *= f;
    }
    const dx = (vpX - screenX).toFixed(1);
    const pre = reduceMotion ? "" : `translate(${dx}px, ${oy.toFixed(1)}px) perspective(${persp}px) translate(${-dx}px, ${(-oy).toFixed(1)}px) `;
    slotBtns[i].style.transform =
      pre +
      `translate3d(${pack.toFixed(1)}px, ${lift.toFixed(2)}px, ${z.toFixed(1)}px) rotateY(${ang.toFixed(2)}deg)` +
      (lean ? ` rotateZ(${lean.toFixed(2)}deg)` : "");
    // (not while arranging: a shade change re-paints the book; the drop's final fan() writes it)
    if (!lite3d && !arrange.anim) {
      const shade = Math.min(0.42, Math.abs(Math.sin((ang * Math.PI) / 180)) * 0.5).toFixed(2);
      const bs = slotBtns[i].style;
      if (bs.getPropertyValue("--tbm-shade") !== shade) bs.setProperty("--tbm-shade", shade);
    }
    // Painter's order (no shared 3D sort). Seen from the vanishing point, each book shows
    // either its right side (cover) or its left side (back); that side runs back in depth
    // under the neighbour on that side, so the neighbour must paint on top of it. Right side
    // visible when the rotated +x normal (cos, -sin) faces the eye at (vpX, +persp).
    const rad = (ang * Math.PI) / 180;
    const rightSide = Math.cos(rad) * (vpX - screenX) - Math.sin(rad) * (persp - z) > 0;
    const zIdx = up ? 5000 : Math.round(1000 + (rightSide ? screenX : -screenX) / 8);
    // v57: while arranging, books that make room keep their paint order (none of them passes
    // another; the carried book is on top): a z-index change re-layers the whole shelf each frame.
    // The final fan() after the drop writes the real order.
    if (arrange.anim && !up && slotLastZ[i] >= 0) return;
    if (slotLastZ[i] !== zIdx) {
      slotLastZ[i] = zIdx;
      slots[i].style.zIndex = String(zIdx);
    }
  }

  function fan(silentHaptic = false) {
    if (!slots.length || !slotCenters.length) return;
    const P = fanParams();
    const { acc, accX } = P;
    let best = -1;
    let bestD = Infinity;
    // Arranging: slots are displaced by their springs (see the Shelf arrange section).
    const ao = arrange.anim ? arrange.off : null;
    for (let i = 0; i < slots.length; i++) {
      const screenX = shelfX + slotCenters[i] + (ao ? ao[i] || 0 : 0);
      const d = Math.abs(screenX - P.mid);
      if (d < bestD && slotOnShelf(i)) {
        bestD = d;
        best = i;
      }
      poseSlot(i, P, screenX);
    }
    const wrapEl = shelf.parentElement;
    if (acc) {
      wrapEl?.classList.add("tbm-fold-cont", "tbm-acc");
      wrapEl?.style.setProperty("--tbm-fold-x", accX.toFixed(1) + "px");
      wrapEl?.style.setProperty("--tbm-fold-s", Math.min(1, Math.max(0, P.accMax) * 1.2).toFixed(3));
    } else if (wrapEl?.classList.contains("tbm-acc")) {
      wrapEl.classList.remove("tbm-acc");
      applyFoldState(window.TreeBookMotion?.foldState?.());
    }
    // v57: while a book is carried the focus (caption, Duo stage) stays put; it follows on drop.
    if (arrange.s) return;
    if (best < 0) best = current;
    if (best !== current) {
      const hadPrev = current >= 0;
      current = best;
      showNow();
      if (hadPrev && !silentHaptic && !arrange.anim) haptic("tick");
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

  /* ---- Spine taps (v35). The shelf decides taps itself from pointerdown/up instead of waiting
     for the browser's click: on iOS the spine under the finger is a 3D-transformed button whose
     press state (scale/translate) and the shelf's own movement could shift it between down and
     up, and the click was then swallowed or retargeted ("the spine reacts but doesn't open").
     A tap = moved < 10px, held < 600ms, not a horizontal drag, not a catch of a fast glide.
     The spine is resolved by hit testing at the release point, with a few px of slop around
     each spine's on-screen rect. A real fling (>= 250px/s and still >= 72px, about a spine and
     its gap, from where it will rest) + tap = stop only, as in iOS scroll views; a slow glide or
     a snap settling into a slot (keyboard/arrow glides, the snap after a drag) = stop and open. ---- */
  // After acting on pointerup, the browser's synthesized click for the same tap arrives later
  // and would hit whatever now sits under the finger (the book view, the promo's controls).
  function swallowTrailingClick(x, y) {
    const t0 = performance.now();
    const swallow = (ev) => {
      if (performance.now() - t0 < 700 && Math.hypot(ev.clientX - x, ev.clientY - y) < 24) {
        ev.stopPropagation();
        ev.preventDefault();
      }
    };
    document.addEventListener("click", swallow, { capture: true, once: true });
    setTimeout(() => document.removeEventListener("click", swallow, { capture: true }), 700);
  }
  const TAP_SLOP = 10, TAP_MS = 600, TAP_GLIDE_MAX = 250, TAP_SETTLE_PX = 72, TAP_HIT_SLOP = 8;
  let spineTapAt = 0;
  let spineTapBtn = null;
  function spineAt(x, y) {
    for (const el of document.elementsFromPoint(x, y)) {
      const b = el.closest?.(".slot > .book3d");
      if (b && shelf.contains(b)) return b;
      if (el === shelf) break;
    }
    let best = null, bestD = Infinity;
    for (const slot of slots) {
      if (slot.classList.contains("is-filtered-out") || slot.style.visibility === "hidden") continue;
      const b = slot.firstElementChild;
      const r = (b.querySelector(".spine-face") || b).getBoundingClientRect();
      if (!r.width) continue;
      if (x < r.left - TAP_HIT_SLOP || x > r.right + TAP_HIT_SLOP || y < r.top - TAP_HIT_SLOP * 2 || y > r.bottom + TAP_HIT_SLOP * 2) continue;
      const d = Math.abs(x - (r.left + r.right) / 2);
      if (d < bestD) { bestD = d; best = b; }
    }
    return best;
  }
  function spineTap(press, e) {
    const moved = Math.hypot(e.clientX - press.x, e.clientY - press.y);
    if (press.fast || moved >= TAP_SLOP || performance.now() - press.t > TAP_MS) return false;
    if (openIdx >= 0 && !detail.classList.contains("tbm-busy")) return false;
    // Where the finger came down decides (the shelf was stopped then); the release point is the fallback.
    const b = spineAt(press.x, press.y) || spineAt(e.clientX, e.clientY);
    if (!b) return false;
    spineTapAt = performance.now();
    spineTapBtn = b;
    // The browser's own click for this tap may follow; it must not land on the book view.
    swallowTrailingClick(e.clientX, e.clientY);
    shelfDidDrag = false;
    caughtMovingShelf = false;
    if (b.closest(".slot.ghost")) { centerOn(books.length); return true; }
    const i = +b.dataset.i;
    if (!Number.isFinite(i)) return false;
    open(i, b);
    return true;
  }

  /* -------------- Shelf Pointer Gestures, Momentum & Snap ------------- */
  let shelfGesturesWired = false;
  function wireShelfGestures() {
    if (shelfGesturesWired) return;
    shelfGesturesWired = true;

    let wheelSnapTimer = 0;
    let wheelUnconstrainedX = null;
    // Mouse-wheel notches jump ~100px at a time; ease toward the wheel target instead of
    // stepping so the shelf glides. Trackpads (small pixel deltas) still track 1:1.
    let wheelGoal = 0;
    const followWheel = () => {
      if (wheelFollowing) return;
      stopShelfAnimation();
      wheelFollowing = true;
      let prev = performance.now();
      const step = (ts) => {
        const dt = Math.max(1, Math.min(48, ts - prev));
        prev = ts;
        const rem = wheelGoal - shelfX;
        if (Math.abs(rem) < 0.4) {
          shelfAnimRaf = 0;
          wheelFollowing = false;
          setShelfX(wheelGoal);
          return;
        }
        setShelfX(shelfX + rem * (1 - Math.exp(-dt / 60)));
        shelfAnimRaf = requestAnimationFrame(step);
      };
      shelfAnimRaf = requestAnimationFrame(step);
    };
    shelf.addEventListener("wheel", (e) => {
      if (!slotCenters.length) return;
      if (!wheelFollowing) stopShelfAnimation();
      const rawDelta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      const delta = e.deltaMode === 1 ? rawDelta * 16 : e.deltaMode === 2 ? rawDelta * (cachedShelfWidth || 390) : rawDelta;
      const notch = e.deltaMode !== 0 || Math.abs(delta) >= 40;
      e.preventDefault();
      const maxX = targetXForSlot(firstShelfSlot());
      const minX = targetXForSlot(lastShelfBookSlot());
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
      if ((notch || wheelFollowing) && !reduceMotion) {
        wheelGoal = nextX;
        followWheel();
      } else {
        setShelfX(nextX);
      }

      clearTimeout(wheelSnapTimer);
      const settleWheel = () => {
        if (wheelFollowing) {
          wheelSnapTimer = setTimeout(settleWheel, 50);
          return;
        }
        wheelUnconstrainedX = null;
        startShelfMomentum(0, current);
      };
      wheelSnapTimer = setTimeout(settleWheel, 115);
    }, { passive: false });

    shelf.addEventListener("keydown", (e) => {
      if (e.key === "ArrowRight") {
        centerOn(stepShelfSlot(current, 1));
        e.preventDefault();
      } else if (e.key === "ArrowLeft") {
        centerOn(stepShelfSlot(current, -1));
        e.preventDefault();
      } else if (e.key === "Home") {
        centerOn(firstShelfSlot());
        e.preventDefault();
      } else if (e.key === "End") {
        centerOn(lastShelfBookSlot());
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
    let tap = null; // the current press, for tap detection (pointerup), see spineTap()

    shelf.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 && e.pointerType === "mouse") return;
      if (arrange.s) return; // v57: a second finger while a book is carried is not a pan
      if (!slotCenters.length) measureSlots();

      // Tap-to-stop: a tap during a fast glide only stops the shelf (as iOS scroll views do).
      // v35: a slow glide or the snap settling into place is not a catch: the tap still opens
      // the spine under the finger (Pete: "any light tap anywhere on a spine should open it").
      const wasMoving = isShelfMovingNow();
      const speed = Math.abs(shelfVel) * 1000; // px/s
      const fastCatch = wasMoving && speed >= TAP_GLIDE_MAX && (Math.abs(shelfX - shelfTargetX) >= TAP_SETTLE_PX || speed >= 900);
      stopShelfAnimation();
      if (fastCatch) {
        caughtMovingShelf = true;
        lastShelfCatchAt = performance.now();
      }
      tap = { id: e.pointerId, x: e.clientX, y: e.clientY, t: performance.now(), fast: fastCatch, glide: wasMoving && !fastCatch };
      // v36: start decoding the touched book's cover now, so the open animation never flies a blank
      if (!fastCatch) {
        const pb = spineAt(e.clientX, e.clientY);
        const pbook = pb && books[+pb.dataset.i];
        if (pbook?.cover) window.TreeBookMotion?.preloadCover?.(pbook.cover);
      }

      const maxX = targetXForSlot(firstShelfSlot());
      const minX = targetXForSlot(lastShelfBookSlot());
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
      startSlot = nearestSlotAt(shelfX, slots.length - 1);
      axis = "";
      samples = [{ x: e.clientX, t: performance.now() }];
    });

    // Prevent vertical page rubber-band on the fixed single-screen shelf —
    // but never steal horizontal pans that begin in the category chip row / search.
    let shelfChromeTouch = false;
    const isShelfChromeTouch = (t) =>
      Boolean(t?.closest?.("#cat-chips, #shelf-search, .shelf-tools, .cat-chips-wrap"));
    appShell?.addEventListener(
      "touchstart",
      (e) => {
        shelfChromeTouch = isShelfChromeTouch(e.target);
      },
      { passive: true }
    );
    const clearShelfChromeTouch = () => {
      shelfChromeTouch = false;
    };
    appShell?.addEventListener("touchend", clearShelfChromeTouch, { passive: true });
    appShell?.addEventListener("touchcancel", clearShelfChromeTouch, { passive: true });
    appShell?.addEventListener(
      "touchmove",
      (e) => {
        if (openIdx >= 0 || e.touches.length !== 1 || !e.cancelable) return;
        if (shelfChromeTouch || isShelfChromeTouch(e.target)) return;
        e.preventDefault();
      },
      { passive: false }
    );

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

      const maxX = targetXForSlot(firstShelfSlot());
      const minX = targetXForSlot(lastShelfBookSlot());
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
      const press = tap && tap.id === e.pointerId ? tap : null;
      if (press) tap = null;
      if (e.pointerId !== pId) return;
      const wasX = axis === "x";
      if (!wasX && press && e.type === "pointerup" && spineTap(press, e)) {
        pId = null;
        axis = "";
        shelf.classList.remove("dragging");
        return;
      }
      const wasCatch = caughtMovingShelf;
      pId = null;
      axis = "";
      instantDragSpeed = 0;
      shelf.classList.remove("dragging");

      if (!wasX) {
        if (press?.glide) startShelfMomentum(0, current);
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

    // v57: a long press became an arrange drag. Hand the pointer over completely: from here on
    // this press is neither a pan nor a tap, and nothing here thinks a pointer is still down.
    releaseShelfPan = (id) => {
      if (id !== undefined && id !== null && pId !== null && pId !== id) return;
      try { if (pId !== null && shelf.hasPointerCapture?.(pId)) shelf.releasePointerCapture(pId); } catch {}
      pId = null;
      axis = "";
      tap = null;
      samples = [];
      instantDragSpeed = 0;
      shelfDidDrag = false;
      shelf.classList.remove("dragging");
    };
    shelfPanPointer = () => pId;
  }
  let releaseShelfPan = () => {};
  let shelfPanPointer = () => null;
  wireShelfGestures();

  /* -------------- Shelf arrange (v57): hold a book, drag it, let go -------------- */
  /* One hold = one move. A still press (HOLD_MS) on a book lifts it, the finger carries it, and
     letting go drops it and ends everything at once: there is no mode to leave. Every listener of a
     press or a carried book is registered on that gesture's AbortController, so the drop (or a
     cancel, a blur, a hidden tab, a rotation, a stray new touch) removes all of them in one call,
     and the shelf is exactly as it was before the press: the normal pan, taps and swipes. Only the
     keyboard path (the Arrange chip) is a mode, with Done / Escape.
     Smoothness: the pointer handler only stores the finger's x. One rAF loop does the rest from
     geometry read once at the lift: no layout reads, no class changes and no DOM moves while the
     book moves. The held book follows the finger 1:1 by transform; the books it passes ride
     springs (transform only, never a CSS transition) and only books that are moving get their 3D
     pose re-written. The caption, the Duo stage and the rest of the fan stay put until the drop.
     On drop one slot moves in the DOM and every slot is handed the offset it was showing (FLIP),
     so nothing jumps; the order is written to localStorage once. */
  const ORDER_LS_KEY = "bookbonsai.shelfOrder.v1";
  const HOLD_MS = 650, HOLD_SLOP = 10, HOLD_HINT_MS = 180;
  const SWAP_HYST = 8; // px past the midpoint before the held book takes the next slot
  const PEEL_STAGGER = 24; // ms between books passed in the same frame
  const EDGE_ZONE = 64; // px from the shelf's edge where dragging scrolls it
  const LIFT_Y = 16, LIFT_SCALE = 1.07;
  // Where a pressed book already sits when it lifts (the :active press + the hold's sink), so the
  // lift starts from what is on screen.
  const PRESS_Y = -5, PRESS_SCALE = 0.965 * 0.955;
  const arrangeBar = $("#arrange-bar");
  const arrangeLive = $("#arrange-live");

  function readShelfOrder() {
    try {
      const o = JSON.parse(localStorage.getItem(ORDER_LS_KEY) || "null");
      return o && o.v === 1 && Array.isArray(o.ids) ? o.ids.filter((x) => typeof x === "string") : null;
    } catch { return null; }
  }
  // Saved ids first (unknown ids ignored), then any book not in the saved order (new books) in
  // books.json order, i.e. at the end.
  function applySavedShelfOrder(list) {
    dataOrderIds = list.map((b) => b.id);
    const ids = readShelfOrder();
    if (!ids) return list;
    const byId = new Map(list.map((b) => [b.id, b]));
    const seen = new Set();
    const out = [];
    ids.forEach((id) => { const b = byId.get(id); if (b && !seen.has(id)) { seen.add(id); out.push(b); } });
    list.forEach((b) => { if (!seen.has(b.id)) out.push(b); });
    return out;
  }
  const isDefaultOrder = () => books.length === dataOrderIds.length && books.every((b, i) => b.id === dataOrderIds[i]);
  function saveShelfOrder() {
    try {
      if (isDefaultOrder()) localStorage.removeItem(ORDER_LS_KEY);
      else localStorage.setItem(ORDER_LS_KEY, JSON.stringify({ v: 1, ids: books.map((b) => b.id), savedAt: Date.now() }));
    } catch {}
    syncArrangeBar();
  }
  // "Latest" (shortcut, #/latest) is the newest book in books.json, not the last on a re-ordered shelf.
  function latestBookIdx() {
    const id = dataOrderIds[dataOrderIds.length - 1];
    const i = books.findIndex((b) => b.id === id);
    return i >= 0 ? i : books.length - 1;
  }

  function announce(msg) {
    if (!arrangeLive) return;
    arrangeLive.textContent = "";
    requestAnimationFrame(() => { arrangeLive.textContent = msg; });
  }
  function syncArrangeBar() {
    const reset = $("#arrange-reset");
    if (reset) reset.hidden = isDefaultOrder();
  }
  // Books never open from the click that ends a drag, nor while keyboard arranging.
  function arrangeSwallowsClick() {
    return arrange.on || performance.now() < arrange.swallowUntil;
  }
  const bookSlotAt = (x, y) => {
    const b = spineAt(x, y);
    if (!b || b.closest(".slot.ghost")) return -1;
    const i = +b.dataset.i;
    return Number.isFinite(i) && i < books.length ? i : -1;
  };
  function canArrange() {
    return books.length > 1 && openIdx < 0 && !document.body.classList.contains("locked") && ($("#promo-player")?.hidden ?? true);
  }
  // Every listener of a press or a carried book goes through here, on that gesture's controller.
  function listen(ac, target, type, fn, opts = {}) {
    target.addEventListener(type, fn, { ...opts, signal: ac.signal });
    arrange.nListen++;
    ac.signal.addEventListener("abort", () => { arrange.nListen--; }, { once: true });
  }

  /* ---- the press: a still hold lifts the book ---- */
  function cancelPress() {
    const p = arrange.press;
    if (!p) return;
    arrange.press = null;
    clearTimeout(p.timer);
    clearTimeout(p.hint);
    p.ac.abort();
    slots[p.slot]?.classList.remove("is-holding");
  }
  function startPress(e, i) {
    const ac = new AbortController();
    const p = { id: e.pointerId, x: e.clientX, y: e.clientY, slot: i, ac, timer: 0, hint: 0 };
    const mine = (ev) => ev.pointerId === p.id;
    listen(ac, window, "pointermove", (ev) => {
      if (!mine(ev)) return;
      // drifting more than a thumb does, or the shelf pan taking the press, is not a hold
      if (Math.hypot(ev.clientX - p.x, ev.clientY - p.y) > HOLD_SLOP || shelf.classList.contains("dragging")) cancelPress();
    }, { passive: true });
    listen(ac, window, "pointerup", (ev) => { if (mine(ev)) cancelPress(); }, { passive: true });
    listen(ac, window, "pointercancel", (ev) => { if (mine(ev)) cancelPress(); }, { passive: true });
    listen(ac, window, "blur", cancelPress);
    listen(ac, document, "visibilitychange", cancelPress);
    listen(ac, window, "scroll", cancelPress, { capture: true, passive: true });
    listen(ac, shelf, "wheel", cancelPress, { passive: true });
    p.hint = setTimeout(() => slots[i]?.classList.add("is-holding"), HOLD_HINT_MS);
    p.timer = setTimeout(() => {
      if (arrange.press !== p) return;
      const sunk = Boolean(slots[p.slot]?.classList.contains("is-holding"));
      cancelPress();
      if (shelf.classList.contains("dragging") || isShelfMovingNow() || !canArrange()) return;
      // The book under the finger now (the shelf may have settled a touch since the press).
      const j = bookSlotAt(p.x, p.y);
      if (j >= 0) beginSession(j, { id: p.id, x: p.x, sunk: sunk && j === p.slot });
    }, HOLD_MS);
    arrange.press = p;
  }

  /* ---- the carried book ---- */
  function resetAnimArrays() {
    const n = slots.length;
    arrange.off = new Array(n).fill(0);
    arrange.vel = new Array(n).fill(0);
    arrange.tgt = new Array(n).fill(0);
    arrange.pend = new Array(n).fill(0);
    arrange.startAt = new Array(n).fill(0);
    arrange.lean = new Array(n).fill(0);
    arrange.wx = new Array(n).fill(0); // last written offset / lean per slot (no redundant writes)
    arrange.wl = new Array(n).fill(0);
  }
  function beginSession(i, { id = -1, x = 0, kb = false, sunk = false } = {}) {
    if (arrange.s || !canArrange()) return false;
    if (!kb && !arrange.pointers.has(id)) return false; // the finger lifted before the hold landed
    if (arrange.anim) finishArrange();
    stopShelfAnimation();
    if (!kb) releaseShelfPan(id);
    // ---- read the layout once (it is clean here); nothing reads it again until the drop ----
    const vis = [];
    for (let k = 0; k < books.length; k++) if (slotOnShelf(k)) vis.push(k);
    if (vis.length < 2 || !vis.includes(i)) return false;
    // One exact model of the row (fractional margins, unlike offsetLeft): every centre, target
    // and the drop's new layout come from it, so books that don't move get no sub-pixel nudges.
    const n = slots.length;
    const ml = new Array(n).fill(0), ow = new Array(n).fill(0), half = new Array(n).fill(0);
    vis.forEach((k) => {
      const cs = getComputedStyle(slots[k]);
      ml[k] = parseFloat(cs.marginLeft) || 0;
      half[k] = slots[k].offsetWidth / 2;
      ow[k] = half[k] * 2 + ml[k] + (parseFloat(cs.marginRight) || 0);
    });
    const r = shelf.getBoundingClientRect();
    // the row's left edge, from a book that isn't pressed (the press scales the held one)
    const ref = vis.find((k) => k !== i);
    let x0 = slots[ref].getBoundingClientRect().left - shelfTrack.getBoundingClientRect().left - ml[ref];
    for (const k of vis) { if (k === ref) break; x0 -= ow[k]; }
    const others = vis.filter((k) => k !== i);
    const prefix = [x0];
    let acc = x0;
    others.forEach((k) => { acc += ow[k]; prefix.push(acc); });
    arrange.x0 = x0;
    acc = x0;
    slotCenters = slotCenters.length === n ? slotCenters.slice() : slots.map((sl) => sl.offsetLeft + sl.offsetWidth / 2);
    vis.forEach((k) => { slotCenters[k] = acc + ml[k] + half[k]; acc += ow[k]; });
    Object.assign(arrange, {
      vis, others, ml, ow, half, prefix, pos: vis.indexOf(i), startPos: vis.indexOf(i), shelfL: r.left, shelfR: r.right,
      held: i, settling: -1, anim: true,
      grab: kb ? 0 : x - (r.left + shelfX + slotCenters[i]),
      px: x, lastPx: x, lastPt: performance.now(), pvel: 0, tilt: 0, liftK: 0, liftV: 0,
      lift0: kb || reduceMotion || !sunk ? null : { y: PRESS_Y, sc: PRESS_SCALE },
    });
    resetAnimArrays();
    // ---- writes, once per lift ----
    const s = { id, kb, ac: new AbortController() };
    arrange.s = s;
    arrange.on = true;
    arrange.lastId = id;
    // Layers only for the drag: books on screen that may move, each with an identity transform
    // now (none -> a transform costs a layout, so it happens here once, not while moving).
    // Both go when the books have landed.
    vis.forEach((k) => {
      if (slotParked[k] === 3) return;
      slots[k].style.willChange = "transform";
      slots[k].style.transform = "translate3d(0px, 0px, 0px)";
    });
    shelf.classList.add("arrange-motion");
    slots[i].classList.remove("is-holding");
    slots[i].classList.add("is-held");
    if (!kb) {
      const ac = s.ac;
      const mine = (ev) => ev.pointerId === id;
      // The move path: store the finger, nothing else (the rAF loop does the work).
      listen(ac, window, "pointermove", (ev) => {
        if (!mine(ev)) return;
        const t = ev.timeStamp;
        const dt = Math.max(1, t - arrange.lastPt);
        arrange.pvel += ((ev.clientX - arrange.lastPx) / dt - arrange.pvel) * Math.min(1, dt / 40);
        arrange.px = arrange.lastPx = ev.clientX;
        arrange.lastPt = t;
        kickArrange();
      }, { passive: true });
      listen(ac, window, "pointerup", (ev) => { if (mine(ev)) endSession("drop", ev); });
      listen(ac, window, "pointercancel", (ev) => { if (mine(ev)) endSession("cancel"); });
      listen(ac, window, "lostpointercapture", (ev) => { if (mine(ev)) endSession("drop"); });
      // Backstops: whatever happens to the pointer stream, the touch ending ends the drag.
      listen(ac, window, "touchend", (ev) => { if (!ev.touches.length) endSession("drop"); }, { passive: true });
      listen(ac, window, "touchcancel", (ev) => { if (!ev.touches.length) endSession("cancel"); }, { passive: true });
      // A new first finger (or mouse press) means this one is long gone.
      listen(ac, window, "pointerdown", (ev) => { if (ev.isPrimary && ev.pointerId !== id) endSession("drop"); }, { capture: true });
      listen(ac, window, "blur", () => endSession("cancel"));
      listen(ac, document, "visibilitychange", () => endSession("cancel"));
      listen(ac, window, "contextmenu", (ev) => ev.preventDefault());
      listen(ac, window, "keydown", (ev) => {
        if (ev.key !== "Escape") return;
        ev.preventDefault();
        ev.stopPropagation();
        endSession("cancel");
      }, { capture: true });
      try { if (typeof navigator.vibrate === "function") navigator.vibrate(10); } catch {}
    }
    const b = books[i];
    announce(kb
      ? `Picked up ${b.title}, position ${arrange.pos + 1} of ${vis.length}. Left and right arrows move it, Enter drops it, Escape puts it back.`
      : `Picked up ${b.title}. Move it left or right and let go to drop it.`);
    kickArrange();
    return true;
  }

  // Centre the held book would have at proposed position p (track coordinates).
  const heldCenterAt = (p) => arrange.prefix[p] + arrange.ml[arrange.held] + arrange.half[arrange.held];
  // Each other book's spring target for the current proposed position.
  // In the model a book makes room by exactly the held book's width, or goes back to 0.
  function retarget(prevPos) {
    const { others, pos, startPos } = arrange;
    const heldW = arrange.ow[arrange.held];
    const now = performance.now();
    const moved = pos - prevPos;
    for (let j = 0; j < others.length; j++) {
      const k = others[j];
      const t = ((j >= pos ? 1 : 0) - (j >= startPos ? 1 : 0)) * heldW;
      if (Math.abs(t - arrange.pend[k]) < 0.01) continue;
      // Books passed in this one move peel in order of travel, a few ms apart.
      let rank = 0;
      if (moved > 0) rank = j - prevPos;
      else if (moved < 0) rank = prevPos - 1 - j;
      const delay = moved && rank > 0 ? Math.min(3, rank) * PEEL_STAGGER : 0;
      arrange.pend[k] = t;
      arrange.startAt[k] = Math.min(arrange.startAt[k] > now ? arrange.startAt[k] : Infinity, now + delay);
    }
  }
  function updateHeldPos() {
    const { others, ow } = arrange;
    const hx = slotCenters[arrange.held] + arrange.off[arrange.held];
    const before = arrange.pos;
    let p = before;
    for (let guard = 0; guard <= others.length; guard++) {
      if (p < others.length && hx > heldCenterAt(p) + ow[others[p]] / 2 + SWAP_HYST) p++;
      else if (p > 0 && hx < heldCenterAt(p) - ow[others[p - 1]] / 2 - SWAP_HYST) p--;
      else break;
    }
    if (p !== before) {
      arrange.pos = p;
      retarget(before);
      haptic("tick");
    }
  }

  // Let go: input first (every listener of the gesture goes, so nothing can move a book any
  // more), then the order (one DOM move), then the set-down animation, which is visual only.
  function endSession(how = "drop", ev = null) {
    const s = arrange.s;
    if (!s) return;
    s.ac.abort();
    try { if (s.id >= 0 && shelf.hasPointerCapture?.(s.id)) shelf.releasePointerCapture(s.id); } catch {}
    arrange.s = null;
    arrange.on = arrange.kbMode;
    cancelPress();
    releaseShelfPan();
    // The browser's click for this release (a mouse let go over the carried book) must not open
    // it; the book buttons check this, so nothing is left listening for it.
    if (ev && ev.type === "pointerup") arrange.swallowUntil = performance.now() + 350;
    const i = arrange.held;
    const book = books[i];
    if (how === "drop" && !s.kb) {
      // Where the finger let go, not where the last frame left the book (a thumb lifts mid-flick).
      if (ev && ev.type === "pointerup" && Number.isFinite(ev.clientX) && (ev.clientX || ev.clientY)) arrange.px = ev.clientX;
      arrange.off[i] = arrange.px - arrange.grab - arrange.shelfL - shelfX - slotCenters[i];
      updateHeldPos();
    }
    if (how === "cancel" && arrange.pos !== arrange.startPos) {
      const prev = arrange.pos;
      arrange.pos = arrange.startPos;
      retarget(prev);
    }
    const moved = arrange.pos !== arrange.startPos;
    arrange.setK = arrange.liftK;
    arrange.setV = arrange.liftV;
    arrange.setTilt = arrange.tilt;
    arrange.setFrom = arrange.lift0;
    arrange.liftK = arrange.liftV = 0;
    let ni = i;
    if (moved) {
      ni = commitDrop();
    } else {
      arrange.vis.forEach((k) => { arrange.pend[k] = 0; arrange.startAt[k] = 0; });
    }
    arrange.held = -1;
    arrange.settling = ni;
    slots[ni].classList.replace("is-held", "is-settling");
    const visNow = visibleBookIdxs.indexOf(ni);
    if (how === "cancel") announce(`${book.title} put back at position ${visNow + 1} of ${arrange.vis.length}.`);
    else if (moved || s.kb) announce(`${book.title} dropped at position ${visNow + 1} of ${arrange.vis.length}.`);
    if (moved) {
      saveShelfOrder(); // the one storage write of the gesture
      haptic("light");
    }
    kickArrange();
  }
  function commitDrop() {
    const i = arrange.held;
    const book = books[i];
    const { others, pos } = arrange;
    const order = [];
    for (let k = 0; k < books.length; k++) if (k !== i) order.push(k);
    // full order (filtered-out books keep their places): the held book goes in front of the
    // visible book now after it, or straight after the visible book now before it
    if (pos < others.length) order.splice(order.indexOf(others[pos]), 0, i);
    else order.splice(order.indexOf(others[others.length - 1]) + 1, 0, i);
    const heldSlot = slots[i];
    const ref = pos < others.length ? slots[others[pos]] : slots[others[others.length - 1]].nextSibling;
    reorderTo(order, () => shelfTrack.insertBefore(heldSlot, ref), modelCenters);
    return books.indexOf(book);
  }
  // Slot centres of the re-ordered row from the lift's model (no layout read). Filtered-out books
  // are collapsed where they stand; the ghost doesn't move.
  function modelCenters() {
    const c = slotCenters.slice();
    let acc = arrange.x0;
    for (let k = 0; k < books.length; k++) {
      if (!slotOnShelf(k)) { c[k] = acc; continue; }
      c[k] = acc + arrange.ml[k] + arrange.half[k];
      acc += arrange.ow[k];
    }
    return c;
  }
  const measuredCenters = () => slots.map((sl) => sl.offsetLeft + sl.offsetWidth / 2);
  // Re-order books + slots to `order` (new index -> old index), move the DOM with moveDom, and
  // hand every slot the offset it is showing now (FLIP): the springs carry each home from there.
  function reorderTo(order, moveDom, centers) {
    const visual = slotCenters.map((c, k) => c + (arrange.off[k] || 0));
    const map = [...order, slots.length - 1]; // the "next book" ghost stays last
    const remap = (arr) => map.map((o) => arr[o]);
    const focused = document.activeElement?.closest?.(".slot") ? document.activeElement : null;
    books = order.map((o) => books[o]);
    slots = remap(slots);
    slotBtns = remap(slotBtns);
    slotParked = remap(slotParked);
    slotLastZ = remap(slotLastZ);
    arrange.vel = remap(arrange.vel);
    arrange.lean = remap(arrange.lean);
    arrange.ml = remap(arrange.ml);
    arrange.ow = remap(arrange.ow);
    arrange.half = remap(arrange.half);
    const vis0 = remap(visual);
    moveDom();
    slots.forEach((sl, k) => {
      const btn = sl.firstElementChild;
      if (btn.dataset.i !== String(k)) btn.dataset.i = String(k);
    });
    current = map.indexOf(current);
    visibleBookIdxs = computeVisibleBookIdxs();
    slotCenters = centers();
    const n = slots.length;
    arrange.off = vis0.map((v, k) => v - slotCenters[k]);
    arrange.tgt = new Array(n).fill(0);
    arrange.pend = new Array(n).fill(0);
    arrange.startAt = new Array(n).fill(0);
    arrange.wx = new Array(n).fill(NaN); // every slot re-writes its transform for its new place
    arrange.wl = new Array(n).fill(NaN);
    if (focused && document.activeElement !== focused) focused.focus({ preventScroll: true });
  }

  /* ---- the one animation loop (drag, peel, lift, set-down) ---- */
  function kickArrange() {
    if (arrange.raf) return;
    arrange.lastTs = performance.now();
    arrange.raf = requestAnimationFrame(arrangeStep);
  }
  function writeSlot(k) {
    const x = arrange.off[k] || 0, l = arrange.lean[k] || 0;
    if (arrange.wx[k] === x && arrange.wl[k] === l) return;
    arrange.wx[k] = x;
    arrange.wl[k] = l;
    // never back to "" while arranging (see beginSession); settleDone() clears them
    slots[k].style.transform = `translate3d(${x.toFixed(2)}px, 0px, 0px) rotate(${l.toFixed(2)}deg)`;
  }
  // The lifted (or setting-down) book: lift, scale and tilt on its slot.
  function writeLifted(k, up, tilt, from) {
    const rm = reduceMotion;
    const y0 = from ? from.y : 0, s0 = from ? from.sc : 1;
    const y = rm ? -10 * up : y0 + (-LIFT_Y - y0) * up;
    const sc = rm ? 1 : s0 + (LIFT_SCALE - s0) * up;
    slots[k].style.transform = `translate3d(${(arrange.off[k] || 0).toFixed(2)}px, ${y.toFixed(2)}px, 0) rotate(${(rm ? 0 : tilt).toFixed(2)}deg) scale(${sc.toFixed(4)})`;
    arrange.wx[k] = NaN;
  }
  // Lift springs: the held book rising to 1, the dropped one setting down to 0 (one soft overshoot).
  function liftSpring(x, v, to, dt) {
    const k = 380, c = 2 * 0.6 * Math.sqrt(k);
    const steps = Math.ceil(dt / 8);
    const h = dt / steps / 1000;
    for (let s = 0; s < steps; s++) { v += (-k * (x - to) - c * v) * h; x += v * h; }
    if (reduceMotion || (Math.abs(x - to) < 0.002 && Math.abs(v) < 0.01)) return [to, 0, true];
    return [x, v, false];
  }
  function arrangeStep(ts) {
    arrange.raf = 0;
    const dt = Math.max(1, Math.min(40, ts - arrange.lastTs));
    arrange.lastTs = ts;
    const now = performance.now();
    const rm = reduceMotion;
    const s = arrange.s;
    const held = arrange.held;
    const kbHeld = Boolean(s && s.kb);
    let busy = false;
    let scrolled = false;

    if (s && !s.kb) {
      // Edge auto-scroll, tilt from the finger's velocity, the held book under the finger.
      const L = arrange.shelfL, R = arrange.shelfR;
      const zone = Math.min(EDGE_ZONE, (R - L) * 0.14);
      let v = 0;
      if (arrange.px < L + zone) v = (1 - (arrange.px - L) / zone) * 0.85;
      else if (arrange.px > R - zone) v = -(1 - (R - arrange.px) / zone) * 0.85;
      if (v) {
        const maxX = targetXForSlot(firstShelfSlot());
        const minX = targetXForSlot(lastShelfBookSlot());
        const nx = Math.max(minX, Math.min(maxX, shelfX + Math.max(-1, Math.min(1, v)) * dt));
        if (Math.abs(nx - shelfX) > 0.01) {
          shelfX = nx;
          shelfTrack.style.transform = `translate3d(${nx.toFixed(2)}px, 0, 0)`;
          scrolled = true;
          busy = true;
        }
      }
      if (now - arrange.lastPt > 34) arrange.pvel *= Math.exp(-dt / 70); // the finger rests
      const wantTilt = rm ? 0 : Math.max(-7, Math.min(7, arrange.pvel * 5.5));
      arrange.tilt += (wantTilt - arrange.tilt) * (1 - Math.exp(-dt / 55));
      if (Math.abs(arrange.tilt) > 0.02 || Math.abs(arrange.pvel) > 0.002) busy = true;
      else arrange.tilt = 0;
      arrange.off[held] = arrange.px - arrange.grab - L - shelfX - slotCenters[held];
      updateHeldPos();
    } else if (kbHeld) {
      // Keyboard: the held book springs to its proposed slot.
      arrange.pend[held] = heldCenterAt(arrange.pos) - slotCenters[held];
      arrange.startAt[held] = 0;
      arrange.tilt *= Math.exp(-dt / 60);
    }

    let liftMoving = false;
    if (held >= 0) {
      const [x, v, done] = liftSpring(arrange.liftK, arrange.liftV, 1, dt);
      arrange.liftK = x; arrange.liftV = v;
      if (!done) { busy = true; liftMoving = true; }
    }
    let setDone = true;
    const st = arrange.settling;
    if (st >= 0) {
      const [x, v, done] = liftSpring(arrange.setK, arrange.setV, 0, dt);
      arrange.setK = x; arrange.setV = v; setDone = done;
      arrange.setTilt *= Math.exp(-dt / 90);
      if (Math.abs(arrange.setTilt) < 0.02) arrange.setTilt = 0;
      if (!done) busy = true;
    }

    // Peel springs: each book from where it is (position + velocity) toward its target.
    // Gentle overshoot (zeta ~ .72); reduced motion = critically damped, no lean.
    const K = rm ? 900 : 560, Z = rm ? 1 : 0.72, C = 2 * Z * Math.sqrt(K);
    const steps = Math.ceil(dt / 8);
    const h = dt / steps / 1000;
    let P = null; // fan geometry, only made if a pose is re-written this frame
    for (let k = 0; k < slots.length; k++) {
      if (k === held && !kbHeld) continue;
      if (arrange.startAt[k] <= now) arrange.tgt[k] = arrange.pend[k] || 0;
      else busy = true;
      let x = arrange.off[k] || 0, v = arrange.vel[k] || 0;
      const t = arrange.tgt[k] || 0;
      if (x === t && v === 0 && !arrange.lean[k] && arrange.wx[k] === x) continue; // at rest
      if (x !== t || v !== 0) {
        for (let n = 0; n < steps; n++) {
          v += (-K * (x - t) - C * v) * h;
          x += v * h;
        }
        if (Math.abs(x - t) < 0.15 && Math.abs(v) < 4) { x = t; v = 0; }
        else busy = true;
      }
      arrange.off[k] = x;
      arrange.vel[k] = v;
      // lean into the direction of travel (top leads), upright again as the spring settles
      const lean = rm ? 0 : Math.max(-6, Math.min(6, v / 110));
      arrange.lean[k] = Math.abs(lean) < 0.02 ? 0 : lean;
      if (k === held || k === st) continue; // the lifted books are written below
      writeSlot(k);
      if (!scrolled) {
        P = P || fanParams();
        poseSlot(k, P, shelfX + slotCenters[k] + x);
      }
    }

    if (held >= 0) {
      writeLifted(held, arrange.liftK, arrange.tilt, arrange.lift0);
      if (liftMoving && !scrolled) {
        P = P || fanParams();
        poseSlot(held, P, shelfX + slotCenters[held] + arrange.off[held]);
      }
    }
    if (st >= 0 && slots[st]) {
      const home = setDone && !arrange.off[st] && !arrange.vel[st] && !arrange.setTilt;
      if (home) {
        slots[st].style.transform = "translate3d(0px, 0px, 0px)";
        arrange.wx[st] = 0; arrange.wl[st] = 0;
        slots[st].classList.remove("is-settling");
        arrange.settling = -1;
      } else {
        busy = true;
        writeLifted(st, arrange.setK, arrange.setTilt + (arrange.lean[st] || 0), arrange.setFrom);
      }
      if (!scrolled) {
        P = P || fanParams();
        poseSlot(st, P, shelfX + slotCenters[st] + (arrange.off[st] || 0));
      }
    }
    // The whole shelf moved under the finger (edge auto-scroll): every pose follows, the focus
    // and caption don't (fan() leaves them alone while a book is carried).
    if (scrolled) fan(true);

    if (busy) arrange.raf = requestAnimationFrame(arrangeStep);
    else if (!s) settleDone();
    // (carrying and nothing moving: the loop sleeps until the finger moves again)
  }
  // Everything has landed: clear what the drag added, then the layers one frame later (so no
  // transition sees a transform change), and let the focus, caption and Duo stage catch up.
  function settleDone() {
    arrange.anim = false;
    arrange.held = -1;
    arrange.settling = -1;
    slots.forEach((sl) => {
      if (sl.style.transform) sl.style.transform = "";
      sl.classList.remove("is-held", "is-settling");
    });
    if (arrange.foldPending) { applyFoldState(arrange.foldPending); arrange.foldPending = null; }
    fan(true);
    if (current >= 0) showNow(true);
    arrange.raf = requestAnimationFrame(() => {
      arrange.raf = 0;
      if (arrange.anim) return;
      shelf.classList.remove("arrange-motion");
      slots.forEach((sl) => { if (sl.style.willChange) sl.style.willChange = ""; });
    });
  }
  // Land everything now (resize, rotation, filter, opening a book, a new hold during a set-down).
  function finishArrange() {
    if (arrange.s) endSession("cancel");
    cancelPress();
    cancelAnimationFrame(arrange.raf);
    arrange.raf = 0;
    if (!arrange.anim && !shelf.classList.contains("arrange-motion")) return;
    arrange.anim = false;
    arrange.held = -1;
    arrange.settling = -1;
    slots.forEach((sl) => {
      sl.style.transform = "";
      sl.classList.remove("is-held", "is-settling", "is-holding");
    });
    // the cleared transforms must reach the style before the slots' transitions come back
    void shelf.offsetWidth;
    shelf.classList.remove("arrange-motion");
    slots.forEach((sl) => { if (sl.style.willChange) sl.style.willChange = ""; });
    if (arrange.foldPending) { applyFoldState(arrange.foldPending); arrange.foldPending = null; }
    fan(true);
    if (current >= 0) showNow(true);
  }
  function stopArranging() {
    exitKeyboardArrange(true);
    finishArrange();
  }

  /* ---- pointer entry ---- */
  // Capture phase, before the shelf pan sees the press: count fingers (a second one is a pinch or
  // a scroll, never a hold).
  shelf.addEventListener("pointerdown", (e) => {
    if (e.isPrimary) arrange.pointers.clear();
    arrange.pointers.add(e.pointerId);
    if (arrange.pointers.size > 1) cancelPress();
  }, true);
  // Bubble phase, after the pan has decided whether this press caught a gliding shelf.
  shelf.addEventListener("pointerdown", (e) => {
    if (arrange.s || arrange.pointers.size > 1) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    cancelPress();
    if (caughtMovingShelf || !canArrange()) return; // a catch of a gliding shelf is not a hold
    const i = bookSlotAt(e.clientX, e.clientY);
    if (i >= 0) startPress(e, i);
  });
  const forgetPointer = (e) => arrange.pointers.delete(e.pointerId);
  addEventListener("pointerup", forgetPointer, true);
  addEventListener("pointercancel", forgetPointer, true);
  // No long-press menu, callout or text selection on books (the shelf already sets the CSS).
  shelf.addEventListener("contextmenu", (e) => {
    if (e.target.closest?.(".book3d")) e.preventDefault();
  });
  shelf.addEventListener("selectstart", (e) => { if (e.target.closest?.(".book3d")) e.preventDefault(); });
  shelf.addEventListener("dragstart", (e) => e.preventDefault());
  // For diagnostics and tests: is anything of a press or a drag still alive?
  window.__bbArrangeState = () => ({
    session: Boolean(arrange.s), press: Boolean(arrange.press), listeners: arrange.nListen, raf: Boolean(arrange.raf),
    anim: arrange.anim, kb: arrange.kbMode, panPointer: shelfPanPointer(),
    captured: arrange.lastId >= 0 && Boolean(shelf.hasPointerCapture?.(arrange.lastId)),
  });

  /* ---- keyboard (and the Arrange chip): the one mode, ended by Done or Escape ---- */
  function enterKeyboardArrange() {
    if (arrange.kbMode || !canArrange()) return false;
    finishArrange();
    arrange.kbMode = true;
    arrange.on = true;
    shelf.classList.add("kb-arranging");
    shelf.setAttribute("aria-roledescription", "sortable shelf");
    if (arrangeBar) arrangeBar.hidden = false;
    syncArrangeBar();
    $("#arrange-btn")?.setAttribute("aria-pressed", "true");
    announce("Arrange mode. Focus a book and press Enter to pick it up, the arrow keys to move it, and Enter to drop it. Press Done or Escape to finish.");
    return true;
  }
  function exitKeyboardArrange(quiet = false) {
    if (!arrange.kbMode) return;
    if (arrange.s) endSession("drop");
    arrange.kbMode = false;
    arrange.on = false;
    shelf.classList.remove("kb-arranging");
    shelf.removeAttribute("aria-roledescription");
    if (arrangeBar) arrangeBar.hidden = true;
    $("#arrange-btn")?.setAttribute("aria-pressed", "false");
    if (!quiet) announce("Done arranging. Your shelf order is saved.");
  }
  // Any press outside the bar and the chip (the shelf included: pointers work as usual) ends it.
  document.addEventListener("pointerdown", (e) => {
    if (!arrange.kbMode) return;
    if (arrangeBar?.contains(e.target) || e.target.closest?.("#arrange-btn")) return;
    exitKeyboardArrange();
  }, true);
  function focusBook(i) {
    const btn = slots[i]?.firstElementChild;
    if (!btn) return;
    btn.focus({ preventScroll: true });
    centerOn(i);
  }
  function kbMove(dir) {
    const prev = arrange.pos;
    const p = Math.max(0, Math.min(arrange.others.length, prev + dir));
    if (p === prev) return;
    arrange.pos = p;
    retarget(prev);
    haptic("tick");
    springShelfTo(focusLocalX() - heldCenterAt(p), 0, 15.5); // keep the moving book in view
    kickArrange();
    announce(`${books[arrange.held].title}, position ${p + 1} of ${arrange.vis.length}.`);
  }
  document.addEventListener("keydown", (e) => {
    if (!arrange.kbMode) return;
    if (e.key === "Escape") {
      if (arrange.s) endSession("cancel");
      else exitKeyboardArrange();
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    const btn = e.target?.closest?.(".slot:not(.ghost) > .book3d");
    if (!btn || !shelf.contains(btn)) {
      if (e.target === shelf && (e.key === "Enter" || e.key === " ")) {
        focusBook(current < books.length ? current : lastShelfBookSlot());
        e.preventDefault();
        e.stopPropagation();
      }
      return;
    }
    const i = +btn.dataset.i;
    if (e.key === "Enter" || e.key === " ") {
      if (arrange.s) endSession("drop");
      else beginSession(i, { kb: true });
      e.preventDefault();
      e.stopPropagation();
    } else if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      const dir = e.key === "ArrowRight" ? 1 : -1;
      if (arrange.s) kbMove(dir);
      else focusBook(stepShelfSlot(i, dir) < books.length ? stepShelfSlot(i, dir) : i);
      e.preventDefault();
      e.stopPropagation();
    } else if (e.key === "r" || e.key === "Home" || e.key === "End") {
      e.stopPropagation(); // no random book / jumps while arranging
    }
  }, true);

  $("#arrange-done")?.addEventListener("click", () => {
    const focusIdx = current;
    exitKeyboardArrange();
    slots[focusIdx]?.firstElementChild?.focus({ preventScroll: true });
  });
  $("#arrange-reset")?.addEventListener("click", () => {
    finishArrange();
    const keepId = books[current]?.id;
    const byId = new Map(books.map((b, k) => [b.id, k]));
    const order = dataOrderIds.map((id) => byId.get(id)).filter((k) => k !== undefined);
    books.forEach((b, k) => { if (!order.includes(k)) order.push(k); });
    if (!slotCenters.length) measureSlots();
    resetAnimArrays();
    arrange.anim = true;
    shelf.classList.add("arrange-motion");
    reorderTo(order, () => {
      const ghost = slots[slots.length - 1];
      slots.forEach((sl, k) => { if (k < books.length) shelfTrack.insertBefore(sl, ghost); });
    }, measuredCenters);
    const ci = books.findIndex((b) => b.id === keepId);
    if (ci >= 0) { current = ci; centerOn(ci); }
    saveShelfOrder();
    announce("Shelf order reset to the original order.");
    kickArrange();
  });
  // Entry for mouse and keyboard users: the quiet "Arrange" chip after the categories.
  function toggleArrangeFromButton() {
    if (arrange.kbMode) { exitKeyboardArrange(); return; }
    if (!enterKeyboardArrange()) return;
    const i = current >= 0 && current < books.length && slotOnShelf(current) ? current : firstShelfSlot();
    requestAnimationFrame(() => slots[i]?.firstElementChild?.focus({ preventScroll: true }));
  }

  let resizeRaf = 0;
  const handleViewportResize = () => {
    cancelAnimationFrame(resizeRaf);
    resizeRaf = requestAnimationFrame(() => {
      // v57: the geometry changed under a carried book: put it back and land everything now.
      if (arrange.s || arrange.anim) finishArrange();
      const keep = openIdx >= 0 ? openIdx : Math.max(0, current);
      sizeSpines();
      measureSlots();
      if (slots.length) centerOn(keep, true);
    });
  };
  addEventListener("resize", handleViewportResize);
  addEventListener("orientationchange", handleViewportResize);
  // The measured size changes late on iOS (and without a resize event when only --app-h moves).
  window.TreeBookMotion?.onViewportChange?.(handleViewportResize);
  window.TreeBookMotion?.onViewportSettle?.(handleViewportResize);
  // Slot margins (vw-based) and filter collapses animate for ~.28s, so a measure taken during
  // the transition leaves the focused spine a few px off centre. Re-measure when they finish.
  let slotSettleRaf = 0;
  shelf.addEventListener("transitionend", (e) => {
    if (!e.target.classList?.contains("slot") || !/^(margin|max-width)/.test(e.propertyName)) return;
    cancelAnimationFrame(slotSettleRaf);
    slotSettleRaf = requestAnimationFrame(() => {
      if (!slots.length || shelf.classList.contains("dragging")) return;
      measureSlots();
      const keep = openIdx >= 0 ? openIdx : current;
      if (keep < 0) return;
      if (shelfAnimRaf) centerOn(keep);
      else centerOn(keep, true);
    });
  });
  // Spanning / unspanning a foldable: re-measure so the shelf bends (or straightens) live.
  window.TreeBookMotion?.onPostureChange(handleViewportResize);
  // Fold angle (spring while folding / unfolding, posture, or ?foldangle): re-bend every frame.
  window.TreeBookMotion?.onFoldChange?.((st) => {
    if (!slots.length || !slotCenters.length) return;
    // v57: never re-bend the whole shelf under a carried book; it catches up when the book lands.
    if (arrange.anim) { arrange.foldPending = st; return; }
    applyFoldState(st);
    fan(true);
  });
  // Re-fit the spines whenever the shelf's own box changes (fonts loading, chips wrapping,
  // keyboard, search results) so they always fill the space between the chips and the title.
  if (typeof ResizeObserver !== "undefined") {
    let lastShelfBox = "";
    new ResizeObserver(() => {
      const key = shelf.clientWidth + "x" + shelf.clientHeight;
      if (key === lastShelfBox) return;
      lastShelfBox = key;
      handleViewportResize();
    }).observe(shelf);
  }

    const pickRandomBook = () => {
    const pool = visibleBookIdxs.length ? visibleBookIdxs : books.map((_, i) => i);
    if (!pool.length) return;
    let pick = pool[Math.floor(Math.random() * pool.length)];
    if (pool.length > 1 && pick === current) {
      pick = pool[(pool.indexOf(pick) + 1) % pool.length];
    }
    centerOn(pick);
    setTimeout(() => open(pick, slots[pick]?.querySelector("button")), reduceMotion ? 0 : 240);
  };

  /* ------------------ Open / Close / View Transitions ----------------- */
  const SHELF_BG = "#f4f0e8";

  let appSurfaceColor = SHELF_BG;
  function paintSurface(c) {
    document.documentElement.style.setProperty("--app-bg", c);
    document.documentElement.style.backgroundColor = c;
    document.body.style.backgroundColor = c;
    $$('meta[name="theme-color"]').forEach((m) => m.setAttribute("content", c));
  }
  function setAppSurfaceColor(color) {
    appSurfaceColor = color || SHELF_BG;
    paintSurface(appSurfaceColor);
  }
  /* polish2: iOS paints the Duo's side status strip from what sits at the page edge, and it kept
     the colour it sampled mid-animation (book bg under the open scrim: #7c133b -> #59132a). After
     every open/close animation, step the colour by one unit for a frame and back, so it re-samples
     the settled, flat page colour. */
  function resampleSurface() {
    const c = appSurfaceColor;
    const m = /^#([0-9a-f]{6})$/i.exec(c);
    if (!m) return paintSurface(c);
    const n = parseInt(m[1], 16);
    paintSurface("#" + ((n & 0xfe0000) | (n & 0xffff) | ((n & 0x010000) ^ 0x010000)).toString(16).padStart(6, "0"));
    requestAnimationFrame(() => requestAnimationFrame(() => paintSurface(appSurfaceColor)));
  }
  document.addEventListener("tbm:settled", resampleSurface);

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
    if (arrange.on || arrange.anim) stopArranging();
    const prevOpen = openIdx;
    if (prevOpen >= 0 && prevOpen !== i) stopSpeech();
    // Foldable book pose (posture.js): prev/next turns the page across the crease. Snapshots
    // the old pages now; pageTurn() runs once the new book is rendered.
    const pageTurn = opts.swap && !opts.fromRoute && prevOpen >= 0 ? window.TreeBookPosture?.beginPageTurn?.(opts.dir || 1) : null;

    openIdx = i;
    lastFocus = fromEl || document.activeElement;
    window.TreeBookMotion?.cancel();
    window.TreeBookMotion?.closeZoom?.(true);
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

    const expandLeaves =
      Boolean(opts.leaves) ||
      Boolean(opts.fromRoute && location.hash.includes("/branch-"));
    const commitDOM = () => {
      renderDetail(b, i, initialBranch, expandLeaves);
      detail.hidden = false;
      document.body.classList.add("locked");
      detail.classList.add("open");
      detailInner.scrollTop = 0;
    };

    // Cover-first open (motion.js): the cover pops up large from the spine, FLIPs to its place
    // here, the title slides out from behind it and the page staggers in. Reduced motion: a fade.
    const tbm = window.TreeBookMotion;
    if (pageTurn) {
      detail.classList.remove("fallback-open", "vt-active");
      commitDOM();
      detail.classList.add("open");
      pageTurn();
    } else if (!opts.swap && !opts.fromRoute && spineEl && tbm?.canAnimate()) {
      detail.classList.remove("fallback-open", "vt-active");
      commitDOM();
      tbm.openBook({ spineEl, book: b, detail, shelf });
    } else if (canVT && !opts.swap && spineEl) {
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

    if (opts.springFrom && !pageTurn) {
      springDetailGridFrom(opts.springFrom.u0, opts.springFrom.v0, 17);
    }

    markBookOpened(b.id);
    syncBookHash(b, initialBranch, Boolean(opts.fromRoute));
    document.title = b.title + " · Book Bonsai";
    ensureWakeLockForOpenBook();

    if (!opts.keepFocus) {
      detail.tabIndex = -1;
      setTimeout(() => {
        if (opts.keyboardFocus) $("#close")?.focus({ preventScroll: true });
        else detail.focus({ preventScroll: true });
      }, 50);
    }
  }

  // Foldable posture (posture.js): a read-only view of the shelf, and opening a book from the
  // laptop-pose stage goes through the spine's own tap.
  window.TreeBookApp = {
    get books() { return books; },
    get current() { return current; },
    get openIdx() { return openIdx; },
    open(i) {
      if (i === current) slots[i]?.querySelector(".book3d")?.click();
      else if (books[i]) open(i, slots[i]?.querySelector(".book3d"));
    },
  };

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
    stopDictation(true);
    if (editMode) {
      const eb = currentBook();
      if (eb) $$(editableSelector()).forEach((el) => commitEditable(el, eb));
      editMode = false;
    }
    releaseWakeLock();
    closeContextMenu();

    window.TreeBookMotion?.closeZoom?.(true);
    const idx = openIdx;
    openIdx = -1;
    setAppSurfaceColor(SHELF_BG);
    document.title = "Book Bonsai";
    centerOn(idx, true);

    const targetBtn = slots[idx]?.querySelector(".book3d");
    const cov = $(".cover3d", detail);
    const canVT =
      typeof document.startViewTransition === "function" &&
      !isIOS() &&
      !reduceMotion &&
      !opts.skipTransition;

    const tbm = window.TreeBookMotion;
    if (targetBtn && !opts.skipTransition && tbm?.canAnimate()) {
      // Reverse of the open: content fades, the title tucks behind the cover, the cover flies home.
      resetDetailGestureStyles();
      document.body.classList.remove("locked");
      tbm.closeBook({
        spineEl: targetBtn,
        book: books[idx],
        detail,
        shelf,
        onDone: () => {
          if (openIdx >= 0) return;
          detail.classList.remove("open", "fallback-open");
          detail.hidden = true;
          reconcileLocks();
        },
      });
    } else if (canVT && targetBtn && cov) {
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
  function leafGist(text) {
    const t = String(text || "").trim();
    if (t.length <= 110) return t;
    const cut = t.slice(0, 108);
    const sp = cut.lastIndexOf(" ");
    return (sp > 60 ? cut.slice(0, sp) : cut) + "…";
  }

  /* ---------------------- Star rating (per book) ----------------------- */
  // Stored in localStorage, keyed by book id, shaped for later cloud sync:
  //   { [bookId]: { value: 0.0-5.0 (0.1 steps), updatedAt: epoch ms } }
  // A cleared rating is kept as a tombstone { value: null, updatedAt } so a future sync can
  // propagate the clear.
  const RATINGS_LS_KEY = "tb-ratings-v1";
  let ratings = {};
  try { ratings = JSON.parse(localStorage.getItem(RATINGS_LS_KEY) || "{}") || {}; } catch { ratings = {}; }
  function getRating(id) {
    const r = ratings[id];
    return r && typeof r.value === "number" ? r.value : null;
  }
  function setRating(id, value) {
    if (value === null) ratings[id] = { value: null, updatedAt: Date.now() };
    else ratings[id] = { value: Math.round(Math.min(5, Math.max(0, value)) * 10) / 10, updatedAt: Date.now() };
    try { localStorage.setItem(RATINGS_LS_KEY, JSON.stringify(ratings)); } catch {}
  }
  const STAR_PATH = "M12 2.6l2.85 5.95 6.55.86-4.8 4.55 1.22 6.5L12 17.3l-5.82 3.16 1.22-6.5-4.8-4.55 6.55-.86z";
  function starSvg(cls) {
    return `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true"><path d="${STAR_PATH}"/></svg>`;
  }
  function starsHtml() {
    return [0, 1, 2, 3, 4].map(() => `<span class="star">${starSvg("star-bg")}<span class="star-fill">${starSvg("star-fg")}</span></span>`).join("");
  }
  function ratingMarkup(b) {
    const v = getRating(b.id);
    return `
          <button type="button" class="rating" data-no-book-swipe data-book-id="${esc(b.id)}" aria-haspopup="dialog" aria-label="${v === null ? "Rate this book" : "Your rating " + v.toFixed(1) + " out of 5"}. Opens the rating sheet">
            <span class="rating-stars" aria-hidden="true">${starsHtml()}</span>
            <span class="rating-num" aria-hidden="true"></span>
          </button>`;
  }
  function paintStars(container, v) {
    container.querySelectorAll(".star-fill").forEach((f, i) => {
      const frac = v === null ? 0 : Math.min(1, Math.max(0, v - i));
      f.style.width = (frac * 100).toFixed(2) + "%";
    });
  }
  function paintRating(root, v) {
    paintStars(root, v);
    const num = root.querySelector(".rating-num");
    if (num) num.textContent = v === null ? "Rate" : v.toFixed(1);
    root.classList.toggle("is-unrated", v === null);
    const label = v === null ? "Rate this book" : "Your rating " + v.toFixed(1) + " out of 5";
    if (root.matches(".rating")) root.setAttribute("aria-label", label + ". Opens the rating sheet");
  }
  function wireRating(root) {
    const el = root.querySelector(".rating");
    if (!el) return;
    paintRating(el, getRating(el.dataset.bookId));
    el.addEventListener("click", () => openRatingSheet(el.dataset.bookId, el));
  }

  /* ---------- Rating sheet ("Your rating") ---------- */
  const ratingSheet = $("#rating-sheet");
  if (ratingSheet) $("#rs-stars").innerHTML = starsHtml();
  const ratingBackdrop = $("#rating-backdrop");
  let sheetBookId = null, sheetLive = null, sheetOpener = null, sheetLastWhole = null;
  const ratingReduceMotion = () => window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;
  const round1 = (v) => Math.round(Math.min(5, Math.max(0, v)) * 10) / 10;

  function hapticWhole(v) {
    const whole = Math.floor(v + 1e-6);
    if (sheetLastWhole !== null && whole !== sheetLastWhole && navigator.vibrate) { try { navigator.vibrate(8); } catch {} }
    sheetLastWhole = whole;
  }
  function paintSheet(v) {
    sheetLive = v;
    const stars = $("#rs-stars");
    paintStars(stars, v);
    $("#rs-num").textContent = v === null ? "\u2013" : v.toFixed(1);
    ratingSheet.classList.toggle("is-unrated", v === null);
    $("#rs-clear").hidden = v === null;
    stars.setAttribute("aria-valuenow", String(v ?? 0));
    stars.setAttribute("aria-valuetext", v === null ? "Not rated" : v.toFixed(1) + " out of 5 stars");
  }
  function liftStar(x) {
    const stars = [...$("#rs-stars").querySelectorAll(".star")];
    const r = $("#rs-stars").getBoundingClientRect();
    let idx = Math.floor(((x - r.left) / r.width) * 5);
    idx = Math.min(4, Math.max(0, idx));
    stars.forEach((s, i) => s.classList.toggle("is-lift", i === idx));
  }
  function settleStars() {
    $("#rs-stars").querySelectorAll(".star").forEach((s) => s.classList.remove("is-lift"));
    if (ratingReduceMotion()) return;
    const row = $("#rs-stars");
    row.classList.remove("is-settle"); void row.offsetWidth; row.classList.add("is-settle");
  }
  function openRatingSheet(id, opener) {
    if (!ratingSheet) return;
    sheetBookId = id; sheetOpener = opener || null;
    const b = books.find((x) => x.id === id);
    $("#rs-book").textContent = b ? b.title : "";
    sheetLastWhole = null;
    const cs = getComputedStyle(detail);
    for (const k of ["--bg", "--fg"]) { const v = cs.getPropertyValue(k).trim(); if (v) ratingSheet.style.setProperty(k, v); }
    paintSheet(getRating(id));
    ratingBackdrop.hidden = false; ratingSheet.hidden = false;
    requestAnimationFrame(() => { ratingBackdrop.classList.add("show"); ratingSheet.classList.add("show"); });
    setTimeout(() => $("#rs-stars").focus({ preventScroll: true }), 60);
  }
  function closeRatingSheet(save) {
    if (!ratingSheet || ratingSheet.hidden) return;
    if (save && sheetBookId) {
      setRating(sheetBookId, sheetLive);
      const inline = document.querySelector(`.rating[data-book-id="${CSS.escape(sheetBookId)}"]`);
      if (inline) paintRating(inline, getRating(sheetBookId));
      syncBookActionsLayout();
    }
    ratingBackdrop.classList.remove("show"); ratingSheet.classList.remove("show");
    const done = () => { ratingBackdrop.hidden = true; ratingSheet.hidden = true; };
    if (ratingReduceMotion()) done(); else setTimeout(done, 240);
    if (sheetOpener && document.contains(sheetOpener)) sheetOpener.focus({ preventScroll: true });
    sheetBookId = null;
  }
  if (ratingSheet) {
    const stars = $("#rs-stars");
    let pid = null, lastWhole = null;
    const valueFromX = (x) => {
      const r = stars.getBoundingClientRect();
      return round1(((x - r.left) / r.width) * 5);
    };
    stars.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 && e.pointerType === "mouse") return;
      pid = e.pointerId;
      try { stars.setPointerCapture(e.pointerId); } catch {}
      stars.classList.add("is-dragging");
      const v = valueFromX(e.clientX);
      paintSheet(v); liftStar(e.clientX); hapticWhole(v);
      e.preventDefault(); e.stopPropagation();
    });
    stars.addEventListener("pointermove", (e) => {
      if (pid !== e.pointerId) return;
      const v = valueFromX(e.clientX);
      paintSheet(v); liftStar(e.clientX); hapticWhole(v);
    });
    const end = (e) => {
      if (pid !== e.pointerId) return;
      pid = null;
      try { stars.releasePointerCapture(e.pointerId); } catch {}
      stars.classList.remove("is-dragging");
      if (e.type === "pointerup") paintSheet(valueFromX(e.clientX));
      settleStars();
    };
    stars.addEventListener("pointerup", end);
    stars.addEventListener("pointercancel", end);
    stars.addEventListener("keydown", (e) => {
      const step = e.shiftKey ? 0.5 : 0.1;
      let v = sheetLive ?? 0;
      if (e.key === "ArrowRight" || e.key === "ArrowUp") v += step;
      else if (e.key === "ArrowLeft" || e.key === "ArrowDown") v -= step;
      else if (e.key === "Home") v = 0;
      else if (e.key === "End") v = 5;
      else if (e.key === "Delete" || e.key === "Backspace") { paintSheet(null); e.preventDefault(); return; }
      else return;
      e.preventDefault();
      paintSheet(round1(v));
    });
    $("#rs-done").addEventListener("click", () => closeRatingSheet(true));
    $("#rs-clear").addEventListener("click", () => { paintSheet(null); });
    ratingBackdrop.addEventListener("click", () => closeRatingSheet(true));
  }

  /* ---------------------- User categories (v43) ------------------------ */
  // localStorage "tb-categories-v1", shaped for later cloud sync:
  //   { categories: [{id, name, createdAt, updatedAt, deleted?}], memberships: { bookId: [catId...] }, updatedAt }
  // A deleted category stays as a tombstone { deleted: true }; its memberships are removed.
  // On the shelf a user category's filter slug is "uc-" + id, so it never collides with a built-in slug.
  const USER_CATS_LS_KEY = "tb-categories-v1";
  const USER_CAT_PREFIX = "uc-";
  const USER_CAT_MAX = 30;
  let userCatStore = { categories: [], memberships: {}, updatedAt: 0 };
  (function loadUserCats() {
    try {
      const raw = JSON.parse(localStorage.getItem(USER_CATS_LS_KEY) || "null");
      if (raw && typeof raw === "object") {
        userCatStore = {
          categories: Array.isArray(raw.categories) ? raw.categories.filter((c) => c && typeof c.id === "string") : [],
          memberships: raw.memberships && typeof raw.memberships === "object" ? raw.memberships : {},
          updatedAt: Number(raw.updatedAt) || 0
        };
      }
    } catch { userCatStore = { categories: [], memberships: {}, updatedAt: 0 }; }
  })();
  function saveUserCats() {
    userCatStore.updatedAt = Date.now();
    try { localStorage.setItem(USER_CATS_LS_KEY, JSON.stringify(userCatStore)); } catch {}
  }
  function cleanCatName(s) {
    return String(s || "").replace(/\s+/g, " ").trim().slice(0, USER_CAT_MAX).trim();
  }
  function liveUserCats() {
    return userCatStore.categories
      .filter((c) => !c.deleted && typeof c.name === "string" && c.name.trim())
      .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  }
  function findUserCatByName(name, exceptId) {
    const n = cleanCatName(name).toLowerCase();
    return liveUserCats().find((c) => c.id !== exceptId && cleanCatName(c.name).toLowerCase() === n) || null;
  }
  function getUserCat(id) {
    return liveUserCats().find((c) => c.id === id) || null;
  }
  function bookUserCatIds(bookId) {
    const arr = userCatStore.memberships[bookId];
    if (!Array.isArray(arr)) return [];
    const live = new Set(liveUserCats().map((c) => c.id));
    return arr.filter((id) => live.has(id));
  }
  function booksInUserCat(catId) {
    return books.filter((b) => bookUserCatIds(b.id).includes(catId));
  }
  function setBookInUserCat(bookId, catId, on) {
    const arr = Array.isArray(userCatStore.memberships[bookId]) ? userCatStore.memberships[bookId].slice() : [];
    const has = arr.includes(catId);
    if (on && !has) arr.push(catId);
    if (!on && has) arr.splice(arr.indexOf(catId), 1);
    if (arr.length) userCatStore.memberships[bookId] = arr;
    else delete userCatStore.memberships[bookId];
    saveUserCats();
  }
  function newUserCatId() {
    let id;
    do { id = USER_CAT_PREFIX + Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-4); }
    while (userCatStore.categories.some((c) => c.id === id));
    return id;
  }
  // Creates the category, or returns the existing one with the same name (case-insensitive),
  // and adds the book to it. Returns { cat, existed }.
  function createOrPickUserCat(name, bookId) {
    const clean = cleanCatName(name);
    if (!clean) return null;
    let cat = findUserCatByName(clean);
    const existed = Boolean(cat);
    if (!cat) {
      const now = Date.now();
      cat = { id: newUserCatId(), name: clean, createdAt: now, updatedAt: now };
      userCatStore.categories.push(cat);
    }
    setBookInUserCat(bookId, cat.id, true);
    return { cat, existed };
  }
  function renameUserCat(id, name) {
    const clean = cleanCatName(name);
    const c = getUserCat(id);
    if (!c || !clean) return "empty";
    if (findUserCatByName(clean, id)) return "dup";
    if (c.name !== clean) { c.name = clean; c.updatedAt = Date.now(); saveUserCats(); }
    return "ok";
  }
  function deleteUserCat(id) {
    const c = userCatStore.categories.find((x) => x.id === id && !x.deleted);
    if (!c) return;
    c.deleted = true;
    c.updatedAt = Date.now();
    for (const bid of Object.keys(userCatStore.memberships)) {
      const arr = userCatStore.memberships[bid];
      if (!Array.isArray(arr)) continue;
      const next = arr.filter((x) => x !== id);
      if (next.length) userCatStore.memberships[bid] = next;
      else delete userCatStore.memberships[bid];
    }
    saveUserCats();
    if (activeCategory === id) {
      activeCategory = "all";
      try { localStorage.setItem(CATEGORY_KEY, "all"); } catch {}
      if (/^#\/c\//.test(location.hash) && openIdx < 0) history.replaceState({}, "", location.pathname + location.search);
    }
  }

  /* ---- Book view: chips + "Add to category" ---- */
  const TAG_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 12.2V4.5a1 1 0 0 1 1-1h7.7a1.5 1.5 0 0 1 1.06.44l7 7a1.5 1.5 0 0 1 0 2.12l-7.2 7.2a1.5 1.5 0 0 1-2.12 0l-7-7a1.5 1.5 0 0 1-.44-1.06z" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/><circle cx="8" cy="8" r="1.5" fill="currentColor"/></svg>';
  function userCatControlMarkup(b) {
    return `
          <div class="user-cats" data-book-id="${esc(b.id)}" data-no-book-swipe>
            <span class="user-cat-chips"></span>
            <button type="button" class="user-cat-add" aria-haspopup="dialog">${TAG_ICON}<span class="user-cat-add-txt">Add to category</span></button>
          </div>`;
  }
  function paintUserCatControl(root) {
    const host = root.matches?.(".user-cats") ? root : root.querySelector(".user-cats");
    if (!host) return;
    const ids = bookUserCatIds(host.dataset.bookId);
    const chips = host.querySelector(".user-cat-chips");
    chips.innerHTML = ids
      .map((id) => `<span class="user-cat-chip"><span class="uc-dot" aria-hidden="true"></span>${esc(getUserCat(id).name)}</span>`)
      .join("");
    const btn = host.querySelector(".user-cat-add");
    const names = ids.map((id) => getUserCat(id).name);
    btn.setAttribute("aria-label", (names.length ? "In your categories: " + names.join(", ") + ". Add to category" : "Add to category") + ". Opens the categories sheet");
  }
  function wireUserCatControl(root) {
    const host = root.querySelector(".user-cats");
    if (!host) return;
    paintUserCatControl(host);
    host.querySelector(".user-cat-add").addEventListener("click", (e) => openCatSheet(host.dataset.bookId, e.currentTarget));
  }
  function refreshUserCatViews() {
    $$(".user-cats").forEach(paintUserCatControl);
    syncBookActionsLayout();
    if (books.length) applyShelfFilter({ center: false, syncHash: false });
  }

  /* ---- Categories sheet ---- */
  const catSheet = $("#cat-sheet");
  const catBackdrop = $("#cat-backdrop");
  let catSheetBookId = null, catSheetOpener = null, catEditId = null, catConfirmId = null;
  function catMsg(text) { const m = $("#cs-msg"); if (m) m.textContent = text || ""; }

  function renderCatSheetList(focusSel) {
    const list = $("#cs-list");
    if (!list) return;
    const cats = liveUserCats();
    const mine = new Set(bookUserCatIds(catSheetBookId));
    $("#cs-empty").hidden = cats.length > 0;
    list.innerHTML = cats.map((c) => {
      if (catEditId === c.id) {
        return `<li class="cs-row is-editing" data-id="${esc(c.id)}">
          <form class="cs-rename" data-id="${esc(c.id)}" novalidate>
            <label class="sr-only" for="cs-rename-input">Rename category ${esc(c.name)}</label>
            <input id="cs-rename-input" class="cs-input" type="text" maxlength="${USER_CAT_MAX}" value="${esc(c.name)}" autocomplete="off" enterkeyhint="done">
            <button type="submit" class="cs-mini primary">Save</button>
            <button type="button" class="cs-mini" data-act="cancel-edit">Cancel</button>
          </form></li>`;
      }
      if (catConfirmId === c.id) {
        return `<li class="cs-row is-confirm" data-id="${esc(c.id)}">
          <p class="cs-confirm-txt">Delete &#8220;${esc(c.name)}&#8221;? Your books stay on the shelf.</p>
          <button type="button" class="cs-mini danger" data-act="delete">Delete</button>
          <button type="button" class="cs-mini" data-act="cancel-confirm">Cancel</button></li>`;
      }
      const on = mine.has(c.id);
      return `<li class="cs-row" data-id="${esc(c.id)}">
        <button type="button" class="cs-toggle" role="checkbox" aria-checked="${on ? "true" : "false"}" data-act="toggle">
          <span class="cs-box" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg></span>
          <span class="cs-name">${esc(c.name)}</span>
        </button>
        <button type="button" class="cs-more" data-act="rename" aria-label="Rename category ${esc(c.name)}" title="Rename">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19.5 8.5a2.1 2.1 0 0 0-3-3L5 17v3z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="M14.5 7.5l3 3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
        </button>
        <button type="button" class="cs-more" data-act="ask-delete" aria-label="Delete category ${esc(c.name)}" title="Delete">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 4h4M6.5 7l1 13h9l1-13M10 11v5.5M14 11v5.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
        </button>
      </li>`;
    }).join("");
    if (focusSel) setTimeout(() => { const el = list.querySelector(focusSel); if (el) { el.focus({ preventScroll: true }); if (el.select) el.select(); } }, 30);
  }

  function openCatSheet(id, opener) {
    if (!catSheet) return;
    catSheetBookId = id; catSheetOpener = opener || null; catEditId = null; catConfirmId = null;
    const b = books.find((x) => x.id === id);
    $("#cs-book").textContent = b ? b.title : "";
    $("#cs-input").value = "";
    catMsg("");
    const cs = getComputedStyle(detail);
    for (const k of ["--bg", "--fg"]) { const v = cs.getPropertyValue(k).trim(); if (v) catSheet.style.setProperty(k, v); }
    renderCatSheetList();
    catBackdrop.hidden = false; catSheet.hidden = false;
    requestAnimationFrame(() => { catBackdrop.classList.add("show"); catSheet.classList.add("show"); });
    setTimeout(() => {
      const first = catSheet.querySelector(".cs-toggle") || $("#cs-input");
      first.focus({ preventScroll: true });
    }, 80);
  }
  function closeCatSheet() {
    if (!catSheet || catSheet.hidden) return;
    catBackdrop.classList.remove("show"); catSheet.classList.remove("show");
    const done = () => { catBackdrop.hidden = true; catSheet.hidden = true; };
    if (ratingReduceMotion()) done(); else setTimeout(done, 240);
    catSheet.style.bottom = "";
    const opener = catSheetOpener;
    if (opener && document.contains(opener)) opener.focus({ preventScroll: true });
    catSheetBookId = null; catSheetOpener = null; catEditId = null; catConfirmId = null;
  }

  if (catSheet) {
    const list = $("#cs-list");
    list.addEventListener("click", (e) => {
      const actEl = e.target.closest("[data-act]");
      if (!actEl || !catSheetBookId) return;
      const row = actEl.closest(".cs-row");
      const id = row?.dataset.id;
      const act = actEl.dataset.act;
      if (act === "toggle") {
        const on = actEl.getAttribute("aria-checked") !== "true";
        setBookInUserCat(catSheetBookId, id, on);
        actEl.setAttribute("aria-checked", on ? "true" : "false");
        haptic("tick");
        refreshUserCatViews();
      } else if (act === "rename") {
        catEditId = id; catConfirmId = null; catMsg("");
        renderCatSheetList(".cs-rename .cs-input");
      } else if (act === "cancel-edit") {
        catEditId = null;
        renderCatSheetList(`.cs-row[data-id="${CSS.escape(id)}"] [data-act="rename"]`);
      } else if (act === "ask-delete") {
        catConfirmId = id; catEditId = null; catMsg("");
        renderCatSheetList('.cs-row [data-act="delete"]');
      } else if (act === "cancel-confirm") {
        catConfirmId = null;
        renderCatSheetList(`.cs-row[data-id="${CSS.escape(id)}"] [data-act="ask-delete"]`);
      } else if (act === "delete") {
        const name = getUserCat(id)?.name || "";
        deleteUserCat(id);
        catConfirmId = null;
        renderCatSheetList(liveUserCats().length ? ".cs-toggle" : null);
        if (!liveUserCats().length) $("#cs-input").focus({ preventScroll: true });
        catMsg(name ? `Deleted \u201c${name}\u201d` : "");
        refreshUserCatViews();
      }
    });
    list.addEventListener("submit", (e) => {
      const f = e.target.closest(".cs-rename");
      if (!f) return;
      e.preventDefault();
      const id = f.dataset.id;
      const res = renameUserCat(id, f.querySelector(".cs-input").value);
      if (res === "empty") { catMsg("Enter a name"); return; }
      if (res === "dup") { catMsg("You already have a category with that name"); return; }
      catEditId = null;
      renderCatSheetList(`.cs-row[data-id="${CSS.escape(id)}"] [data-act="rename"]`);
      catMsg("Renamed");
      refreshUserCatViews();
    });
    $("#cs-new").addEventListener("submit", (e) => {
      e.preventDefault();
      if (!catSheetBookId) return;
      const input = $("#cs-input");
      const name = cleanCatName(input.value);
      if (!name) { catMsg("Enter a category name"); input.focus({ preventScroll: true }); return; }
      const r = createOrPickUserCat(name, catSheetBookId);
      input.value = "";
      catEditId = null; catConfirmId = null;
      renderCatSheetList();
      catMsg(r.existed ? `Added to \u201c${r.cat.name}\u201d` : `Created \u201c${r.cat.name}\u201d`);
      haptic("tick");
      refreshUserCatViews();
      input.focus({ preventScroll: true });
    });
    $("#cs-done").addEventListener("click", closeCatSheet);
    catBackdrop.addEventListener("click", closeCatSheet);
    // Keep the sheet above the iOS keyboard while a field in it has focus.
    const catVV = window.visualViewport;
    const syncCatKb = () => {
      if (!catVV || catSheet.hidden) return;
      const inField = catSheet.contains(document.activeElement) && document.activeElement.matches("input");
      const base = Math.min(window.innerHeight, document.documentElement.clientHeight || window.innerHeight);
      const raw = base - catVV.height - catVV.offsetTop;
      const kb = inField && Math.abs(catVV.scale - 1) < 0.01 && raw >= 80 && raw < base * 0.7 ? Math.round(raw) : 0;
      catSheet.style.bottom = kb ? kb + "px" : "";
    };
    catVV?.addEventListener("resize", syncCatKb);
    catVV?.addEventListener("scroll", syncCatKb);
    catSheet.addEventListener("focusin", syncCatKb);
    catSheet.addEventListener("focusout", () => setTimeout(syncCatKb, 50));
  }

  // v50: the action strip's hairline divider only makes sense while rating and categories share a line.
  function syncBookActionsLayout(root = document) {
    root.querySelectorAll(".book-actions").forEach((strip) => {
      const r = strip.querySelector(".rating"), c = strip.querySelector(".user-cats");
      if (!r || !c) return;
      const a = r.getBoundingClientRect(), b = c.getBoundingClientRect();
      strip.classList.toggle("is-stacked", b.top >= a.bottom - 2);
    });
  }
  let bookActionsRaf = 0;
  window.addEventListener("resize", () => {
    cancelAnimationFrame(bookActionsRaf);
    bookActionsRaf = requestAnimationFrame(() => syncBookActionsLayout());
  });

  function renderDetail(b, i, initialBranch = 0, initialLeaves = false) {
    if (dictationActive) stopDictation(true);
    const left = $("#pane-left");
    const right = $("#pane-right");
    const prog = getBookProgress(b.id);
    const canSpeak = "speechSynthesis" in window || typeof Audio !== "undefined";

    left.innerHTML = `
      <div class="left-head">
        <div class="cover-stage"><button type="button" class="cover3d" aria-label="Cover of ${esc(b.title)}. Show larger" aria-haspopup="dialog" aria-expanded="false" style="background-image:url('${esc(b.cover)}')"></button></div>
        <div class="meta">
          <span class="kind">${b.kind === "article" ? "Article" : b.kind === "essay" ? "Essay · booklet" : "Book"} · ${esc(String(b.year || ""))}</span>
          <h2 class="d-title" id="d-title">${esc(b.title)}</h2>
          ${b.subtitle ? `<p class="d-sub">${esc(b.subtitle)}</p>` : ""}
          <p class="d-author">${esc(b.author)}</p>
          ${b.publication ? `<p class="d-pub">${esc(b.publication)}</p>` : ""}
        </div>
      </div>
      <div class="book-actions" data-no-book-swipe>
        ${ratingMarkup(b)}
        ${userCatControlMarkup(b)}
      </div>
      <div class="trunk-card" id="trunk">
        <div class="card-head">
          <p class="label">${treeGlyph()} Trunk</p>
          ${canSpeak ? `<button class="pill-btn" id="speak-trunk" type="button" aria-pressed="false">${SPEAK_ICON}<span>Listen</span></button>` : ""}
        </div>
        <p class="trunk-text" data-edit="trunk">${esc(trunkText(b))}</p>
        ${b.trunkQuote ? `<blockquote class="quote">“${esc(b.trunkQuote.text)}”<cite>— ${esc(b.trunkQuote.by)}</cite></blockquote>` : ""}
        <p class="credit">${esc(b.coverCredit || "")}${b.link && !b.pdfLink ? ` · <a href="${esc(b.link)}" target="_blank" rel="noopener">${esc(b.linkLabel || "Read the original")}</a>` : ""}</p>
        ${b.pdfLink ? `<p class="credit credit-links">${b.pdfLink ? `<a href="${esc(b.pdfLink)}" target="_blank" rel="noopener">Full PDF (your Drive)</a>` : ""}${b.link ? `<span aria-hidden="true"> · </span><a href="${esc(b.link)}" target="_blank" rel="noopener">${esc(b.linkLabel || "Read the original")}</a>` : ""}</p>` : ""}
      </div>`;
    wireRating(left);
    wireUserCatControl(left);
    syncBookActionsLayout(left);
    requestAnimationFrame(() => syncBookActionsLayout(left));

    right.innerHTML = `
      <div class="toc-head">
        <div class="toc-head-copy">
          <p class="label">Branches and leaves</p>
          <p class="toc-sub">Branches &amp; leaves — tap a branch to open it</p>
        </div>
        <div class="toc-head-actions">
          ${canSpeak ? `<button class="pill-btn" id="speak-book" type="button" aria-pressed="false">${SPEAK_ICON}<span>Listen to book</span></button>` : ""}
          ${canSpeak ? `<button class="pill-btn ghost" id="speech-settings-btn" type="button" aria-expanded="false" aria-controls="speech-settings">Voice</button>` : ""}
        </div>
      </div>
      ${canSpeak ? `
      <div class="speech-settings" id="speech-settings" hidden>
        <div class="speech-voice-row" id="speech-voice-row">
          <label class="speech-field">Voice
            <select id="speech-voice" aria-label="Narration voice"></select>
          </label>
          <button type="button" class="pill-btn ghost speech-preview-btn" id="speech-voice-preview">Preview</button>
        </div>
        <p class="speech-premium-hint" id="speech-premium-hint" hidden>On-device Premium voices are optional. Download one in Settings, Accessibility, Spoken Content (Read &amp; Speak on newer iOS), Voices, English — or keep Rowan.</p>
        <label class="speech-field">Speed
          <input id="speech-rate" type="range" min="0.75" max="1.35" step="0.05" value="1" aria-label="Narration speed" />
          <span id="speech-rate-val">1.0×</span>
        </label>
        <div class="speech-offline-row">
          <button type="button" class="pill-btn ghost" id="save-audio-btn" hidden>Save for offline</button>
          <span class="speech-offline-status" id="save-audio-status" hidden></span>
        </div>
        <p class="speech-silent-hint">On iPhone, the Ring/Silent switch can mute spoken audio.</p>
      </div>` : ""}
      <ol class="toc-list" id="toc-list" aria-label="Table of contents">
        ${b.branches.map((br, k) => {
          const seen = (prog.branches || []).includes(k);
          const n = (br.leaves || []).length;
          const gist = esc(br.short || leafGist(br.text));
          return `<li class="toc-item" id="toc-item-${k}" data-k="${k}">
            <div class="toc-row">
              <button class="toc-toggle" type="button" id="tab-${k}" aria-expanded="false" aria-controls="toc-panel-${k}" data-k="${k}">
                <span class="toc-num">${k + 1}</span>
                <span class="toc-copy">
                  <span class="toc-title">${esc(br.title)}</span>
                  <span class="toc-gist">${gist}</span>
                </span>
                ${seen ? '<span class="seen-dot" aria-hidden="true"></span>' : ""}
                <span class="toc-chevron" aria-hidden="true"></span>
              </button>
              ${canSpeak ? `<button class="toc-listen pill-btn" type="button" data-speak-k="${k}" aria-label="Listen to branch ${k + 1}">${SPEAK_ICON}</button>` : ""}
            </div>
            <div class="toc-panel" id="toc-panel-${k}" role="region" aria-labelledby="tab-${k}" hidden>
              <p class="toc-detail" data-edit="branch" data-k="${k}">${esc(branchText(b, k))}</p>
              ${n ? `<p class="label leaves-label">${LEAF_ICON}<span>Leaves · ${n}</span></p>
                <ul class="leaves" id="leaves-${k}">
                  ${br.leaves.map((l, j) => {
                    const full = leafText(b, k, j);
                    const short = leafGist(full);
                    const needsExpand = full.trim().length > short.trim().length;
                    return `<li class="leaf-item" data-leaf="${j}" style="--i:${j}">
                      ${LEAF_ICON}
                      <button type="button" class="leaf-btn" data-leaf="${j}" aria-expanded="${needsExpand ? "false" : "true"}">
                        <span class="leaf-short">${esc(short)}</span>
                        ${needsExpand ? `<span class="leaf-full" hidden>${esc(full)}</span>` : ""}
                      </button>
                    </li>`;
                  }).join("")}
                </ul>` : ""}
            </div>
          </li>`;
        }).join("")}
      </ol>
      <div class="notes">
        <div class="note" id="recall-note-card">
          <p class="label">Recall check</p>
          <p>${esc(b.recall)}</p>
          <div class="recall-box" data-no-book-swipe>
            <div class="recall-field">
              <textarea class="recall-input" id="recall-input" aria-label="Your recall answer" placeholder="Jot your answer from memory (saved locally)…">${esc(prog.recall || "")}</textarea>
              <button type="button" class="recall-mic" id="recall-mic" aria-label="Dictate your answer" aria-pressed="false" title="Dictate" hidden>
                <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3" fill="none" stroke="currentColor" stroke-width="2"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3M9 21h6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
              </button>
            </div>
            <span class="recall-status" id="recall-status">${prog.recall && prog.recall.trim() ? "Saved on this device" : ""}</span>
          </div>
        </div>
        <div class="note"><p class="label">Critique</p><p>${esc(b.critique)}</p></div>
        ${b.verdict ? `<div class="note wide"><p class="label">Read it or skip it?</p><p>${esc(b.verdict)}</p></div>` : ""}
      </div>`;

    // Tap the cover: a larger cover over a scrim (motion.js); tap it, the scrim or Escape to return.
    $(".cover3d", left)?.addEventListener("click", (e) => {
      e.preventDefault();
      const tbm = window.TreeBookMotion;
      if (tbm?.zoomCover) tbm.zoomCover({ coverEl: e.currentTarget, book: b });
    });
    $("#speak-trunk", left)?.addEventListener("click", (e) => {
      e.preventDefault();
      toggleSpeakSection(b, -1);
    });
    $("#speak-book", right)?.addEventListener("click", (e) => {
      e.preventDefault();
      toggleSpeakSection(b, "book");
    });
    wireSpeechSettings(right);
    void loadAudioManifest().then(() => {
      if (wantsRowan()) prefetchBookAudio(b.id);
      updateSaveAudioButton(b.id);
    });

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

    $$(".toc-toggle", right).forEach((btn) => {
      const k = +btn.dataset.k;
      btn.addEventListener("click", () => {
        haptic("tick");
        const open = btn.getAttribute("aria-expanded") === "true";
        if (open && activeBranch === k) {
          selectBranch(b, k, false, false, true);
        } else {
          selectBranch(b, k, true, false, true);
        }
      });
      attachLongPress(btn, () => branchContextPayload(b, k));
    });

    $$(".toc-listen", right).forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        toggleSpeakSection(b, +btn.dataset.speakK);
      });
    });

    $$(".leaf-btn", right).forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const full = $(".leaf-full", btn);
        if (!full) return;
        const open = btn.getAttribute("aria-expanded") === "true";
        btn.setAttribute("aria-expanded", String(!open));
        full.hidden = open;
        $(".leaf-short", btn).hidden = !open;
      });
    });

    $$(".leaf-item", right).forEach((li) => {
      const j = +li.dataset.leaf;
      const k = +li.closest(".toc-item")?.dataset.k;
      if (Number.isFinite(k)) attachLongPress(li, () => leafContextPayload(b, k, j));
    });

    // Deep-link: expand target branch (or none). initialLeaves true => expand.
    const expand = Boolean(initialLeaves) || initialBranch > 0 || Boolean(location.hash.match(/\/branch-\d+/));
    selectBranch(b, initialBranch, expand, true, false);
    applyEditModeToDOM(b);
    wireRecallMic();
    if (expand) {
      requestAnimationFrame(() => {
        $("#toc-item-" + initialBranch)?.scrollIntoView({ block: "start", behavior: reduceMotion ? "auto" : "smooth" });
      });
    }
  }

  function selectBranch(b, k, showLeaves, silent, withTransition = false) {
    const updateDOM = () => {
      const br = b.branches[k];
      if (!br) return;
      activeBranch = k;
      leavesOpen = Boolean(showLeaves);

      $$(".toc-item").forEach((item) => {
        const idx = +item.dataset.k;
        const open = leavesOpen && idx === k;
        item.classList.toggle("is-open", open);
        item.classList.toggle("is-active", idx === k);
        const toggle = $(".toc-toggle", item);
        const panel = $(".toc-panel", item);
        if (toggle) toggle.setAttribute("aria-expanded", String(open));
        if (panel) {
          panel.hidden = editMode ? false : !open;
        }
      });

      if (leavesOpen) markBranchSeen(b.id, k, true);
      else markBranchSeen(b.id, k, false);
      syncSpeechButtons();

      // Highlight currently spoken branch
      $$(".toc-item").forEach((item) => {
        item.classList.toggle("is-speaking", speechActive && speechSectionIdx === +item.dataset.k);
      });
      $("#trunk")?.classList.toggle("is-speaking", speechActive && speechSectionIdx === -1);

      if (!silent) {
        if (leavesOpen) {
          history.replaceState({ book: b.id, branch: k + 1 }, "", `#/${b.id}/branch-${k + 1}`);
        } else {
          history.replaceState({ book: b.id }, "", `#/${b.id}`);
        }
      }

      if (!silent && leavesOpen) {
        const item = $("#toc-item-" + k);
        item?.scrollIntoView({ block: "nearest", behavior: reduceMotion ? "auto" : "smooth" });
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
    selectBranch(b, k, on, false, true);
  }

  // v36: a small, simple light bulb for the Trunk label (the old glyph read as a map pin)
  const treeGlyph = () =>
    '<svg class="trunk-bulb" width="14" height="14" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 2a7 7 0 0 0-4.2 12.6c.7.5 1.2 1.3 1.2 2.2V18h6v-1.2c0-.9.5-1.7 1.2-2.2A7 7 0 0 0 12 2z"/><rect x="9" y="19.2" width="6" height="1.6" rx=".8" fill="currentColor"/><rect x="10" y="21.6" width="4" height="1.4" rx=".7" fill="currentColor"/></svg>';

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
      if (e.target?.closest?.("#ctx-backdrop:not([hidden]), .toast:not([hidden]), .speech-bar, .leaves-grabber, .tbm-zoom")) return;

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
      startedNoBookSwipe = Boolean(e.target?.closest?.("[data-no-book-swipe], textarea, input, [contenteditable]"));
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
      title: `${b.title} · Book Bonsai`,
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
  /*
   * iOS Home Screen PWA notes (root cause of broken Read trunk):
   * Safari often swallows an utterance when cancel() runs in the same turn
   * immediately before speak(). First start must call speak() synchronously
   * inside the tap handler with no await, keep a live utterance reference,
   * chunk long text, and wait for voiceschanged before picking a voice.
   */
  let speechQueue = [];
  let speechChunkQueue = [];
  let speechChunkPos = 0;
  let speechSectionIdx = -2; // -1 = trunk, 0..N-1 = branch, "book" playthrough uses section idxs
  let speechQueuePos = 0;
  let speechActive = false;
  let speechPaused = false;
  let speechToken = 0;
  let speechUtterance = null; // retain against GC
  let speechBookRef = null;
  let speechAudioEl = null;
  let speechMode = "synth"; // synth | audio
  let speechStartedAt = 0;
  let speechSilentHintTimer = 0;
  let speechVoices = [];
  let speechSettingsWired = false;

  const SPEECH_VOICE_KEY = "treebook.speechVoice";
  const SPEECH_RATE_KEY = "treebook.speechRate";
  const ROWAN_VOICE = "rowan";
  const AUDIO_CACHE_NAME = "tree-audio";
  const AUDIO_ORDINALS = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth", "eleventh", "twelfth"];
  const PAUSE_SVG = '<path d="M9 6v12M15 6v12" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/>';
  const PLAY_SVG = '<path d="M8 6l10 6-10 6V6z" fill="currentColor"/>';

  let audioManifest = null;
  let audioManifestPromise = null;
  let speechBlobUrl = "";

  function getSpeechRate() {
    const n = parseFloat(localStorage.getItem(SPEECH_RATE_KEY) || "1");
    return Number.isFinite(n) ? Math.min(1.35, Math.max(0.75, n)) : 1;
  }

  function wantsRowan() {
    const saved = localStorage.getItem(SPEECH_VOICE_KEY);
    return !saved || saved === ROWAN_VOICE;
  }

  function isPremiumVoice(v) {
    if (!v) return false;
    const uri = String(v.voiceURI || "");
    const name = String(v.name || "");
    return /\.premium\./i.test(uri) || /\(\s*premium\s*\)/i.test(name);
  }

  function accentFromLang(lang) {
    const m = String(lang || "").match(/en[-_]([a-z]{2})/i);
    return m ? m[1].toUpperCase() : "EN";
  }

  function formatVoiceLabel(v) {
    const name = String(v.name || "Voice")
      .replace(/\s*\(\s*premium\s*\)\s*/ig, " ")
      .replace(/\s+/g, " ")
      .trim();
    return `${name}, ${accentFromLang(v.lang)}`;
  }

  function refreshSpeechVoices() {
    if (!("speechSynthesis" in window)) return [];
    try {
      speechVoices = speechSynthesis.getVoices() || [];
    } catch {
      speechVoices = [];
    }
    return speechVoices;
  }

  function getPremiumVoices() {
    return refreshSpeechVoices().filter(
      (v) => isPremiumVoice(v) && String(v.lang || "").toLowerCase().startsWith("en")
    );
  }

  /** Premium on-device voice for synth fallback / explicit Premium pick. */
  function pickSpeechVoice() {
    const premium = getPremiumVoices();
    if (!premium.length) return null;
    const saved = localStorage.getItem(SPEECH_VOICE_KEY);
    if (saved && saved !== ROWAN_VOICE) {
      const hit = premium.find((v) => v.voiceURI === saved || v.name === saved);
      if (hit) return hit;
    }
    return premium[0] || null;
  }

  if ("speechSynthesis" in window) {
    refreshSpeechVoices();
    const onVoicesChanged = () => {
      refreshSpeechVoices();
      populateSpeechVoiceSelect();
    };
    try {
      speechSynthesis.addEventListener("voiceschanged", onVoicesChanged);
    } catch {}
    speechSynthesis.onvoiceschanged = onVoicesChanged;
  }

  async function loadAudioManifest() {
    if (audioManifest) return audioManifest;
    if (audioManifestPromise) return audioManifestPromise;
    audioManifestPromise = (async () => {
      try {
        const res = await fetch("audio/manifest.json", { cache: "no-cache" });
        if (!res.ok) throw new Error("manifest missing");
        audioManifest = await res.json();
        await pruneAudioCache(audioManifest);
      } catch {
        audioManifest = { books: {} };
      }
      return audioManifest;
    })();
    return audioManifestPromise;
  }

  function bookAudioSegments(bookId) {
    return (audioManifest?.books && audioManifest.books[bookId]) || [];
  }

  function bookHasRowanAudio(b) {
    return Boolean(b && bookAudioSegments(b.id).length);
  }

  function rowanFile(bookId, segmentId) {
    const hit = bookAudioSegments(bookId).find((s) => s.segment === segmentId);
    return hit?.file || "";
  }

  async function pruneAudioCache(manifest) {
    if (!("caches" in window)) return;
    const keep = new Set();
    for (const segs of Object.values(manifest?.books || {})) {
      for (const s of segs) {
        try { keep.add(new URL(s.file, location.href).href); } catch {}
      }
    }
    try {
      const cache = await caches.open(AUDIO_CACHE_NAME);
      const keys = await cache.keys();
      await Promise.all(
        keys.map(async (req) => {
          if (!keep.has(req.url)) await cache.delete(req);
        })
      );
    } catch {}
  }

  /** Fetch the whole MP3 (never Range), store in tree-audio, return a blob URL. */
  async function getOrFetchAudioBlob(relPath) {
    if (!relPath) throw new Error("missing audio path");
    const abs = new URL(relPath, location.href).href;
    const cache = await caches.open(AUDIO_CACHE_NAME);
    let res = await cache.match(abs);
    if (!res) {
      // Full-file GET — no Range header — so iOS never needs 206 from Cache Storage.
      res = await fetch(abs, {
        method: "GET",
        headers: { Accept: "audio/mpeg" },
        cache: "no-store"
      });
      if (!res.ok) throw new Error(`audio ${res.status}`);
      await cache.put(abs, res.clone());
    }
    const blob = await res.blob();
    if (!blob || blob.size < 32) throw new Error("empty audio");
    return URL.createObjectURL(blob);
  }

  async function prefetchBookAudio(bookId) {
    const segs = bookAudioSegments(bookId);
    if (!segs.length || !("caches" in window)) return;
    await Promise.allSettled(
      segs.map(async (s) => {
        const abs = new URL(s.file, location.href).href;
        const cache = await caches.open(AUDIO_CACHE_NAME);
        if (await cache.match(abs)) return;
        const res = await fetch(abs, {
          method: "GET",
          headers: { Accept: "audio/mpeg" },
          cache: "no-store"
        });
        if (res.ok) await cache.put(abs, res.clone());
      })
    );
  }

  async function bookAudioCachedCount(bookId) {
    const segs = bookAudioSegments(bookId);
    if (!segs.length || !("caches" in window)) return { have: 0, total: 0 };
    const cache = await caches.open(AUDIO_CACHE_NAME);
    let have = 0;
    for (const s of segs) {
      const abs = new URL(s.file, location.href).href;
      if (await cache.match(abs)) have += 1;
    }
    return { have, total: segs.length };
  }

  async function formatAudioStorageHint() {
    try {
      if (!navigator.storage?.estimate) return "";
      const est = await navigator.storage.estimate();
      const used = est.usage || 0;
      const mb = used / (1024 * 1024);
      return mb >= 10 ? `${mb.toFixed(0)} MB used on this device` : `${mb.toFixed(1)} MB used on this device`;
    } catch {
      return "";
    }
  }

  async function updateSaveAudioButton(bookId) {
    const btn = $("#save-audio-btn");
    const status = $("#save-audio-status");
    if (!btn) return;
    const segs = bookAudioSegments(bookId);
    if (!segs.length) {
      btn.hidden = true;
      if (status) status.hidden = true;
      return;
    }
    btn.hidden = false;
    const { have, total } = await bookAudioCachedCount(bookId);
    const saved = total > 0 && have >= total;
    btn.disabled = saved;
    btn.setAttribute("aria-pressed", String(saved));
    btn.textContent = saved ? "Saved offline" : "Save for offline";
    if (status) {
      const hint = await formatAudioStorageHint();
      status.hidden = false;
      status.textContent = saved
        ? `All ${total} clips on this device${hint ? ` · ${hint}` : ""}`
        : `${have}/${total} clips cached${hint ? ` · ${hint}` : ""}`;
    }
  }

  async function saveBookAudioOffline(bookId) {
    const btn = $("#save-audio-btn");
    const status = $("#save-audio-status");
    if (btn) {
      btn.disabled = true;
      btn.textContent = "Saving…";
    }
    try {
      await loadAudioManifest();
      await prefetchBookAudio(bookId);
      await updateSaveAudioButton(bookId);
      showToast("Book audio saved for offline");
    } catch {
      if (btn) {
        btn.disabled = false;
        btn.textContent = "Save for offline";
      }
      if (status) {
        status.hidden = false;
        status.textContent = "Couldn't save audio. Try again online.";
      }
      showToast("Couldn't save audio offline");
    }
  }

  function chunkTextForSpeech(text) {
    const cleaned = String(text || "").replace(/\s+/g, " ").trim();
    if (!cleaned) return [];
    const parts = cleaned.match(/[^.!?]+[.!?]+|[^.!?]+$/g) || [cleaned];
    const chunks = [];
    let buf = "";
    for (const part of parts) {
      const sentence = part.trim();
      if (!sentence) continue;
      if ((buf + " " + sentence).trim().length > 220) {
        if (buf) chunks.push(buf.trim());
        if (sentence.length > 220) {
          let rest = sentence;
          while (rest.length > 220) {
            let cut = rest.lastIndexOf(" ", 220);
            if (cut < 80) cut = 220;
            chunks.push(rest.slice(0, cut).trim());
            rest = rest.slice(cut).trim();
          }
          buf = rest;
        } else {
          buf = sentence;
        }
      } else {
        buf = (buf + " " + sentence).trim();
      }
    }
    if (buf) chunks.push(buf.trim());
    return chunks.length ? chunks : [cleaned];
  }

  function sectionAudioUrl(b, idx) {
    if (!b) return "";
    if (idx === -1) {
      return b.audioTrunk || b.audio?.trunk || b.trunkAudio || "";
    }
    const br = b.branches?.[idx];
    if (!br) return "";
    if (br.audio) return br.audio;
    if (Array.isArray(b.audio?.branches)) return b.audio.branches[idx] || "";
    return "";
  }

  function spokenTrunkText(b) {
    let text = `The trunk. ${b.title}, by ${b.author}. ${trunkText(b) || ""}`;
    if (b.trunkQuote?.text) {
      text += b.trunkQuote.by
        ? ` ${b.trunkQuote.by} said: ${b.trunkQuote.text}`
        : ` ${b.trunkQuote.text}`;
    }
    return text.replace(/\s+/g, " ").trim();
  }

  function spokenBranchText(br, k, b = null) {
    const ord = AUDIO_ORDINALS[k] || `${k + 1}th`;
    return `The ${ord} branch. ${br.title}. ${(b ? branchText(b, k) : br.text) || ""}`.replace(/\s+/g, " ").trim();
  }

  function spokenLeavesText(br, b = null, k = -1) {
    const leaves = (br.leaves || []).map((l, j) => String((b && k >= 0 ? leafText(b, k, j) : l) || "").trim()).filter(Boolean);
    if (!leaves.length) return "";
    return `The leaves. ${leaves.join(" ")}`.replace(/\s+/g, " ").trim();
  }

  function buildSectionsForBook(b, onlyIdx = null) {
    const useRowan = wantsRowan();
    const mkTrunk = () => ({
      idx: -1,
      kind: "trunk",
      title: `The trunk · ${b.title}`,
      text: spokenTrunkText(b),
      audio: useRowan ? (rowanFile(b.id, "trunk") || sectionAudioUrl(b, -1)) : ""
    });
    const mkBranch = (br, k) => ({
      idx: k,
      kind: "branch",
      title: `The ${AUDIO_ORDINALS[k] || `${k + 1}th`} branch: ${br.short || br.title}`,
      text: spokenBranchText(br, k, b),
      audio: useRowan ? (rowanFile(b.id, `branch-${k}`) || sectionAudioUrl(b, k)) : ""
    });
    const mkLeaves = (br, k) => {
      const text = spokenLeavesText(br, b, k);
      if (!text) return null;
      return {
        idx: k,
        kind: "leaves",
        title: `Leaves · branch ${k + 1}`,
        text,
        audio: useRowan ? rowanFile(b.id, `leaves-${k}`) : ""
      };
    };

    if (onlyIdx === -1) return [mkTrunk()];
    if (typeof onlyIdx === "number" && onlyIdx >= 0) {
      const br = b.branches[onlyIdx];
      const list = [mkBranch(br, onlyIdx)];
      const leaves = mkLeaves(br, onlyIdx);
      if (leaves) list.push(leaves);
      return list;
    }
    const list = [mkTrunk()];
    b.branches.forEach((br, k) => {
      list.push(mkBranch(br, k));
      const leaves = mkLeaves(br, k);
      if (leaves) list.push(leaves);
    });
    return list;
  }

  function configureAudioAndMediaSession(b, sectionTitle) {
    try {
      if (navigator.audioSession) navigator.audioSession.type = "playback";
    } catch {}
    if (!("mediaSession" in navigator) || typeof MediaMetadata === "undefined") return;
    try {
      const coverUrl = new URL(b.cover, location.href).href;
      const iconUrl = new URL("icons/icon-512.png", location.href).href;
      const coverType = b.cover.endsWith(".svg") ? "image/svg+xml" : "image/jpeg";
      navigator.mediaSession.metadata = new MediaMetadata({
        title: sectionTitle,
        artist: b.author,
        album: `${b.title} · Book Bonsai`,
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

  function populateSpeechVoiceSelect() {
    const sel = $("#speech-voice");
    const row = $("#speech-voice-row");
    const hint = $("#speech-premium-hint");
    const previewBtn = $("#speech-voice-preview");
    if (!sel) return;

    const premium = getPremiumVoices();
    const saved = localStorage.getItem(SPEECH_VOICE_KEY) || ROWAN_VOICE;

    if (row) row.hidden = false;
    if (previewBtn) previewBtn.hidden = false;

    const options = [`<option value="${ROWAN_VOICE}">Rowan (recommended)</option>`];
    premium
      .slice()
      .sort((a, b) => formatVoiceLabel(a).localeCompare(formatVoiceLabel(b), undefined, { sensitivity: "base" }))
      .forEach((v) => {
        options.push(`<option value="${esc(v.voiceURI)}">${esc(formatVoiceLabel(v))}</option>`);
      });
    sel.innerHTML = options.join("");

    if (saved === ROWAN_VOICE || !saved) {
      sel.value = ROWAN_VOICE;
      if (saved !== ROWAN_VOICE) localStorage.setItem(SPEECH_VOICE_KEY, ROWAN_VOICE);
    } else if ([...sel.options].some((o) => o.value === saved)) {
      sel.value = saved;
    } else {
      sel.value = ROWAN_VOICE;
      localStorage.setItem(SPEECH_VOICE_KEY, ROWAN_VOICE);
    }

    if (hint) {
      // Premium download hint only when no Premium voices and Rowan is the only choice.
      hint.hidden = premium.length > 0;
    }
  }

  function previewSpeechVoice() {
    if (wantsRowan()) {
      void (async () => {
        try {
          if (speechActive) stopSpeech();
          const blobUrl = await getOrFetchAudioBlob("explainer/narration.mp3");
          const audio = new Audio(blobUrl);
          speechAudioEl = audio;
          speechBlobUrl = blobUrl;
          audio.playbackRate = getSpeechRate();
          audio.onended = () => {
            clearSpeechAudio();
          };
          await audio.play();
        } catch {
          showToast("Rowan preview unavailable");
        }
      })();
      return;
    }
    if (!("speechSynthesis" in window)) return;
    const voice = pickSpeechVoice();
    const utter = new SpeechSynthesisUtterance(
      "Book Bonsai. Prune every book to its true form."
    );
    if (voice) {
      utter.voice = voice;
      utter.lang = voice.lang || "en-US";
    } else {
      utter.lang = "en-US";
    }
    utter.rate = getSpeechRate();
    utter.pitch = 1;
    let busy = false;
    try { busy = speechSynthesis.speaking || speechSynthesis.pending; } catch {}
    if (busy || speechActive) {
      try { speechSynthesis.cancel(); } catch {}
      speechActive = false;
      speechPaused = false;
      speechUtterance = null;
      syncSpeechButtons();
    }
    try {
      speechSynthesis.speak(utter);
    } catch {
      showToast("Voice preview unavailable");
    }
  }

  function wireSpeechSettings(root = document) {
    const panel = $("#speech-settings", root);
    const btn = $("#speech-settings-btn", root);
    if (!panel || !btn) return;
    populateSpeechVoiceSelect();
    const rate = $("#speech-rate", panel);
    const rateVal = $("#speech-rate-val", panel);
    const cur = getSpeechRate();
    if (rate) rate.value = String(cur);
    if (rateVal) rateVal.textContent = `${cur.toFixed(2).replace(/0$/, "")}×`.replace("1.00", "1.0");
    if (!btn.dataset.wired) {
      btn.dataset.wired = "1";
      btn.addEventListener("click", () => {
        refreshSpeechVoices();
        populateSpeechVoiceSelect();
        const open = panel.hidden;
        panel.hidden = !open;
        btn.setAttribute("aria-expanded", String(open));
      });
    }
    const voiceSel = $("#speech-voice", panel);
    if (voiceSel && !voiceSel.dataset.wired) {
      voiceSel.dataset.wired = "1";
      voiceSel.addEventListener("change", () => {
        localStorage.setItem(SPEECH_VOICE_KEY, voiceSel.value);
        const book = speechBookRef || (openIdx >= 0 ? books[openIdx] : null);
        if (book && wantsRowan()) prefetchBookAudio(book.id);
        updateSaveAudioButton(book?.id);
      });
    }
    const previewBtn = $("#speech-voice-preview", panel);
    if (previewBtn && !previewBtn.dataset.wired) {
      previewBtn.dataset.wired = "1";
      previewBtn.addEventListener("click", previewSpeechVoice);
    }
    if (rate && !rate.dataset.wired) {
      rate.dataset.wired = "1";
      rate.addEventListener("input", () => {
        const v = parseFloat(rate.value) || 1;
        localStorage.setItem(SPEECH_RATE_KEY, String(v));
        if (rateVal) rateVal.textContent = `${v.toFixed(2).replace(/\.?0+$/, "")}×`.replace(/^1×$/, "1.0×");
        if (speechUtterance && speechActive) speechUtterance.rate = v;
        if (speechAudioEl && speechActive) {
          try { speechAudioEl.playbackRate = v; } catch {}
        }
      });
    }
    const saveBtn = $("#save-audio-btn", panel);
    if (saveBtn && !saveBtn.dataset.wired) {
      saveBtn.dataset.wired = "1";
      saveBtn.addEventListener("click", () => {
        const book = openIdx >= 0 ? books[openIdx] : null;
        if (book) saveBookAudioOffline(book.id);
      });
    }
  }

  function syncSpeechButtons() {
    const trunkBtn = $("#speak-trunk");
    if (trunkBtn) {
      const on = speechActive && speechSectionIdx === -1;
      trunkBtn.setAttribute("aria-pressed", String(on));
      const sp = trunkBtn.querySelector("span");
      if (sp) sp.textContent = on ? (speechPaused ? "Paused" : "Stop") : "Listen";
    }
    const bookBtn = $("#speak-book");
    if (bookBtn) {
      const on = speechActive && speechQueue.length > 1;
      bookBtn.setAttribute("aria-pressed", String(on && speechSectionIdx !== -99));
      const sp = bookBtn.querySelector("span");
      if (sp) sp.textContent = on ? (speechPaused ? "Paused" : "Stop book") : "Listen to book";
    }
    $$(".toc-listen").forEach((btn) => {
      const k = +btn.dataset.speakK;
      const on = speechActive && speechSectionIdx === k;
      btn.setAttribute("aria-pressed", String(on));
      btn.classList.toggle("is-on", on);
    });
    $$(".toc-item").forEach((item) => {
      item.classList.toggle("is-speaking", speechActive && speechSectionIdx === +item.dataset.k);
    });
    $("#trunk")?.classList.toggle("is-speaking", speechActive && speechSectionIdx === -1);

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

  function clearSpeechAudio() {
    if (speechAudioEl) {
      try {
        speechAudioEl.onended = null;
        speechAudioEl.onerror = null;
        speechAudioEl.pause();
        speechAudioEl.removeAttribute("src");
        speechAudioEl.load();
      } catch {}
      speechAudioEl = null;
    }
    if (speechBlobUrl) {
      try { URL.revokeObjectURL(speechBlobUrl); } catch {}
      speechBlobUrl = "";
    }
  }

  function scheduleSilentHint() {
    clearTimeout(speechSilentHintTimer);
    speechSilentHintTimer = setTimeout(() => {
      if (!speechActive || speechPaused) return;
      if (speechMode === "synth" && "speechSynthesis" in window) {
        // Still "speaking" with no reliable output meter — remind about Silent switch on iOS.
        if (isIOS()) {
          showToast("No sound? Check the iPhone Silent switch");
        }
      }
    }, 4500);
  }

  function speakNextChunk(myToken) {
    if (myToken !== speechToken) return;
    if (speechChunkPos >= speechChunkQueue.length) {
      // advance section
      if (speechQueuePos + 1 < speechQueue.length) {
        beginSectionAt(speechBookRef, speechQueuePos + 1, { fromGesture: false });
      } else {
        stopSpeech();
      }
      return;
    }
    const text = speechChunkQueue[speechChunkPos];
    const utter = new SpeechSynthesisUtterance(text);
    speechUtterance = utter;
    const voice = pickSpeechVoice();
    if (voice) {
      utter.voice = voice;
      utter.lang = voice.lang || "en-US";
    } else {
      utter.lang = "en-US";
    }
    utter.rate = getSpeechRate();
    utter.pitch = 1;
    utter.onend = () => {
      if (myToken !== speechToken) return;
      speechChunkPos += 1;
      speakNextChunk(myToken);
    };
    utter.onerror = (ev) => {
      if (myToken !== speechToken) return;
      const err = ev?.error || "";
      if (err === "interrupted" || err === "canceled") return;
      stopSpeech();
      showToast("Voice narration unavailable on this device");
    };
    try {
      speechSynthesis.speak(utter);
    } catch {
      stopSpeech();
    }
  }

  function beginSectionAt(b, pos, { fromGesture = false } = {}) {
    if (!b || pos < 0 || pos >= speechQueue.length) {
      stopSpeech();
      return;
    }
    speechBookRef = b;
    speechQueuePos = pos;
    const item = speechQueue[pos];
    speechSectionIdx = item.idx;
    speechActive = true;
    speechPaused = false;
    speechStartedAt = performance.now();
    const myToken = ++speechToken;

    // Start audio FIRST while still inside the user-gesture stack (iOS unlock).
    clearSpeechAudio();
    if (item.audio && wantsRowan()) {
      speechMode = "audio";
      const audio = new Audio();
      speechAudioEl = audio;
      audio.preload = "auto";
      audio.playbackRate = getSpeechRate();
      audio.onended = () => {
        if (myToken !== speechToken) return;
        if (speechQueuePos + 1 < speechQueue.length) beginSectionAt(b, speechQueuePos + 1, { fromGesture: false });
        else stopSpeech();
      };
      audio.onerror = () => {
        if (myToken !== speechToken) return;
        speechMode = "synth";
        startSynthSection(item, myToken, false);
      };
      // Full file → Cache Storage → blob URL (avoids iOS Range/206 on <audio src>).
      void (async () => {
        try {
          const blobUrl = await getOrFetchAudioBlob(item.audio);
          if (myToken !== speechToken) {
            try { URL.revokeObjectURL(blobUrl); } catch {}
            return;
          }
          speechBlobUrl = blobUrl;
          audio.src = blobUrl;
          await audio.play();
        } catch {
          if (myToken !== speechToken) return;
          speechMode = "synth";
          startSynthSection(item, myToken, false);
        }
      })();
    } else {
      speechMode = "synth";
      startSynthSection(item, myToken, fromGesture);
    }

    // UI updates after speak()/play() so they cannot delay the unlock.
    $("#speech-label").textContent = item.title;
    configureAudioAndMediaSession(b, item.title);
    syncSpeechButtons();
    requestWakeLock().catch(() => {});
    scheduleSilentHint();
    requestAnimationFrame(() => {
      if (item.idx >= 0) {
        selectBranch(b, item.idx, true, false, false);
        $("#toc-item-" + item.idx)?.scrollIntoView({ block: "nearest", behavior: reduceMotion ? "auto" : "smooth" });
      } else if (item.idx === -1) {
        $("#trunk")?.scrollIntoView({ block: "nearest", behavior: reduceMotion ? "auto" : "smooth" });
      }
      syncSpeechButtons();
    });
  }

  function startSynthSection(item, myToken, fromGesture) {
    if (!("speechSynthesis" in window)) {
      showToast("Speech synthesis not supported on this browser");
      stopSpeech();
      return;
    }
    speechChunkQueue = chunkTextForSpeech(item.text);
    speechChunkPos = 0;
    // Critical iOS fix: do NOT cancel() immediately before the first speak() from a tap.
    // Only cancel when replacing an already-running utterance after the gesture turn.
    const alreadySpeaking = (() => {
      try { return speechSynthesis.speaking || speechSynthesis.pending; } catch { return false; }
    })();
    if (alreadySpeaking && !fromGesture) {
      try { speechSynthesis.cancel(); } catch {}
      // After cancel, WebKit needs the next speak in a fresh task — gesture no longer required.
      setTimeout(() => {
        if (myToken !== speechToken) return;
        speakNextChunk(myToken);
      }, 40);
      return;
    }
    if (alreadySpeaking && fromGesture) {
      // Stop previous without nuking the new speak in the same sync turn: pause then resume path
      try { speechSynthesis.cancel(); } catch {}
    }
    speakNextChunk(myToken);
  }

  function toggleSpeakSection(b, sectionIdx) {
    const wantsBook = sectionIdx === "book";

    // Same control pressed again → stop
    if (speechActive) {
      if (wantsBook && speechQueue.length > 1) {
        stopSpeech();
        return;
      }
      if (!wantsBook && speechSectionIdx === sectionIdx) {
        stopSpeech();
        return;
      }
    }

    const hasRowan = wantsRowan() && bookHasRowanAudio(b);
    if (!("speechSynthesis" in window) && !hasRowan && !sectionAudioUrl(b, wantsBook ? -1 : sectionIdx)) {
      showToast("Speech synthesis not supported on this browser");
      return;
    }

    // Warm voices synchronously during the gesture (iOS unlock path)
    refreshSpeechVoices();
    if (hasRowan) prefetchBookAudio(b.id);

    speechQueue = wantsBook
      ? buildSectionsForBook(b)
      : buildSectionsForBook(b, sectionIdx);
    beginSectionAt(b, 0, { fromGesture: true });
  }

  function speakCustomText(b, label, text) {
    refreshSpeechVoices();
    speechQueue = [{ idx: -99, title: label, text, audio: "" }];
    beginSectionAt(b, 0, { fromGesture: true });
  }

  function pauseSpeech() {
    if (!speechActive || speechPaused) return;
    speechPaused = true;
    if (speechMode === "audio" && speechAudioEl) {
      try { speechAudioEl.pause(); } catch {}
    } else {
      try { speechSynthesis.pause(); } catch {}
    }
    if (navigator.mediaSession) navigator.mediaSession.playbackState = "paused";
    syncSpeechButtons();
  }

  function resumeSpeech() {
    if (!speechActive || !speechPaused) return;
    speechPaused = false;
    if (speechMode === "audio" && speechAudioEl) {
      speechAudioEl.play().catch(() => {});
    } else {
      try {
        speechSynthesis.resume();
        // iOS sometimes leaves synth paused forever — kick current chunk if needed
        if (speechSynthesis.paused) {
          try { speechSynthesis.cancel(); } catch {}
          const myToken = ++speechToken;
          setTimeout(() => speakNextChunk(myToken), 30);
        }
      } catch {}
    }
    if (navigator.mediaSession) navigator.mediaSession.playbackState = "playing";
    syncSpeechButtons();
    requestWakeLock().catch(() => {});
  }

  function stepSpeech(delta) {
    if (!speechActive || !speechBookRef) return;
    const nextPos = Math.max(0, Math.min(speechQueue.length - 1, speechQueuePos + delta));
    beginSectionAt(speechBookRef, nextPos, { fromGesture: false });
  }

  function stopSpeech() {
    speechToken++;
    speechActive = false;
    speechPaused = false;
    speechSectionIdx = -2;
    speechQueuePos = 0;
    speechChunkQueue = [];
    speechChunkPos = 0;
    speechUtterance = null;
    speechBookRef = null;
    clearTimeout(speechSilentHintTimer);
    clearSpeechAudio();
    try { window.speechSynthesis?.cancel(); } catch {}
    try {
      if (navigator.mediaSession) navigator.mediaSession.playbackState = "none";
    } catch {}
    syncSpeechButtons();
  }

  // Keep synth alive when iOS pauses it in the background mid-utterance
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && speechActive && !speechPaused && speechMode === "synth") {
      try {
        if (speechSynthesis.paused) speechSynthesis.resume();
      } catch {}
    }
  });

  $("#speech-toggle")?.addEventListener("click", () => (speechPaused ? resumeSpeech() : pauseSpeech()));
  $("#speech-prev")?.addEventListener("click", () => stepSpeech(-1));
  $("#speech-next")?.addEventListener("click", () => stepSpeech(1));
  $("#speech-stop")?.addEventListener("click", stopSpeech);


  function wireShelfSearch() {
    // Search is an always-visible bar pinned to the bottom of the shelf screen.
    const wrap = $("#shelf-search");
    const input = $("#search-input");
    const clearBtn = $("#search-clear");
    if (!wrap || !input) return;

    const setOpen = (open) => {
      if (open) {
        input.focus({ preventScroll: true });
        try { input.select(); } catch {}
      } else if (document.activeElement === input) {
        input.blur();
      }
    };

    clearBtn?.addEventListener("click", () => {
      searchQuery = "";
      input.value = "";
      clearBtn.hidden = true;
      applyShelfFilter({ center: true, syncHash: false });
      input.focus({ preventScroll: true });
    });

    input.addEventListener("input", () => {
      searchQuery = input.value || "";
      clearBtn.hidden = !searchQuery;
      applyShelfFilter({ center: true, syncHash: false });
    });

    input.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        if (searchQuery) {
          searchQuery = "";
          input.value = "";
          clearBtn.hidden = true;
          applyShelfFilter({ center: true, syncHash: false });
        } else {
          setOpen(false);
        }
        e.preventDefault();
        return;
      }
      if (e.key === "Enter") {
        const idx = firstVisibleSlotIndex();
        if (idx >= 0) {
          open(idx, slots[idx]?.querySelector("button"));
        }
        e.preventDefault();
      }
    });

    // Keep the fixed shelf from jumping when the iOS keyboard opens
    const vv = window.visualViewport;
    // Only while the search field has focus (the keyboard can only be up then), at normal zoom,
    // and never more than 60% of the screen. iOS reports a stale innerHeight around rotation and
    // after the keyboard closes; an unguarded value lifted the whole bar off the top of the
    // screen, and its teal under-extension then hid the header and chips (Pete's video).
    const syncVV = () => {
      if (!vv) return;
      const focused = document.activeElement === input;
      // v35: the base is the smaller of innerHeight and the layout viewport, so a stale (too
      // large) innerHeight after rotating with the field still focused can't invent a keyboard
      // (it lifted the bar ~180px and left a blank band under the chips). A real on-screen
      // keyboard is well over 120px; a hardware-keyboard shortcut bar is less and needs no lift.
      const base = Math.min(window.innerHeight, document.documentElement.clientHeight || window.innerHeight);
      const raw = base - vv.height - vv.offsetTop;
      const sane = focused && Math.abs(vv.scale - 1) < 0.01 && raw >= 120 && raw < base * 0.6;
      const kb = sane ? Math.round(raw) : 0;
      document.documentElement.style.setProperty("--kb", kb + "px");
      // The bottom bar rides above the keyboard via --kb (see .search-bar in styles.css).
      if (kb > 40) {
        window.scrollTo(0, 0);
      }
    };
    vv?.addEventListener("resize", syncVV);
    vv?.addEventListener("scroll", syncVV);
    input.addEventListener("focus", syncVV);
    input.addEventListener("blur", () => {
      document.documentElement.style.setProperty("--kb", "0px");
    });
    addEventListener("orientationchange", () => requestAnimationFrame(syncVV));

    document.addEventListener("keydown", (e) => {
      if (openIdx >= 0) return;
      const inField = e.target?.matches?.("input, textarea, [contenteditable]");
      if ((e.key === "/" && !inField) || ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k")) {
        setOpen(true);
        e.preventDefault();
      }
    });
  }

  /* ------------------ Promo Explainer Player -------------------------- */
  const promoPlayer = $("#promo-player");
  const promoVideo = $("#promo-video");
  const promoMuteBtn = $("#promo-mute");
  const promoReplayBtn = $("#promo-replay");
  const MUTE_SVG = '<path d="M4 10v4h3l5 4V6L7 10H4zM16.5 8.5a5 5 0 0 1 0 7M19 6a9 9 0 0 1 0 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>';
  const UNMUTE_SVG = '<path d="M4 10v4h3l5 4V6L7 10H4zM20 9l-6 6M14 9l6 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>';
  let promoMuted = false;

  function syncPromoMuteUI() {
    if (!promoMuteBtn) return;
    promoMuteBtn.setAttribute("aria-pressed", String(promoMuted));
    promoMuteBtn.setAttribute("aria-label", promoMuted ? "Unmute promo" : "Mute promo");
    const icon = $("#promo-mute-icon");
    if (icon) icon.innerHTML = promoMuted ? UNMUTE_SVG : MUTE_SVG;
    if (promoVideo) promoVideo.muted = promoMuted;
  }

  function showPromoError(msg) {
    const el = $("#promo-error");
    if (!el) {
      showToast(msg || "Video couldn't play");
      return;
    }
    el.hidden = false;
    el.textContent = msg || "Video couldn't play. Check your connection and try Replay.";
  }

  function hidePromoError() {
    const el = $("#promo-error");
    if (el) el.hidden = true;
  }

  // v53: every close bumps this, so a play() or Science resume that lands after the close
  // can never start the video again behind the shelf.
  let promoPlayGen = 0;
  function stopPromoMedia(reset = true) {
    promoPlayGen++;
    document.querySelectorAll("#promo-player video, #promo-player audio, #promo-video").forEach((m) => {
      try { m.pause(); } catch {}
      if (reset) { try { m.currentTime = 0; } catch {} }
    });
  }

  function startPromoPlayback() {
    if (!promoVideo) return;
    const gen = promoPlayGen;
    hidePromoError();
    promoMuted = false;
    syncPromoMuteUI();
    // play() must stay inside the tap turn (iOS gesture unlock). Don't await first.
    try { promoVideo.currentTime = 0; } catch {}
    let playPromise;
    try {
      playPromise = promoVideo.play();
    } catch {
      showPromoError("Video couldn't play. Tap Replay to try again.");
      if (promoReplayBtn) promoReplayBtn.hidden = false;
      return;
    }
    if (playPromise && typeof playPromise.then === "function") {
      playPromise.then(() => {
        // Closed (or hidden) while play() was still starting: stop it again.
        if (gen !== promoPlayGen || promoPlayer?.hidden) { try { promoVideo.pause(); } catch {} return; }
        hidePromoError();
      }).catch((err) => {
        if (promoPlayer?.hidden) return;
        if (promoReplayBtn) promoReplayBtn.hidden = false;
        // Autoplay refused (no user activation, Low Power Mode): not an error, just tap Replay.
        if (err?.name !== "NotAllowedError" && err?.name !== "AbortError") showPromoError("Video couldn't play. Tap Replay to try again.");
      });
    }
  }

  // Native fullscreen where the browser allows it (Android/desktop Fullscreen API).
  // iPhone Safari/PWA has no element fullscreen, so the fixed overlay (which covers the
  // whole screen, with playsinline) is the full-screen player there.
  function enterPromoFullscreen() {
    try {
      if (document.fullscreenElement) return;
      const el = promoPlayer;
      if (el && typeof el.requestFullscreen === "function" && document.fullscreenEnabled) {
        const pr = el.requestFullscreen({ navigationUI: "hide" });
        if (pr && pr.catch) pr.catch(() => {});
      }
    } catch {}
  }
  function exitPromoFullscreen() {
    try {
      if (document.fullscreenElement && document.exitFullscreen) {
        const pr = document.exitFullscreen();
        if (pr && pr.catch) pr.catch(() => {});
      }
    } catch {}
  }
  const TREE_TAP_KEY = "tree-book-tree-tapped";
  function markTreeTapped() {
    try { localStorage.setItem(TREE_TAP_KEY, "1"); } catch {}
    $("#method-btn")?.classList.remove("hint");
  }
  function initTreeHint() {
    let tapped = false;
    try { tapped = localStorage.getItem(TREE_TAP_KEY) === "1"; } catch {}
    if (!tapped) $("#method-btn")?.classList.add("hint");
  }
  initTreeHint();

  /* v35: the tree icon must open the promo on every tap. Pete saw it sometimes do nothing.
     Causes found: a leftover body.locked (which makes the whole shelf ignore taps) from an
     interrupted close, the iOS click being dropped after a tiny finger movement on the
     gesture-locked shell (touchmove is prevented there), and a half-open state after play()
     rejected. Now: taps are detected from pointerdown/up (click is a fallback, de-duplicated),
     open/close are idempotent and always leave a consistent state, play() rejection shows
     Play, and stale locks are cleared on the next touch, pageshow and visibilitychange. */
  let promoTapAt = 0;
  const PROMO_BG = "#0e0d0c";
  let surfaceBeforePromo = "";
  function promoIsOpen() { return !!promoPlayer && !promoPlayer.hidden; }
  function reconcileLocks() {
    if (!promoIsOpen() && detail.hidden && openIdx < 0) document.body.classList.remove("locked");
  }
  /* "The science behind Book Bonsai" panel: toggled from the Science button in the promo bar.
     Opening it pauses the video and swaps it for a scrollable text panel; closing it (button,
     Escape or the close X is the whole promo) returns to the video with Replay shown. */
  const promoScience = $("#promo-science");
  const promoScienceBtn = $("#promo-science-btn");
  let scienceWasPlaying = false;
  function promoScienceOpen() { return !!promoScience && !promoScience.hidden; }
  function setPromoScience(on) {
    if (!promoScience || !promoScienceBtn) return;
    on = !!on;
    if (on === promoScienceOpen()) return;
    promoScience.hidden = !on;
    promoPlayer?.classList.toggle("science-open", on);
    promoScienceBtn.setAttribute("aria-expanded", String(on));
    if (on) {
      scienceWasPlaying = !!promoVideo && !promoVideo.paused && !promoVideo.ended;
      try { promoVideo?.pause(); } catch {}
      promoScience.scrollTop = 0;
    } else if (scienceWasPlaying && promoIsOpen()) {
      scienceWasPlaying = false;
      startPromoPlayback();
    } else {
      scienceWasPlaying = false;
    }
  }
  promoScienceBtn?.addEventListener("click", () => setPromoScience(!promoScienceOpen()));

  function openPromoPlayer() {
    if (!promoPlayer || !promoVideo) return;
    if (promoIsOpen()) {
      // Already up (e.g. a double tap): make sure it is playing, don't toggle it shut.
      if (promoVideo.paused && !promoVideo.ended) startPromoPlayback();
      return;
    }
    promoPlayer.hidden = false;
    document.body.classList.add("locked");
    // polish2: the whole screen goes black while the promo plays, including the area iOS lays out
    // below the page and the status strip (both use the page colour); restored on close.
    surfaceBeforePromo = appSurfaceColor;
    setAppSurfaceColor(PROMO_BG);
    if (promoReplayBtn) promoReplayBtn.hidden = true;
    setPromoScience(false);
    hidePromoError();
    if (promoVideo) promoVideo.style.transform = "";
    // Ensure a concrete src (iOS is picky with <source media>)
    const vs = viewSize();
    const portrait = vs.h >= vs.w;
    const src = portrait ? "explainer/promo-portrait.mp4" : "explainer/promo-landscape.mp4";
    if (!promoVideo.currentSrc || !promoVideo.currentSrc.endsWith(src)) {
      promoVideo.src = src;
    }
    promoVideo.setAttribute("playsinline", "");
    promoVideo.setAttribute("webkit-playsinline", "");
    enterPromoFullscreen();
    startPromoPlayback();
    $("#promo-close")?.focus({ preventScroll: true });
  }

  function closePromoPlayer() {
    // v53: drop the "resume after Science" flag first. Before, the video was paused and then
    // setPromoScience(false) restarted it (scienceWasPlaying && promo still open), so closing
    // from the Science panel left the promo audio playing over the bookshelf.
    scienceWasPlaying = false;
    const wasOpen = promoIsOpen();
    setPromoScience(false);
    stopPromoMedia(true);
    if (promoVideo) promoVideo.style.transform = "";
    if (promoPlayer) promoPlayer.hidden = true;
    if (wasOpen && surfaceBeforePromo) { setAppSurfaceColor(surfaceBeforePromo); surfaceBeforePromo = ""; resampleSurface(); }
    exitPromoFullscreen();
    reconcileLocks();
    if (wasOpen) $("#method-btn")?.focus({ preventScroll: true });
  }

  const methodBtn = $("#method-btn");
  const launchPromo = () => {
    promoTapAt = performance.now();
    reconcileLocks();
    openPromoPlayer();
    markTreeTapped();
  };
  if (methodBtn) {
    let mDown = null;
    methodBtn.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 && e.pointerType === "mouse") return;
      mDown = { id: e.pointerId, x: e.clientX, y: e.clientY, t: performance.now() };
    });
    methodBtn.addEventListener("pointercancel", () => { mDown = null; });
    methodBtn.addEventListener("pointerup", (e) => {
      const d = mDown;
      mDown = null;
      if (!d || d.id !== e.pointerId) return;
      if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 12 || performance.now() - d.t > 900) return;
      launchPromo();
      swallowTrailingClick(e.clientX, e.clientY);
    });
    methodBtn.addEventListener("click", () => {
      if (performance.now() - promoTapAt < 700) return; // the pointer tap already opened it
      launchPromo();
    });
  }
  // A stale lock must never leave the shelf deaf: clear it on the very next touch, and still
  // act on that touch (it was already aimed at <body>, and a touch stays with its target).
  document.addEventListener("pointerdown", (e) => {
    if (!document.body.classList.contains("locked")) return;
    reconcileLocks();
    if (document.body.classList.contains("locked")) return;
    const el = document.elementFromPoint(e.clientX, e.clientY);
    const onTree = el?.closest?.("#method-btn");
    const onSpine = !onTree && el?.closest?.(".slot > .book3d");
    if (!onTree && !onSpine) return;
    const x0 = e.clientX, y0 = e.clientY, t0 = performance.now(), id = e.pointerId;
    const up = (u) => {
      if (u.pointerId !== id) return;
      document.removeEventListener("pointerup", up, true);
      if (Math.hypot(u.clientX - x0, u.clientY - y0) > 12 || performance.now() - t0 > 900) return;
      if (onTree) launchPromo();
      else if (!spineTap({ x: x0, y: y0, t: t0, fast: false }, u)) return;
      swallowTrailingClick(u.clientX, u.clientY);
    };
    document.addEventListener("pointerup", up, true);
  }, true);
  // v53: nothing from the promo may play while the shelf (promo closed) is showing.
  function stopStrayPromoMedia() {
    if (promoIsOpen()) return;
    const stray = [...document.querySelectorAll("#promo-player video, #promo-player audio, #promo-video")].filter((m) => !m.paused);
    if (stray.length) stopPromoMedia(false);
  }
  promoVideo?.addEventListener("play", () => { if (!promoIsOpen()) stopPromoMedia(false); });

  addEventListener("pageshow", () => {
    reconcileLocks();
    stopStrayPromoMedia();
    if (promoIsOpen() && promoVideo?.paused && promoReplayBtn) promoReplayBtn.hidden = false;
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      if (promoIsOpen()) { try { promoVideo.pause(); } catch {} if (promoReplayBtn) promoReplayBtn.hidden = false; }
      else stopStrayPromoMedia();
    } else {
      reconcileLocks();
      stopStrayPromoMedia();
    }
  });
  $("#promo-close")?.addEventListener("click", closePromoPlayer);
  promoMuteBtn?.addEventListener("click", () => {
    promoMuted = !promoMuted;
    syncPromoMuteUI();
  });
  promoReplayBtn?.addEventListener("click", () => {
    if (!promoVideo) return;
    promoReplayBtn.hidden = true;
    startPromoPlayback();
  });
  promoVideo?.addEventListener("ended", () => {
    if (promoReplayBtn) promoReplayBtn.hidden = false;
  });
  promoVideo?.addEventListener("error", () => {
    if (promoPlayer?.hidden) return;
    if (promoReplayBtn) promoReplayBtn.hidden = false;
    showPromoError("Video couldn't play. Tap Replay to try again.");
  });
  // Tapping the bare letterbox around the video no longer closes it (with the bar there, a
  // near-miss on a control would otherwise shut the promo); close, Escape or pull down do.

  // Pull-down dismiss
  if (promoPlayer) {
    let pPid = null, pSy = 0;
    promoPlayer.addEventListener("pointerdown", (e) => {
      if (e.target.closest(".promo-ctrl, .promo-close") || promoScienceOpen()) return;
      if (e.button !== 0 && e.pointerType === "mouse") return;
      pPid = e.pointerId; pSy = e.clientY;
    });
    promoPlayer.addEventListener("pointermove", (e) => {
      if (e.pointerId !== pPid || !promoVideo) return;
      const dy = Math.max(0, e.clientY - pSy);
      if (dy > 8) promoVideo.style.transform = `translate3d(0, ${(dy * 0.7).toFixed(1)}px, 0)`;
    });
    const pDone = (e) => {
      if (e.pointerId !== pPid) return;
      pPid = null;
      const dy = e.type === "pointercancel" ? 0 : e.clientY - pSy;
      if (promoVideo) promoVideo.style.transform = "";
      if (dy > 90) closePromoPlayer();
    };
    promoPlayer.addEventListener("pointerup", pDone);
    promoPlayer.addEventListener("pointercancel", pDone);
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

    if (promoPlayer && !promoPlayer.hidden) {
      if (e.key === "Escape") {
        if (promoScienceOpen()) setPromoScience(false);
        else closePromoPlayer();
        e.preventDefault();
      }
      return;
    }

    if (catSheet && !catSheet.hidden) {
      if (e.key === "Escape") {
        // Escape inside a rename first cancels the rename, then closes the sheet
        if (catEditId) { catEditId = null; renderCatSheetList(); }
        else if (catConfirmId) { catConfirmId = null; renderCatSheetList(); }
        else closeCatSheet();
        e.preventDefault();
      } else if (e.key === "Tab") {
        const f = $$('button, input, [tabindex="0"]', catSheet).filter((el) => !el.closest("[hidden]") && !el.disabled);
        if (f.length) {
          if (e.shiftKey && document.activeElement === f[0]) { f[f.length - 1].focus(); e.preventDefault(); }
          else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { f[0].focus(); e.preventDefault(); }
        }
      }
      return;
    }

    if (ratingSheet && !ratingSheet.hidden) {
      if (e.key === "Escape") {
        closeRatingSheet(true);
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
        pickRandomBook();
      }
      return;
    }

    if (e.key === "Escape" || (!inEditable && e.key === "Backspace")) {
      if (leavesOpen) {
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

    const inToc = Boolean(e.target?.closest?.(".toc-list, .speech-settings"));
    if (!inToc && e.key === "ArrowLeft" && !e.metaKey && !e.ctrlKey) {
      open((openIdx - 1 + books.length) % books.length, null, { swap: true, dir: -1 });
      e.preventDefault();
    } else if (!inToc && e.key === "ArrowRight" && !e.metaKey && !e.ctrlKey) {
      open((openIdx + 1) % books.length, null, { swap: true, dir: 1 });
      e.preventDefault();
    } else if (e.key === "ArrowDown" && inToc) {
      const b = books[openIdx];
      if (!b) return;
      const next = Math.min(b.branches.length - 1, activeBranch + 1);
      selectBranch(b, next, true, false, true);
      $("#tab-" + next)?.focus();
      e.preventDefault();
    } else if (e.key === "ArrowUp" && inToc) {
      const b = books[openIdx];
      if (!b) return;
      const prev = Math.max(0, activeBranch - 1);
      selectBranch(b, prev, true, false, true);
      $("#tab-" + prev)?.focus();
      e.preventDefault();
    } else if (e.key >= "1" && e.key <= "9") {
      const b = books[openIdx];
      const idx = Number(e.key) - 1;
      if (b && idx < b.branches.length) {
        selectBranch(b, idx, true, false, true);
      }
    } else if (e.key === "l" || e.key === "L") {
      const b = books[openIdx];
      if (b) setLeavesVisible(b, activeBranch, !leavesOpen);
    } else if (e.key === "s" || e.key === "S") {
      const b = books[openIdx];
      if (b) toggleSpeakSection(b, -1);
    }
  });

  /* ------------ Deep Links, Shortcuts & Share Target ------------------ */
  function parseHash() {
    const cat = location.hash.match(/^#\/c\/([^/?#]+)/);
    if (cat) {
      return { kind: "category", category: decodeURIComponent(cat[1]) };
    }
    const m = location.hash.match(/^#\/([^/?#]+)(?:\/branch-(\d+))?/);
    if (!m) return null;
    return {
      kind: "book",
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
        idx = latestBookIdx();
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
    if (parsed.kind === "category") {
      if (openIdx >= 0) close(true);
      if (parsed.category !== activeCategory) {
        activeCategory = parsed.category;
        try { localStorage.setItem(CATEGORY_KEY, activeCategory); } catch {}
        applyShelfFilter({ center: true, syncHash: false });
      } else {
        renderCategoryChips();
      }
      return;
    }
    if (parsed.id === "latest") {
      const last = books[latestBookIdx()];
      if (last) history.replaceState({}, "", `#/${last.id}`);
      return route();
    }
    if (parsed.id === "random") {
      const pick = books[Math.floor(Math.random() * books.length)];
      if (pick) history.replaceState({}, "", `#/${pick.id}`);
      return route();
    }
    if (parsed.id === "c") return;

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
      } else {
        const expand = location.hash.includes("/branch-");
        selectBranch(books[i], branch, expand, true, true);
        if (expand) {
          requestAnimationFrame(() => {
            $("#toc-item-" + branch)?.scrollIntoView({
              block: "start",
              behavior: reduceMotion ? "auto" : "smooth"
            });
          });
        }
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
    showToast("Book Bonsai installed");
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
          ctx.fillStyle = "#5d9e8c";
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
          if (arrange.on || arrange.anim) stopArranging();
          books = applySavedShelfOrder(data.books || []);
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
  /* ====================== Edit pencil: inline text edits ====================== */
  function editableSelector() {
    return '[data-edit="trunk"], [data-edit="branch"], [data-edit="leaf-text"]';
  }

  function leafEditableMarkup(b, k, j) {
    return `<div class="leaf-edit-text" data-edit="leaf-text" data-k="${k}" data-leaf="${j}">${esc(leafText(b, k, j))}</div>`;
  }

  function applyEditModeToDOM(b) {
    const detail = $("#detail");
    detail?.classList.toggle("is-editing", editMode);
    const btn = $("#edit-btn");
    if (btn) {
      btn.setAttribute("aria-pressed", String(editMode));
      btn.classList.toggle("is-on", editMode);
    }
    const bar = $("#edit-bar");
    if (bar) bar.hidden = !editMode;
    const reset = $("#edit-reset");
    if (reset) reset.hidden = !bookHasEdits(b.id);

    // Leaves: in edit mode show the full text in an editable block; otherwise restore the
    // short/full toggle button view.
    $$(".leaf-item").forEach((li) => {
      const k = +li.closest(".toc-item")?.dataset.k;
      const j = +li.dataset.leaf;
      const existing = $(".leaf-edit-text", li);
      const btnEl = $(".leaf-btn", li);
      if (editMode) {
        if (!existing) li.insertAdjacentHTML("beforeend", leafEditableMarkup(b, k, j));
        if (btnEl) btnEl.hidden = true;
      } else {
        existing?.remove();
        if (btnEl) btnEl.hidden = false;
      }
    });

    $$(editableSelector()).forEach((el) => {
      if (editMode) {
        el.setAttribute("contenteditable", "plaintext-only");
        if (el.contentEditable !== "plaintext-only") el.setAttribute("contenteditable", "true");
        el.setAttribute("spellcheck", "true");
        el.setAttribute("data-no-book-swipe", "");
      } else {
        el.removeAttribute("contenteditable");
        el.removeAttribute("spellcheck");
      }
    });

    if (editMode) {
      // Show every branch panel so all branch and leaf descriptions can be reached.
      $$(".toc-panel").forEach((p) => { p.hidden = false; });
    }
  }

  function commitEditable(el, b) {
    const kind = el.dataset.edit;
    const value = el.innerText.replace(/\u00a0/g, " ").replace(/\n{3,}/g, "\n\n").trim();
    if (kind === "trunk") {
      setEdit(b.id, "trunk", 0, 0, value, b.trunk);
    } else if (kind === "branch") {
      const k = +el.dataset.k;
      setEdit(b.id, "branch", k, 0, value, b.branches[k].text);
      const gist = $(`#toc-item-${k} .toc-gist`);
      if (gist) gist.textContent = b.branches[k].short && value === b.branches[k].text ? b.branches[k].short : leafGist(branchText(b, k));
    } else if (kind === "leaf-text") {
      const k = +el.dataset.k;
      const j = +el.dataset.leaf;
      setEdit(b.id, "leaf", k, j, value, String(b.branches[k].leaves[j]));
    }
    const reset = $("#edit-reset");
    if (reset) reset.hidden = !bookHasEdits(b.id);
  }

  function currentBook() {
    return openIdx >= 0 ? books[openIdx] : null;
  }

  function setEditMode(on) {
    const b = currentBook();
    if (!b) return;
    if (!on && editMode) {
      $$(editableSelector()).forEach((el) => commitEditable(el, b));
    }
    editMode = Boolean(on);
    if (!editMode) {
      // Re-render so read view reflects edits (leaf short/full, gists).
      renderDetail(b, openIdx, Math.max(0, activeBranch), leavesOpen);
      return;
    }
    applyEditModeToDOM(b);
  }

  function wireEditControls() {
    $("#edit-btn")?.addEventListener("click", () => setEditMode(!editMode));
    $("#edit-done")?.addEventListener("click", () => setEditMode(false));
    $("#edit-reset")?.addEventListener("click", () => {
      const b = currentBook();
      if (!b) return;
      delete textEdits[b.id];
      saveTextEdits();
      const keepEdit = editMode;
      editMode = false;
      renderDetail(b, openIdx, Math.max(0, activeBranch), leavesOpen);
      if (keepEdit) {
        editMode = true;
        applyEditModeToDOM(b);
      }
    });
    const grid = $("#detail-grid");
    grid?.addEventListener("input", (e) => {
      const el = e.target?.closest?.(editableSelector());
      const b = currentBook();
      if (el && b && editMode) commitEditable(el, b);
    });
    grid?.addEventListener("focusout", (e) => {
      const el = e.target?.closest?.(editableSelector());
      const b = currentBook();
      if (el && b && editMode) commitEditable(el, b);
    });
    // Enter inserts a line break as plain text; keep it simple.
    grid?.addEventListener("paste", (e) => {
      const el = e.target?.closest?.("[contenteditable]");
      if (!el) return;
      e.preventDefault();
      const text = (e.clipboardData || window.clipboardData)?.getData("text/plain") || "";
      document.execCommand("insertText", false, text);
    });
  }
  wireEditControls();
  /* ====================== Recall dictation (Web Speech API) ====================== */
  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition || null;
  let dictation = null;
  let dictationActive = false;
  let dictationBase = "";
  let dictationFinal = "";
  let dictationWatchdog = 0;
  let dictationGotSpeech = false;

  function recallEls() {
    return { input: $("#recall-input"), mic: $("#recall-mic"), status: $("#recall-status") };
  }

  function setRecallStatus(text, kind = "") {
    const { status } = recallEls();
    if (!status) return;
    status.textContent = text;
    status.classList.toggle("is-error", kind === "error");
    status.classList.toggle("is-listening", kind === "listening");
  }

  function setMicState(on) {
    const { mic } = recallEls();
    if (!mic) return;
    mic.classList.toggle("is-listening", on);
    mic.setAttribute("aria-pressed", String(on));
    mic.setAttribute("aria-label", on ? "Stop dictation" : "Dictate your answer");
  }

  function joinDictation(base, spoken) {
    const b = base.replace(/\s+$/, "");
    const t = spoken.trim();
    if (!t) return base;
    if (!b) return t;
    return b + (/[\n]$/.test(base) ? "" : " ") + t;
  }

  function fallbackToKeyboardDictation(msg) {
    const { input } = recallEls();
    stopDictation(true);
    setRecallStatus(msg || "Voice typing isn't available here. Tap the field and use the microphone key on your keyboard.", "error");
    try { input?.focus({ preventScroll: true }); } catch { input?.focus(); }
  }

  function stopDictation(silent = false) {
    clearTimeout(dictationWatchdog);
    dictationActive = false;
    setMicState(false);
    const rec = dictation;
    dictation = null;
    if (rec) {
      try { rec.onend = null; rec.onerror = null; rec.onresult = null; rec.stop(); } catch {}
    }
    if (!silent) {
      const { input } = recallEls();
      setRecallStatus(input && input.value.trim() ? "Saved on this device" : "");
    }
  }

  function startDictation() {
    const { input } = recallEls();
    if (!input || !SpeechRec) return;
    // Stop narration so it doesn't fight the microphone (and avoids an iOS bug where media
    // playback breaks recognition).
    try { stopSpeech(); } catch {}
    // Fresh instance per session.
    const rec = new SpeechRec();
    dictation = rec;
    rec.lang = navigator.language || "en-US";
    rec.interimResults = true;
    rec.continuous = true;
    dictationBase = input.value;
    dictationFinal = "";
    dictationGotSpeech = false;
    dictationActive = true;
    setMicState(true);
    setRecallStatus("Listening… tap the mic to stop", "listening");

    rec.onresult = (e) => {
      dictationGotSpeech = true;
      clearTimeout(dictationWatchdog);
      let interim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) dictationFinal += r[0].transcript;
        else interim += r[0].transcript;
      }
      input.value = joinDictation(dictationBase, dictationFinal + (interim ? " " + interim : ""));
      input.dispatchEvent(new Event("input", { bubbles: true }));
    };
    rec.onerror = (e) => {
      const err = e?.error || "";
      if (err === "not-allowed" || err === "service-not-allowed") {
        fallbackToKeyboardDictation("Microphone access was blocked. Tap the field and use the microphone key on your keyboard.");
      } else if (err === "no-speech") {
        stopDictation();
        setRecallStatus("Didn't hear anything. Tap the mic to try again.");
      } else if (err === "aborted") {
        stopDictation();
      } else {
        fallbackToKeyboardDictation("Voice typing had a problem. Tap the field and use the microphone key on your keyboard.");
      }
    };
    rec.onend = () => {
      if (dictation !== rec) return;
      // iOS ends sessions on its own; if the user didn't stop, keep the text and reset state.
      stopDictation();
    };
    try {
      rec.start();
    } catch {
      fallbackToKeyboardDictation();
      return;
    }
    // iOS 27 bug: a session can start (mic indicator on) but never deliver speech. Detect and
    // offer keyboard dictation.
    dictationWatchdog = setTimeout(() => {
      if (dictationActive && !dictationGotSpeech) {
        fallbackToKeyboardDictation("Voice typing didn't pick up any speech. Tap the field and use the microphone key on your keyboard.");
      }
    }, 8000);
  }

  function wireRecallMic() {
    const { mic } = recallEls();
    if (!mic) return;
    if (!SpeechRec) {
      mic.hidden = true;
      return;
    }
    mic.hidden = false;
    mic.addEventListener("click", (e) => {
      e.preventDefault();
      if (dictationActive) stopDictation();
      else startDictation();
    });
  }

})();
