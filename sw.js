/* Book Bonsai Service Worker — v57 (shelf arrange: one hold = one move, the drop ends it; smooth drag on phone and spanned Duo) */
"use strict";

const VERSION = "v57";
const SHELL_CACHE = `tree-book-shell-${VERSION}`;
const DATA_CACHE = `tree-book-data-${VERSION}`;
// Intentionally NOT versioned: app.js stores Rowan MP3s in caches.open("tree-audio").
// Activate only deletes tree-book-* caches, so tree-audio survives SW bumps.

const SHELL_PATHS = [
  "./",
  "index.html",
  "styles.css",
  "motion.css",
  "app.js",
  "feedback.js",
  "diag.js",
  "motion.js",
  "posture.js",
  "posture.css",
  "manifest.webmanifest",
  "apple-touch-icon.png",
  "icons/icon.svg",
  "icons/icon-maskable.svg",
  "icons/favicon-32.png",
  "icons/icon-192.png",
  "icons/icon-512.png",
  "icons/icon-maskable-192.png",
  "icons/icon-maskable-512.png",
  "fonts/Pacifico-Regular.woff2",
  "fonts/Montserrat-Medium.woff2",
  "fonts/Montserrat-SemiBold.woff2",
  "explainer/promo-poster.jpg",
  "icons/shortcut-latest-96.png",
  "icons/shortcut-random-96.png",
  "icons/shortcut-continue-96.png"
];

const scoped = (rel) => new URL(rel, self.registration.scope).href;

function fetchWithTimeout(req, opts = {}, ms = 1400) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  return fetch(req, { ...opts, signal: ctrl.signal }).finally(() => clearTimeout(timer));
}

async function precacheBooksAndCovers() {
  const dataCache = await caches.open(DATA_CACHE);
  const booksUrl = scoped("books.json");
  try {
    const res = await fetch(booksUrl, { cache: "no-cache" });
    if (!res.ok) return;
    await dataCache.put(booksUrl, res.clone());
    const payload = await res.json();
    const covers = (payload.books || [])
      .map((b) => b && b.cover)
      .filter(Boolean)
      .map(scoped);
    await Promise.allSettled(
      covers.map(async (coverUrl) => {
        const hit = await dataCache.match(coverUrl);
        if (!hit) {
          const cRes = await fetch(coverUrl);
          if (cRes.ok) await dataCache.put(coverUrl, cRes);
        }
      })
    );
  } catch {
    // Best-effort warmup during install; runtime SWR handles retries.
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const shellCache = await caches.open(SHELL_CACHE);
      await shellCache.addAll(
        SHELL_PATHS.map((p) => new Request(scoped(p), { cache: "reload" }))
      );
      await precacheBooksAndCovers();
      // Activate immediately so Home Screen PWA picks up fixes on next launch
      await self.skipWaiting();
    })()
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      // Keep "tree-audio" (and any non tree-book-* buckets) across upgrades.
      const stale = names.filter(
        (n) => n.startsWith("tree-book-") && n !== SHELL_CACHE && n !== DATA_CACHE
      );
      const wasUpgrade = stale.length > 0;
      await Promise.all(stale.map((n) => caches.delete(n)));
      await self.clients.claim();

      if (wasUpgrade) {
        const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
        for (const client of clients) {
          client.postMessage({ type: "SW_UPDATED", version: VERSION });
          client.postMessage({ type: "BOOKS_UPDATED" });
        }
      }
    })()
  );
});

async function revalidateBooksJson(notifyOnDiff = true) {
  const dataCache = await caches.open(DATA_CACHE);
  const booksUrl = scoped("books.json");
  const prevRes = await dataCache.match(booksUrl);
  const prevText = prevRes ? await prevRes.clone().text() : null;

  let freshRes;
  try {
    freshRes = await fetch(booksUrl, { cache: "no-store" });
  } catch (err) {
    const cls = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const c of cls) c.postMessage({ type: "NETWORK_OFFLINE" });
    throw err;
  }
  if (!freshRes.ok) return prevRes;

  const freshText = await freshRes.clone().text();
  await dataCache.put(booksUrl, freshRes.clone());

  try {
    const parsed = JSON.parse(freshText);
    const covers = (parsed.books || [])
      .map((b) => b && b.cover)
      .filter(Boolean)
      .map(scoped);
    await Promise.allSettled(
      covers.map(async (coverUrl) => {
        if (!(await dataCache.match(coverUrl))) {
          const cRes = await fetch(coverUrl);
          if (cRes.ok) await dataCache.put(coverUrl, cRes);
        }
      })
    );
  } catch {
    // Ignore cover warmup parse errors
  }

  if (notifyOnDiff && prevText !== null && prevText !== freshText) {
    const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of clients) {
      client.postMessage({ type: "BOOKS_UPDATED" });
    }
  }
  return freshRes;
}

self.addEventListener("message", (event) => {
  const msg = event.data;
  if (!msg || typeof msg !== "object") return;
  if (msg.type === "SKIP_WAITING") {
    self.skipWaiting();
  } else if (msg.type === "CHECK_BOOKS") {
    event.waitUntil(revalidateBooksJson(true).catch(() => {}));
  }
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const scopeUrl = self.registration.scope;
  if (!request.url.startsWith(scopeUrl)) return;

  const relPath = request.url.slice(scopeUrl.length).split("?")[0].split("#")[0];

  // Video must hit the network so iOS Safari can use HTTP Range (206 Partial Content).
  // A cache-first full 200 breaks <video> playback. Do not respondWith — the browser
  // fetches past the service worker. Old cached MP4s die with the versioned cache.
  if (
    relPath.startsWith("explainer/") && relPath.endsWith(".mp4") ||
    relPath.startsWith("audio/") ||
    relPath.endsWith(".mp3") ||
    (request.headers.get("Range") || request.headers.get("range")) ||
    (request.destination === "video" || request.destination === "audio")
  ) {
    return;
  }

  // 1. Navigation requests: network-first (1.4s timeout) -> instant offline shell fallback
  if (request.mode === "navigate") {
    event.respondWith(
      (async () => {
        const shellCache = await caches.open(SHELL_CACHE);
        try {
          const fresh = await fetchWithTimeout(scoped("index.html"), { cache: "no-cache" }, 1400);
          if (fresh && fresh.ok) {
            await shellCache.put(scoped("./"), fresh.clone());
            await shellCache.put(scoped("index.html"), fresh.clone());
            return fresh;
          }
        } catch {
          const cls = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
          for (const c of cls) c.postMessage({ type: "NETWORK_OFFLINE" });
        }
        return (
          (await shellCache.match(scoped("./"))) ||
          (await shellCache.match(scoped("index.html"))) ||
          Response.error()
        );
      })()
    );
    return;
  }

  // 2. Core code assets (app.js, styles.css, manifest.webmanifest): network-first with fast cache fallback
  if (relPath === "app.js" || relPath === "styles.css" || relPath === "manifest.webmanifest") {
    event.respondWith(
      (async () => {
        const shellCache = await caches.open(SHELL_CACHE);
        try {
          const fresh = await fetchWithTimeout(request, { cache: "no-cache" }, 1400);
          if (fresh && fresh.ok) {
            await shellCache.put(scoped(relPath), fresh.clone());
            return fresh;
          }
        } catch {
          // Offline or slow connection: serve cached copy
        }
        return (
          (await shellCache.match(scoped(relPath))) ||
          (await shellCache.match(request, { ignoreSearch: true })) ||
          Response.error()
        );
      })()
    );
    return;
  }

  // 3. books.json: stale-while-revalidate + diff notification
  if (relPath === "books.json") {
    event.respondWith(
      (async () => {
        const dataCache = await caches.open(DATA_CACHE);
        const cached = await dataCache.match(scoped("books.json"));
        const networkUpdate = revalidateBooksJson(Boolean(cached)).catch(() => null);
        event.waitUntil(networkUpdate);
        if (cached) return cached;
        const fresh = await networkUpdate;
        return fresh || new Response(JSON.stringify({ books: [] }), {
          status: 503,
          headers: { "Content-Type": "application/json" }
        });
      })()
    );
    return;
  }

  // 4. Covers & screenshots: stale-while-revalidate
  if (relPath.startsWith("covers/") || relPath.startsWith("screenshots/")) {
    event.respondWith(
      (async () => {
        const dataCache = await caches.open(DATA_CACHE);
        const cached = await dataCache.match(request, { ignoreSearch: true });
        const networkFetch = fetch(request)
          .then((res) => {
            if (res && res.ok) dataCache.put(request, res.clone());
            return res;
          })
          .catch(() => null);
        event.waitUntil(networkFetch);
        return cached || (await networkFetch) || Response.error();
      })()
    );
    return;
  }

  // 5. Icons & static assets: cache-first with network fallback
  event.respondWith(
    (async () => {
      const shellCache = await caches.open(SHELL_CACHE);
      const cached = await shellCache.match(request, { ignoreSearch: true });
      if (cached) return cached;
      try {
        const res = await fetch(request);
        if (res && res.ok) {
          await shellCache.put(request, res.clone());
        }
        return res;
      } catch {
        return Response.error();
      }
    })()
  );
});
