/* Book Bonsai feedback panel (v54).
   Sends through the feedbackSubmit callable (Firebase Functions, us-central1), which holds the
   webhook secret server-side. No secret and no destination address live in this file.
   If the call fails (offline, timeout, service unavailable) the note is kept in localStorage and
   retried when the panel opens again, when the browser comes back online, and on the next visit. */
"use strict";

const APP_VERSION = "56";
const APP_BUILD = "20261214.4";
const MAX_WORDS = 200;
const SDK = "https://www.gstatic.com/firebasejs/13.5.1/";
const DRAFT_KEY = "bb-feedback-draft";      // sessionStorage: unsent text while the panel is closed
const PENDING_KEY = "bb-feedback-pending";  // localStorage: a note that failed to send
const TYPES = [
  { id: "bug", label: "Bug", subject: "Bug Report", hint: "What happened, and what did you expect?" },
  { id: "idea", label: "Idea", subject: "Idea", hint: "What would make Book Bonsai better for you?" },
  { id: "other", label: "Other", subject: "Other", hint: "Tell us anything." },
];
// Public web app config (safe to expose; same as the bookbonsai.com waitlist).
const firebaseConfig = {
  apiKey: "AIzaSyB4QopfdEo1jo-9QBTKClFDfPDpncgKElY",
  authDomain: "bookbonsai.firebaseapp.com",
  projectId: "bookbonsai",
  storageBucket: "bookbonsai.firebasestorage.app",
  messagingSenderId: "147165382998",
  appId: "1:147165382998:web:614a80483b564aa99feef7",
};

const $ = (s, r = document) => r.querySelector(s);
const openBtn = $("#feedback-btn");
const backdrop = $("#fb-backdrop");
const sheet = $("#fb-sheet");
const form = $("#fb-form");
const chips = [...sheet.querySelectorAll(".fb-chip")];
const textarea = $("#fb-message");
const countEl = $("#fb-count");
const sendBtn = $("#fb-send");
const sendLabel = $("#fb-send-label");
const statusEl = $("#fb-status");
const savedEl = $("#fb-saved");
const retryBtn = $("#fb-retry");
const acctEl = $("#fb-account");
const acctText = $("#fb-account-text");
const signOutBtn = $("#fb-signout");
const metaEl = $("#fb-meta");
const doneView = $("#fb-done");
const doneBtn = $("#fb-done-btn");
const closeBtn = $("#fb-close");

let type = "bug";
let fb = null;            // { auth, functions, authM, fnM } once loaded
let fbLoading = null;
let user = null;
let busy = false;
let retrying = false;
let lastFocus = null;

metaEl.textContent = "v" + APP_VERSION + " · build " + APP_BUILD;

function words(s) { const t = s.trim(); return t ? t.split(/\s+/u).length : 0; }
function typeInfo(id) { return TYPES.find((t) => t.id === (id || type)) || TYPES[0]; }
function isOpen() { return !sheet.hidden; }

/* ---------- saved note (localStorage) ---------- */
function readPending() {
  try {
    const p = JSON.parse(localStorage.getItem(PENDING_KEY) || "null");
    if (p && typeof p.message === "string" && p.message.trim()) return p;
  } catch (_) {}
  return null;
}
function writePending(p) { try { localStorage.setItem(PENDING_KEY, JSON.stringify(p)); } catch (_) {} }
function clearPending() { try { localStorage.removeItem(PENDING_KEY); } catch (_) {} }

function setStatus(msg, kind) {
  statusEl.textContent = msg || "";
  statusEl.dataset.kind = kind || "";
  statusEl.hidden = !msg;
  if (msg) setSaved(false);
}
function setSaved(on) {
  savedEl.hidden = !on;
  if (on) { statusEl.hidden = true; statusEl.textContent = ""; }
  sheet.classList.toggle("has-saved", on);
}

function refresh() {
  const n = words(textarea.value);
  const over = n > MAX_WORDS;
  countEl.textContent = n + " / " + MAX_WORDS + " words";
  countEl.classList.toggle("over", over);
  countEl.classList.toggle("near", !over && n >= MAX_WORDS - 20);
  textarea.setAttribute("aria-invalid", over ? "true" : "false");
  sendBtn.disabled = busy || n === 0 || over;
  retryBtn.disabled = busy;
  sheet.classList.toggle("signed-in", Boolean(user));
  acctEl.hidden = !user;
  if (user) acctText.textContent = "Sending as " + (user.email || "your Google account");
  if (!busy) sendLabel.textContent = user ? "Send feedback" : "Sign in with Google & send";
  sendBtn.classList.toggle("google", !user && !busy);
}

function selectType(id, focus) {
  type = id;
  chips.forEach((c) => {
    const on = c.dataset.type === id;
    c.setAttribute("aria-checked", on ? "true" : "false");
    c.tabIndex = on ? 0 : -1;
    if (on && focus) c.focus();
  });
  textarea.placeholder = typeInfo().hint;
  refresh();
}

function saveDraft() {
  try { sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ type, message: textarea.value })); } catch (_) {}
}
function restoreDraft() {
  try {
    const d = JSON.parse(sessionStorage.getItem(DRAFT_KEY) || "null");
    if (d && typeof d.message === "string") { textarea.value = d.message; if (d.type) selectType(d.type); return true; }
  } catch (_) {}
  return false;
}
function clearDraft() { try { sessionStorage.removeItem(DRAFT_KEY); } catch (_) {} }

function toast(msg) {
  const el = document.getElementById("status-toast");
  if (!el) return;
  el.textContent = msg; el.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => { el.hidden = true; }, 3200);
}

/* ---------- Firebase (lazy) ---------- */
function loadFirebase() {
  if (fb) return Promise.resolve(fb);
  if (fbLoading) return fbLoading;
  fbLoading = (async () => {
    const [appM, authM, fnM] = await Promise.all([
      import(SDK + "firebase-app.js"),
      import(SDK + "firebase-auth.js"),
      import(SDK + "firebase-functions.js"),
    ]);
    const app = appM.getApps().length ? appM.getApp() : appM.initializeApp(firebaseConfig);
    const auth = authM.getAuth(app);
    try { await authM.setPersistence(auth, authM.browserLocalPersistence); } catch (_) {}
    const functions = fnM.getFunctions(app, "us-central1");
    fb = { auth, functions, authM, fnM };
    authM.onAuthStateChanged(auth, (u) => { user = u; refresh(); });
    try {
      const res = await authM.getRedirectResult(auth);
      if (res && res.user) { user = res.user; }
    } catch (_) {}
    if (typeof auth.authStateReady === "function") await auth.authStateReady();
    user = auth.currentUser;
    refresh();
    return fb;
  })();
  fbLoading.catch(() => { fbLoading = null; });
  return fbLoading;
}

async function signIn() {
  const { auth, authM } = await loadFirebase();
  const provider = new authM.GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  try {
    const cred = await authM.signInWithPopup(auth, provider);
    user = cred.user;
    refresh();
    return true;
  } catch (err) {
    const code = err && err.code;
    if (code === "auth/popup-closed-by-user" || code === "auth/cancelled-popup-request") return false;
    if (code === "auth/popup-blocked" || code === "auth/operation-not-supported-in-this-environment") {
      saveDraft();
      try { sessionStorage.setItem(DRAFT_KEY + "-reopen", "1"); } catch (_) {}
      await authM.signInWithRedirect(auth, provider);
      return false;
    }
    throw err;
  }
}

/* ---------- sending ---------- */
// Calls the function. Returns "ok", or { fatal: message } for errors the user must fix (over the
// word cap, daily limit), or "retry" for anything that is worth trying again later.
async function callFunction(p) {
  try {
    const call = fb.fnM.httpsCallable(fb.functions, "feedbackSubmit", { timeout: 25000 });
    // Best-effort device/app diagnostics for bug reports; never blocks or fails the send.
    let diagnostics;
    try { diagnostics = window.BookBonsaiDiag ? await window.BookBonsaiDiag.collect() : undefined; } catch (_) { diagnostics = undefined; }
    const res = await call({
      type: p.type, message: p.message, version: APP_VERSION, build: APP_BUILD,
      page: location.href, userAgent: navigator.userAgent, diagnostics,
    });
    if (res && res.data && res.data.ok === true) return "ok";
    return "retry";
  } catch (err) {
    const code = String((err && err.code) || "").replace(/^functions\//, "");
    const reason = err && err.details && err.details.reason;
    if (code === "invalid-argument" && (reason === "too-long" || reason === "empty")) return { fatal: err.message };
    if (code === "resource-exhausted") return { fatal: err.message || "You've reached today's feedback limit. Please try again tomorrow." };
    if (code === "unauthenticated") return { auth: true };
    return "retry";
  }
}

function setBusy(on, label) {
  busy = on;
  sheet.classList.toggle("busy", on);
  if (on) { sendBtn.setAttribute("aria-busy", "true"); sendLabel.textContent = label || "Sending…"; }
  else sendBtn.removeAttribute("aria-busy");
  refresh();
}

function showSaved() { setSaved(true); try { savedEl.scrollIntoView({ block: "nearest" }); } catch (_) {} }

async function submit() {
  if (busy) return;
  const message = textarea.value.trim();
  const n = words(message);
  if (!n) { setStatus("Please write a message first.", "error"); textarea.focus(); return; }
  if (n > MAX_WORDS) { setStatus("Please keep it to " + MAX_WORDS + " words or fewer.", "error"); textarea.focus(); return; }
  const p = { type: typeInfo().subject, typeId: type, message, ts: Date.now() };
  setStatus("", ""); setSaved(false);
  setBusy(true, "Connecting…");
  try {
    try { await loadFirebase(); }
    catch (_) { writePending(p); showSaved(); return; }
    if (!user) {
      sendLabel.textContent = "Signing in…";
      let ok = false;
      try { ok = await signIn(); }
      catch (_) { setStatus("Google sign-in didn't complete. Please try again.", "error"); return; }
      if (!ok) return;
    }
    sendLabel.textContent = "Sending…";
    const out = await callFunction(p);
    if (out === "ok") { clearPending(); clearDraft(); showDone(); }
    else if (out === "retry") { writePending(p); showSaved(); }
    else if (out.fatal) { clearPending(); setStatus(out.fatal, "error"); textarea.focus(); }
    else { user = null; setStatus("Please sign in with Google to send feedback.", "error"); }
  } finally {
    setBusy(false);
  }
}

// Retry a saved note without any user action (panel opened, browser back online, next visit).
async function retryPending() {
  if (retrying || busy) return;
  const p = readPending();
  if (!p) return;
  retrying = true;
  if (isOpen()) setBusy(true, "Retrying…");
  try {
    try { await loadFirebase(); } catch (_) { return; }
    if (!user) return;            // needs a Google sign-in tap; the panel keeps the note
    const out = await callFunction(p);
    if (out === "ok") {
      clearPending(); clearDraft();
      if (isOpen()) { showDone(); } else { toast("Your saved feedback was sent. Thank you!"); }
    } else if (out !== "retry" && out.fatal) {
      clearPending();
      if (isOpen()) setStatus(out.fatal, "error");
    }
  } finally {
    retrying = false;
    if (isOpen()) setBusy(false);
  }
}

function showDone() {
  form.hidden = true;
  doneView.hidden = false;
  textarea.value = "";
  setStatus("", ""); setSaved(false);
  refresh();
  doneBtn.focus();
}

/* ---------- panel ---------- */
function focusables() {
  return [...sheet.querySelectorAll('button:not([disabled]), [href], textarea, input, [tabindex]:not([tabindex="-1"])')]
    .filter((el) => !el.closest("[hidden]") && el.offsetParent !== null);
}

function onKey(e) {
  if (sheet.hidden) return;
  if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); return; }
  if (e.key === "Tab") {
    const f = focusables(); if (!f.length) return;
    const first = f[0], last = f[f.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    e.stopPropagation();
    return;
  }
  if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && document.activeElement === textarea) {
    e.preventDefault(); submit(); return;
  }
  // Keep app-wide shortcuts ("/", arrows) from firing behind the panel.
  e.stopPropagation();
}

// On-screen keyboard: iOS shrinks only the visual viewport, so lift the sheet by the difference.
function syncViewport() {
  const vv = window.visualViewport;
  if (!vv) return;
  const kb = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
  document.documentElement.style.setProperty("--fb-kb", Math.round(kb) + "px");
  // Very little room left (landscape with the keyboard up): drop the chips so the text box fits.
  sheet.classList.toggle("tight", vv.height < 340);
}

function open() {
  if (isOpen()) return;
  lastFocus = document.activeElement;
  form.hidden = false;
  doneView.hidden = true;
  setStatus("", "");
  const pend = readPending();
  if (pend && !textarea.value.trim()) {
    textarea.value = pend.message;
    if (pend.typeId) selectType(pend.typeId);
  }
  setSaved(Boolean(pend));
  backdrop.hidden = false;
  sheet.hidden = false;
  openBtn.setAttribute("aria-expanded", "true");
  document.addEventListener("keydown", onKey, true);
  if (window.visualViewport) { visualViewport.addEventListener("resize", syncViewport); visualViewport.addEventListener("scroll", syncViewport); }
  syncViewport();
  requestAnimationFrame(() => { backdrop.classList.add("show"); sheet.classList.add("show"); });
  refresh();
  setTimeout(() => textarea.focus({ preventScroll: true }), 60);
  loadFirebase().then(() => { if (readPending()) retryPending(); }).catch(() => {});
}

function close() {
  if (!isOpen()) return;
  if (textarea.value.trim()) saveDraft(); else clearDraft();
  backdrop.classList.remove("show");
  sheet.classList.remove("show");
  openBtn.setAttribute("aria-expanded", "false");
  document.removeEventListener("keydown", onKey, true);
  if (window.visualViewport) { visualViewport.removeEventListener("resize", syncViewport); visualViewport.removeEventListener("scroll", syncViewport); }
  document.documentElement.style.removeProperty("--fb-kb");
  sheet.classList.remove("tight");
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  setTimeout(() => { if (!sheet.classList.contains("show")) { backdrop.hidden = true; sheet.hidden = true; } }, reduce ? 0 : 260);
  if (lastFocus && lastFocus.focus) lastFocus.focus({ preventScroll: true });
}

chips.forEach((c) => {
  c.addEventListener("click", () => selectType(c.dataset.type));
  c.addEventListener("keydown", (e) => {
    const i = chips.indexOf(c);
    if (e.key === "ArrowRight" || e.key === "ArrowDown") { e.preventDefault(); selectType(chips[(i + 1) % chips.length].dataset.type, true); }
    if (e.key === "ArrowLeft" || e.key === "ArrowUp") { e.preventDefault(); selectType(chips[(i + chips.length - 1) % chips.length].dataset.type, true); }
  });
});
textarea.addEventListener("input", () => { if (statusEl.dataset.kind === "error") setStatus("", ""); refresh(); });
textarea.addEventListener("focus", () => { setTimeout(() => { try { textarea.scrollIntoView({ block: "nearest" }); } catch (_) {} }, 320); });
form.addEventListener("submit", (e) => { e.preventDefault(); submit(); });
retryBtn.addEventListener("click", () => submit());
openBtn.addEventListener("click", open);
closeBtn.addEventListener("click", close);
backdrop.addEventListener("click", close);
doneBtn.addEventListener("click", close);
signOutBtn.addEventListener("click", async () => {
  if (!fb) return;
  try { await fb.authM.signOut(fb.auth); } catch (_) {}
  user = null; refresh();
});
window.addEventListener("online", () => { if (readPending()) retryPending(); });

window.BookBonsaiFeedback = { open, close, version: APP_VERSION, build: APP_BUILD };

restoreDraft();
selectType(type);
// Returning from a redirect sign-in: reopen the panel with the draft.
try {
  if (sessionStorage.getItem(DRAFT_KEY + "-reopen")) { sessionStorage.removeItem(DRAFT_KEY + "-reopen"); open(); }
} catch (_) {}
// A note saved on an earlier visit: try again quietly once the app has settled.
if (readPending() && navigator.onLine !== false) setTimeout(() => { retryPending(); }, 4000);
// Deep link: ?feedback opens the panel.
if (/[?&]feedback\b/.test(location.search)) open();
