(() => {
  "use strict";
  const $ = (s, el = document) => el.querySelector(s);
  const esc = (s = "") => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const LEAF_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 4C11 4 5 8.5 5 15c0 1.6.4 3 1 4.1C8 14 12 10.5 16 9c-3.4 2.2-6.4 5.6-8.2 10.4.8.4 1.8.6 2.9.6C17 20 20 13 20 4z"/></svg>';

  const shelf = $("#shelf"), now = $("#now"), detail = $("#detail");
  let books = [], slots = [], current = -1, openIdx = -1, lastFocus = null;

  fetch("books.json", { cache: "no-cache" })
    .then(r => r.json())
    .then(data => { books = data.books || []; buildShelf(); route(); })
    .catch(err => { now.innerHTML = '<div class="t">Could not load books.json</div><div class="a">' + esc(err.message) + "</div>"; });

  /* ------------------------------ shelf ------------------------------ */
  function buildShelf() {
    const nBranches = books.reduce((n, b) => n + b.branches.length, 0);
    const nLeaves = books.reduce((n, b) => n + b.branches.reduce((m, br) => m + (br.leaves || []).length, 0), 0);
    $("#count").textContent = `${books.length} on the shelf · ${nBranches} branches · ${nLeaves} leaves`;

    const frag = document.createDocumentFragment();
    frag.appendChild(Object.assign(document.createElement("div"), { className: "pad" }));
    books.forEach((b, i) => {
      const s = b.spine || {};
      const slot = document.createElement("div");
      slot.className = "slot"; slot.setAttribute("role", "listitem");
      slot.innerHTML = `
        <button class="book3d ${b.kind === "essay" ? "essay" : ""}" style="--w:${s.width || 54}px" data-sw="${s.width || 54}" data-i="${i}"
          aria-label="Open ${esc(b.title)} by ${esc(b.author)}">
          <span class="face spine-face" style="background:${s.bg};color:${s.fg}">
            <span class="spine-band" style="background:${s.accent}"></span>
            <span class="spine-title">${esc(b.title)}</span>
            <span class="spine-author">${esc(lastName(b.author))}</span>
          </span>
          <span class="face cover-face" style="background-image:url('${esc(b.cover)}')"></span>
          <span class="face back-face" style="background-color:${s.bg};background-image:url('${esc(b.cover)}')"></span>
          <span class="face top-face"></span>
        </button>`;
      slot.querySelector("button").addEventListener("click", e => {
        open(i, e.currentTarget);
      });
      frag.appendChild(slot);
    });
    // ghost "next book" spine
    const ghost = document.createElement("div");
    ghost.className = "slot ghost"; ghost.setAttribute("role", "listitem");
    ghost.innerHTML = `<button class="book3d" style="--w:46px" aria-label="Next book: ask the Books bot to run the book tree on another book">
        <span class="face spine-face"><span class="plus">+</span><span class="spine-author">next book</span></span></button>`;
    ghost.querySelector("button").addEventListener("click", () => centerOn(books.length));
    frag.appendChild(ghost);
    frag.appendChild(Object.assign(document.createElement("div"), { className: "pad" }));
    shelf.appendChild(frag);
    slots = [...shelf.querySelectorAll(".slot")];

    const sizeSpines = () => {
      const h = parseFloat(getComputedStyle(slots[0].firstElementChild).height) || 400;
      const f = Math.max(.75, Math.min(1.35, h / 380));
      shelf.querySelectorAll("[data-sw]").forEach(el => el.style.setProperty("--w", Math.round(el.dataset.sw * f) + "px"));
    };
    sizeSpines(); layoutPads();
    addEventListener("resize", () => {
      const keep = current; sizeSpines(); layoutPads();
      requestAnimationFrame(() => { centerOn(keep, true); fan(); });   // e.g. fold/unfold or rotate
    });
    let raf = 0;
    shelf.addEventListener("scroll", () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(fan); }, { passive: true });
    addEventListener("resize", () => requestAnimationFrame(fan));
    // vertical wheel => horizontal browse on desktop
    shelf.addEventListener("wheel", e => {
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) { shelf.scrollBy({ left: e.deltaY, behavior: "auto" }); e.preventDefault(); }
    }, { passive: false });
    shelf.addEventListener("keydown", e => {
      if (e.key === "ArrowRight") { centerOn(Math.min(current + 1, slots.length - 1)); e.preventDefault(); }
      if (e.key === "ArrowLeft") { centerOn(Math.max(current - 1, 0)); e.preventDefault(); }
      if ((e.key === "Enter" || e.key === " ") && e.target === shelf && current < books.length) { open(current, slots[current].querySelector("button")); e.preventDefault(); }
    });
    // start in the middle-ish so the fan is visible
    requestAnimationFrame(() => { centerOn(Math.floor((books.length - 1) / 2), true); fan(); });
  }
  const firstSentence = t => (t.match(/^.+?[.!?](\s|$)/) || [t])[0].trim();
  const lastName = n => n.split(" ").slice(-1)[0];

  // Focus point of the shelf. On a dual-screen / folding device with a hinge we
  // centre the chosen book in the right-hand screen so it never sits in the fold.
  function focusX() {
    const sr = shelf.getBoundingClientRect();
    const segs = window.viewport && window.viewport.segments;
    if (segs && segs.length === 2 && segs[0].y === segs[1].y && segs[1].x - (segs[0].x + segs[0].width) > 0) {
      return segs[1].x + segs[1].width / 2;
    }
    return sr.left + sr.width / 2;
  }
  function layoutPads() {
    const pads = shelf.querySelectorAll(".pad"), sr = shelf.getBoundingClientRect(), fx = focusX() - sr.left;
    // move the scroll-snap centre to the focus point
    shelf.style.scrollPaddingLeft = Math.max(0, 2 * fx - sr.width) + "px";
    shelf.style.scrollPaddingRight = Math.max(0, sr.width - 2 * fx) + "px";
    if (pads.length === 2) { pads[0].style.flexBasis = Math.max(0, fx - 30) + "px"; pads[1].style.flexBasis = Math.max(0, sr.width - fx - 30) + "px"; }
    const hint = document.querySelector(".hint");
    [now, hint].forEach(el => { el.style.marginLeft = ""; el.style.width = ""; });
    const segs = window.viewport && window.viewport.segments;
    if (segs && segs.length === 2 && segs[0].y === segs[1].y && segs[1].x > segs[0].width) {
      [now, hint].forEach(el => { el.style.marginLeft = segs[1].x + "px"; el.style.width = segs[1].width + "px"; });
    }
  }
  function centerOn(i, instant) {
    const slot = slots[i]; if (!slot) return;
    const r = slot.getBoundingClientRect();
    shelf.scrollBy({ left: r.left + r.width / 2 - focusX(), behavior: instant || reduceMotion ? "auto" : "smooth" });
  }

  function fan() {
    const sr = shelf.getBoundingClientRect(), mid = focusX();
    let best = 0, bestD = Infinity;
    slots.forEach((slot, i) => {
      const r = slot.getBoundingClientRect();
      const off = (r.left + r.width / 2 - mid);
      const n = off / Math.max(220, sr.width * 0.42);            // normalised offset
      const c = Math.max(-1.6, Math.min(1.6, n));
      const ang = -c * 32;                                         // spines turn to face the centre
      const z = -Math.abs(c) * 70;
      const lift = Math.abs(off) < 30 ? -14 : 0;                   // centred book lifts off the shelf
      const btn = slot.firstElementChild;
      btn.style.transform = `translate3d(0, ${lift}px, ${z}px) rotateY(${ang}deg)`;
      slot.style.zIndex = String(100 - Math.round(Math.abs(c) * 40));
      if (Math.abs(off) < bestD) { bestD = Math.abs(off); best = i; }
    });
    if (best !== current) { current = best; showNow(); }
  }
  function showNow() {
    const b = books[current];
    now.innerHTML = b
      ? `<div class="t">${esc(b.title)}</div><div class="a">${esc(b.author)} · ${b.branches.length} branches · tap to open</div><p class="peek">${esc(firstSentence(b.trunk))}</p>`
      : `<div class="t">Next book</div><div class="a">Ask the Books bot to run the book tree on any book and it lands here.</div>`;
  }

  /* ------------------------------ detail ------------------------------ */
  function open(i, fromEl, opts = {}) {
    const b = books[i]; if (!b) return;
    openIdx = i; lastFocus = fromEl || document.activeElement;
    const t = b.theme || {};
    detail.style.setProperty("--bg", t.bg); detail.style.setProperty("--fg", t.fg);
    detail.style.setProperty("--muted", t.muted); detail.style.setProperty("--accent", t.accent);
    detail.style.setProperty("--tree", t.dark ? "color-mix(in srgb, " + t.fg + " 55%, " + t.bg + ")" : "#5b4636");
    detail.style.setProperty("--leaf", t.dark ? "#8fc27a" : "#6c9a4f");
    $('meta[name="theme-color"]').setAttribute("content", t.bg);
    const r = fromEl ? fromEl.getBoundingClientRect() : { left: innerWidth / 2, top: innerHeight / 2, width: 0, height: 0 };
    detail.style.setProperty("--cx", (r.left + r.width / 2) + "px");
    detail.style.setProperty("--cy", (r.top + r.height / 2) + "px");

    renderDetail(b, i);
    if (!opts.swap) {
      detail.hidden = false; document.body.classList.add("locked");
      detail.classList.remove("open"); void detail.offsetWidth; detail.classList.add("open");
      flipCover(r);
    } else {
      detail.classList.remove("open"); void detail.offsetWidth; detail.classList.add("open");
      flipCover(null);
    }
    $(".detail-inner").scrollTop = 0;
    if (location.hash !== "#/" + b.id) history.pushState({ book: b.id }, "", "#/" + b.id);
    document.title = b.title + " · Book Tree Shelf";
    setTimeout(() => $("#close").focus({ preventScroll: true }), 50);
  }

  // The spine swings round to become the cover (FLIP from the spine's rect).
  function flipCover(fromRect) {
    const cov = $(".cover3d"); if (!cov || reduceMotion) return;
    const to = cov.getBoundingClientRect();
    if (fromRect && fromRect.width) {
      const dx = fromRect.left - to.left, dy = fromRect.top - to.top;
      const sy = fromRect.height / to.height;
      cov.animate([
        { transform: `translate(${dx}px, ${dy}px) scale(${sy}) rotateY(-88deg)`, opacity: 1 },
        { transform: "translate(0,0) scale(1) rotateY(-20deg)", offset: .7 },
        { transform: "none" }
      ], { duration: 900, easing: "cubic-bezier(.2,.8,.2,1)", fill: "backwards" });
    } else {
      cov.animate([{ transform: "rotateY(-70deg)", opacity: 0 }, { transform: "none", opacity: 1 }], { duration: 650, easing: "cubic-bezier(.2,.8,.2,1)" });
    }
  }

  function close(fromPop) {
    if (openIdx < 0) return;
    const idx = openIdx; openIdx = -1;
    detail.classList.remove("open");
    document.body.classList.remove("locked");
    $('meta[name="theme-color"]').setAttribute("content", "#f4f0e8");
    document.title = "Book Tree Shelf";
    const done = () => { detail.hidden = true; };
    reduceMotion ? done() : setTimeout(done, 650);
    if (!fromPop && location.hash) history.pushState({}, "", location.pathname + location.search);
    centerOn(idx, true);
    const btn = slots[idx] && slots[idx].querySelector("button");
    (btn || shelf).focus({ preventScroll: true });
  }

  function renderDetail(b, i) {
    const left = $("#pane-left"), right = $("#pane-right");
    left.innerHTML = `
      <div class="left-head">
      <div class="cover-stage"><div class="cover3d" role="img" aria-label="Cover of ${esc(b.title)}" style="background-image:url('${esc(b.cover)}')"></div></div>
      <div class="meta">
        <span class="kind">${b.kind === "essay" ? "Essay · booklet" : "Book"} · ${esc(String(b.year || ""))}</span>
        <h2 class="d-title" id="d-title">${esc(b.title)}</h2>
        ${b.subtitle ? `<p class="d-sub">${esc(b.subtitle)}</p>` : ""}
        <p class="d-author">${esc(b.author)}</p>
      </div>
      </div>
      <div class="trunk-card" id="trunk">
        <p class="label">${treeGlyph()} Trunk</p>
        <p class="trunk-text">${esc(b.trunk)}</p>
        ${b.trunkQuote ? `<blockquote class="quote">“${esc(b.trunkQuote.text)}”<cite>— ${esc(b.trunkQuote.by)}</cite></blockquote>` : ""}
        <p class="credit">${esc(b.coverCredit || "")}${b.link ? ` · <a href="${esc(b.link)}" target="_blank" rel="noopener">Read the original</a>` : ""}</p>
      </div>`;

    right.innerHTML = `
      <p class="label" style="margin-top:.25rem">Branches & leaves · tap a branch</p>
      <div class="tree-wrap">${treeSVG(b)}</div>
      <div class="branch-tabs" role="tablist" aria-label="Branches">
        ${b.branches.map((br, k) => `<button class="tab" role="tab" id="tab-${k}" aria-controls="branch-panel" aria-selected="false" data-k="${k}">${k + 1}. ${esc(br.short || br.title)}</button>`).join("")}
      </div>
      <div class="branch-card" id="branch-panel" role="tabpanel" aria-live="polite"></div>
      <div class="notes">
        <div class="note"><p class="label">Recall check</p><p>${esc(b.recall)}</p></div>
        <div class="note"><p class="label">Critique</p><p>${esc(b.critique)}</p></div>
        ${b.verdict ? `<div class="note wide"><p class="label">Read it or skip it?</p><p>${esc(b.verdict)}</p></div>` : ""}
      </div>`;

    right.querySelectorAll(".tab").forEach(t => t.addEventListener("click", () => selectBranch(b, +t.dataset.k, false)));
    right.querySelector(".branch-tabs").addEventListener("keydown", e => {
      if (!["ArrowRight", "ArrowLeft"].includes(e.key)) return;
      const k = (activeBranch + (e.key === "ArrowRight" ? 1 : -1) + b.branches.length) % b.branches.length;
      selectBranch(b, k, false); $("#tab-" + k).focus(); e.preventDefault();
    });
    right.querySelectorAll(".node, .leafhit").forEach(n => {
      const go = (e) => { selectBranch(b, +n.dataset.k, n.classList.contains("leafhit")); };
      n.addEventListener("click", go);
      n.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); go(); } });
    });
    selectBranch(b, 0, false, true);
  }

  let activeBranch = 0;
  function selectBranch(b, k, showLeaves, silent) {
    activeBranch = k;
    const br = b.branches[k], panel = $("#branch-panel");
    document.querySelectorAll(".tab").forEach((t, j) => { t.setAttribute("aria-selected", j === k ? "true" : "false"); t.tabIndex = j === k ? 0 : -1; });
    document.querySelectorAll(".tree-svg .grp").forEach((g, j) => { g.classList.toggle("active", j === k); g.classList.toggle("dim", j !== k); });
    document.querySelectorAll(".tree-svg .node").forEach((g, j) => g.classList.toggle("active", j === k));
    const n = (br.leaves || []).length;
    panel.innerHTML = `
      <p class="label">Branch ${k + 1} of ${b.branches.length}</p>
      <h3>${esc(br.title)}</h3>
      <p>${esc(br.text)}</p>
      ${n ? `<button class="leaf-toggle" aria-expanded="false" aria-controls="leaves-${k}">${LEAF_ICON}<span>Show ${n} leaves</span></button>
             <ul class="leaves" id="leaves-${k}" hidden>${br.leaves.map((l, j) => `<li style="--i:${j}">${LEAF_ICON}<span>${esc(l)}</span></li>`).join("")}</ul>` : ""}`;
    const tog = panel.querySelector(".leaf-toggle");
    if (tog) {
      const set = (on) => { tog.setAttribute("aria-expanded", on); panel.querySelector(".leaves").hidden = !on; tog.querySelector("span").textContent = on ? "Hide leaves" : `Show ${n} leaves`; };
      tog.addEventListener("click", () => set(tog.getAttribute("aria-expanded") !== "true"));
      if (showLeaves) set(true);
    }
    const tab = $("#tab-" + k);
    if (tab && !silent) tab.scrollIntoView({ block: "nearest", inline: "center", behavior: reduceMotion ? "auto" : "smooth" });
    if (!silent && innerWidth < 860 && !matchMedia("(horizontal-viewport-segments: 2)").matches) {
      const pr = panel.getBoundingClientRect();
      if (pr.top > innerHeight * .8 || pr.top < 0) panel.scrollIntoView({ block: "start", behavior: reduceMotion ? "auto" : "smooth" });
    }
  }

  /* ------------------------------ tree SVG ------------------------------ */
  function treeSVG(b) {
    const W = 640, H = 500, cx = W / 2, groundY = 470, trunkTop = 300;
    const n = b.branches.length;
    const spread = n <= 3 ? 100 : 150;                      // degrees of fan
    let out = "";
    // roots
    out += `<path class="root" stroke-width="5" d="M${cx - 8} ${groundY} C ${cx - 40} ${groundY + 8}, ${cx - 80} ${groundY + 6}, ${cx - 120} ${groundY + 22}"/>`;
    out += `<path class="root" stroke-width="4" d="M${cx + 8} ${groundY} C ${cx + 40} ${groundY + 10}, ${cx + 70} ${groundY + 8}, ${cx + 110} ${groundY + 24}"/>`;
    out += `<line class="ground" x1="${cx - 220}" y1="${groundY}" x2="${cx + 220}" y2="${groundY}"/>`;
    // trunk (tapered)
    out += `<path class="trunk-shape" d="M${cx - 30} ${groundY} C ${cx - 22} ${groundY - 60}, ${cx - 14} ${trunkTop + 60}, ${cx - 10} ${trunkTop - 20} L ${cx + 10} ${trunkTop - 20} C ${cx + 14} ${trunkTop + 60}, ${cx + 22} ${groundY - 60}, ${cx + 30} ${groundY} Z"/>`;
    out += `<text class="trunk-label" x="${cx}" y="${groundY - 70}" transform="rotate(-90 ${cx} ${groundY - 70})">TRUNK</text>`;
    // branches
    b.branches.forEach((br, k) => {
      const t = n === 1 ? 0.5 : k / (n - 1);
      const ang = (-spread / 2 + t * spread) * Math.PI / 180;    // 0 = straight up
      const startY = trunkTop + 40 + Math.abs(t - .5) * 2 * 60 - (Math.abs(t - .5) < .2 ? 50 : 0);
      const sx = cx + Math.sin(ang) * 6, sy = startY;
      const R = 205 - Math.abs(Math.sin(ang)) * 10;
      const ex = cx + Math.sin(ang) * R * 1.25, ey = trunkTop + 30 - Math.cos(ang) * R;
      const c1x = cx + Math.sin(ang) * 40, c1y = sy - 70;
      const c2x = ex - Math.sin(ang) * 50, c2y = ey + 40;
      const len = Math.round(Math.hypot(ex - sx, ey - sy) * 1.35);
      const d = (0.45 + k * 0.12).toFixed(2) + "s";
      let leaves = "";
      const L = (br.leaves || []).length;
      const P = (u) => { const m = 1 - u; return [
        m*m*m*sx + 3*m*m*u*c1x + 3*m*u*u*c2x + u*u*u*ex,
        m*m*m*sy + 3*m*m*u*c1y + 3*m*u*u*c2y + u*u*u*ey ]; };
      for (let j = 0; j < L; j++) {
        const u = 0.5 + (j + 1) * (0.4 / (L + 1));
        const [px, py] = P(u), [qx, qy] = P(u + 0.02);
        const dir = Math.atan2(qy - py, qx - px) * 180 / Math.PI;
        const side = j % 2 ? 1 : -1;
        const a = dir + side * 55;
        leaves += `<ellipse class="leaf" style="--ld:${(j * 0.08).toFixed(2)}s" cx="${(px + 13).toFixed(1)}" cy="${py.toFixed(1)}" rx="13" ry="6" transform="rotate(${a.toFixed(1)} ${px.toFixed(1)} ${py.toFixed(1)})"/>`;
      }
      const sn = Math.sin(ang);
      const side = Math.abs(sn) > 0.35;                         // outer nodes: label beside; inner: label above
      const anchor = sn < -0.05 ? "end" : sn > 0.05 ? "start" : "middle";
      const lblX = ex + (side ? (sn < 0 ? -26 : 26) : (anchor === "end" ? 10 : anchor === "start" ? -10 : 0));
      const lblY = side ? ey + 5 : ey - 30;
      out += `<g class="grp" style="--d:${d}">
        <path class="branch" style="--len:${len}" stroke-width="${9 - Math.min(4, Math.abs(t - .5) * 6)}" d="M${sx.toFixed(1)} ${sy.toFixed(1)} C ${c1x.toFixed(1)} ${c1y.toFixed(1)}, ${c2x.toFixed(1)} ${c2y.toFixed(1)}, ${ex.toFixed(1)} ${ey.toFixed(1)}"/>
        <g class="leafhit" data-k="${k}" style="cursor:pointer" aria-hidden="true">${leaves}</g>
        <g class="node" style="--d:${d}" data-k="${k}" tabindex="0" role="button" aria-label="Branch ${k + 1}: ${esc(br.title)}">
          <circle class="halo" cx="${ex.toFixed(1)}" cy="${ey.toFixed(1)}" r="26"/>
          <circle cx="${ex.toFixed(1)}" cy="${ey.toFixed(1)}" r="16"/>
          <text class="num" x="${ex.toFixed(1)}" y="${ey.toFixed(1)}">${k + 1}</text>
          <text class="lbl" x="${lblX.toFixed(1)}" y="${lblY.toFixed(1)}" text-anchor="${anchor}">${esc(br.short || "")}</text>
        </g>
      </g>`;
    });
    return `<svg class="tree-svg ${reduceMotion ? "" : "grow"}" viewBox="-90 -10 ${W + 180} ${H + 30}" role="group" aria-label="Tree diagram of ${esc(b.title)}: a trunk with ${n} branches">${out}</svg>`;
  }
  const treeGlyph = () => '<svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M11 22v-6.1A6 6 0 0 1 6 10a6 6 0 0 1 4-5.7 4 4 0 0 1 4 0A6 6 0 0 1 18 10a6 6 0 0 1-5 5.9V22z"/></svg>';

  /* ------------------------------ wiring ------------------------------ */
  $("#close").addEventListener("click", () => close(false));
  $("#prev").addEventListener("click", () => open((openIdx - 1 + books.length) % books.length, null, { swap: true }));
  $("#next").addEventListener("click", () => open((openIdx + 1) % books.length, null, { swap: true }));
  document.addEventListener("keydown", e => {
    if (openIdx < 0) return;
    if (e.key === "Escape") close(false);
    if (e.key === "Tab") { // focus trap
      const f = [...detail.querySelectorAll('button, [tabindex="0"], a[href]')].filter(el => !el.closest("[hidden]"));
      if (!f.length) return;
      if (e.shiftKey && document.activeElement === f[0]) { f[f.length - 1].focus(); e.preventDefault(); }
      else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { f[0].focus(); e.preventDefault(); }
    }
  });
  addEventListener("popstate", route);
  function route() {
    const id = (location.hash.match(/^#\/(.+)$/) || [])[1];
    const i = books.findIndex(b => b.id === id);
    if (i >= 0 && i !== openIdx) {
      if (openIdx >= 0) open(i, null, { swap: true });
      else { centerOn(i, true); requestAnimationFrame(() => open(i, slots[i] && slots[i].querySelector("button"))); }
    } else if (i < 0 && openIdx >= 0) close(true);
  }
})();
