/* Book Bonsai feedback panel (v52).
   Sends through the feedbackSubmit callable (Firebase Functions, us-central1), which holds the
   webhook secret server-side. No secret lives in this file. If the call fails for any reason other
   than the word cap or the daily limit, it opens a prefilled mailto to the feedback group. */
"use strict";

const APP_VERSION = "52";
const APP_BUILD = "20261214.1";
const FEEDBACK_EMAIL = "feedback-bonsai@googlegroups.com";
const MAX_WORDS = 200;
const SDK = "https://www.gstatic.com/firebasejs/13.5.1/";
const DRAFT_KEY = "bb-feedback-draft";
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
const acctEl = $("#fb-account");
const acctText = $("#fb-account-text");
const signOutBtn = $("#fb-signout");
const mailLink = $("#fb-mail");
const metaEl = $("#fb-meta");
const doneView = $("#fb-done");
const doneBtn = $("#fb-done-btn");
const closeBtn = $("#fb-close");

let type = "bug";
let fb = null;            // { auth, functions, mods } once loaded
let fbLoading = null;
let user = null;
let busy = false;
let lastFocus = null;

metaEl.textContent = "v" + APP_VERSION + " · build " + APP_BUILD;

function words(s) { const t = s.trim(); return t ? t.split(/\s+/u).length : 0; }
function typeInfo() { return TYPES.find((t) => t.id === type) || TYPES[0]; }
function subject() { return "[" + typeInfo().subject + "] v" + APP_VERSION + " (build " + APP_BUILD + ")"; }

function mailtoHref() {
  const msg = textarea.value.trim().slice(0, 1500);
  const body = msg + "\n\n—\nVersion: v" + APP_VERSION + " (build " + APP_BUILD + ")\nPage: " + location.href +
    "\nDevice: " + navigator.userAgent + (user && user.email ? "\nFrom: " + user.email : "");
  return "mailto:" + FEEDBACK_EMAIL + "?subject=" + encodeURIComponent(subject()) + "&body=" + encodeURIComponent(body);
}

function setStatus(msg, kind) {
  statusEl.textContent = msg || "";
  statusEl.dataset.kind = kind || "";
  statusEl.hidden = !msg;
}

function refresh() {
  const n = words(textarea.value);
  const over = n > MAX_WORDS;
  countEl.textContent = n + " / " + MAX_WORDS + " words";
  countEl.classList.toggle("over", over);
  countEl.classList.toggle("near", !over && n >= MAX_WORDS - 20);
  textarea.setAttribute("aria-invalid", over ? "true" : "false");
  sendBtn.disabled = busy || n === 0 || over;
  sheet.classList.toggle("signed-in", Boolean(user));
  acctEl.hidden = !user;
  if (user) acctText.textContent = "Sending as " + (user.email || "your Google account");
  if (!busy) sendLabel.textContent = user ? "Send feedback" : "Sign in with Google & send";
  sendBtn.classList.toggle("google", !user && !busy);
  mailLink.href = mailtoHref();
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

function fallbackToEmail(reason) {
  setStatus(reason + " Opening your email app so you can send it there instead.", "warn");
  mailLink.classList.add("emph");
  setTimeout(() => { location.href = mailtoHref(); }, 700);
}

async function submit() {
  if (busy) return;
  const message = textarea.value.trim();
  const n = words(message);
  if (!n) { setStatus("Please write a message first.", "error"); textarea.focus(); return; }
  if (n > MAX_WORDS) { setStatus("Please keep it to " + MAX_WORDS + " words or fewer.", "error"); textarea.focus(); return; }
  busy = true;
  sheet.classList.add("busy");
  sendBtn.disabled = true;
  sendBtn.setAttribute("aria-busy", "true");
  setStatus("", "");
  try {
    sendLabel.textContent = "Connecting…";
    try { await loadFirebase(); }
    catch (_) { fallbackToEmail("Couldn't reach Book Bonsai (are you offline?)."); return; }
    if (!user) {
      sendLabel.textContent = "Signing in…";
      let ok = false;
      try { ok = await signIn(); }
      catch (_) { setStatus("Google sign-in didn't complete. Please try again.", "error"); return; }
      if (!ok) { return; }
    }
    sendLabel.textContent = "Sending…";
    const call = fb.fnM.httpsCallable(fb.functions, "feedbackSubmit", { timeout: 25000 });
    const res = await call({
      type: typeInfo().subject, message, version: APP_VERSION, build: APP_BUILD,
      page: location.href, userAgent: navigator.userAgent,
    });
    if (!res || !res.data || res.data.ok !== true) throw Object.assign(new Error("bad response"), { code: "functions/internal" });
    clearDraft();
    showDone();
  } catch (err) {
    const code = String((err && err.code) || "").replace(/^functions\//, "");
    const reason = err && err.details && err.details.reason;
    if (code === "invalid-argument" && (reason === "too-long" || reason === "empty")) {
      setStatus(err.message, "error"); textarea.focus();
    } else if (code === "resource-exhausted") {
      setStatus(err.message || "You've reached today's feedback limit. Please try again tomorrow.", "error");
    } else if (code === "unauthenticated") {
      user = null; setStatus("Please sign in with Google to send feedback.", "error");
    } else {
      fallbackToEmail(code === "deadline-exceeded" ? "That took too long." : "We couldn't send that just now.");
    }
  } finally {
    busy = false;
    sheet.classList.remove("busy");
    sendBtn.removeAttribute("aria-busy");
    refresh();
  }
}

function showDone() {
  form.hidden = true;
  doneView.hidden = false;
  textarea.value = "";
  setStatus("", "");
  doneBtn.focus();
}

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

function syncViewport() {
  const vv = window.visualViewport;
  if (!vv) return;
  const kb = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
  sheet.style.setProperty("--fb-kb", kb + "px");
}

function open() {
  if (!sheet.hidden) return;
  lastFocus = document.activeElement;
  form.hidden = false;
  doneView.hidden = true;
  mailLink.classList.remove("emph");
  setStatus("", "");
  backdrop.hidden = false;
  sheet.hidden = false;
  openBtn.setAttribute("aria-expanded", "true");
  document.addEventListener("keydown", onKey, true);
  window.visualViewport && visualViewport.addEventListener("resize", syncViewport);
  requestAnimationFrame(() => { backdrop.classList.add("show"); sheet.classList.add("show"); });
  refresh();
  setTimeout(() => textarea.focus({ preventScroll: true }), 60);
  loadFirebase().catch(() => {});
}

function close() {
  if (sheet.hidden) return;
  if (textarea.value.trim()) saveDraft(); else clearDraft();
  backdrop.classList.remove("show");
  sheet.classList.remove("show");
  openBtn.setAttribute("aria-expanded", "false");
  document.removeEventListener("keydown", onKey, true);
  window.visualViewport && visualViewport.removeEventListener("resize", syncViewport);
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  setTimeout(() => { backdrop.hidden = true; sheet.hidden = true; }, reduce ? 0 : 260);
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
form.addEventListener("submit", (e) => { e.preventDefault(); submit(); });
openBtn.addEventListener("click", open);
closeBtn.addEventListener("click", close);
backdrop.addEventListener("click", close);
doneBtn.addEventListener("click", close);
signOutBtn.addEventListener("click", async () => {
  if (!fb) return;
  try { await fb.authM.signOut(fb.auth); } catch (_) {}
  user = null; refresh();
});

// Expose for tests and other entry points.
window.BookBonsaiFeedback = { open, close, version: APP_VERSION, build: APP_BUILD };

restoreDraft();
selectType(type);
// Returning from a redirect sign-in: reopen the panel with the draft.
try {
  if (sessionStorage.getItem(DRAFT_KEY + "-reopen")) { sessionStorage.removeItem(DRAFT_KEY + "-reopen"); open(); }
} catch (_) {}
// Deep link: ?feedback or #feedback opens the panel.
if (/[?&]feedback\b/.test(location.search)) open();
