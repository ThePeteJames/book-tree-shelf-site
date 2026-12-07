/* Tree Book Service Worker — offline-first shell + stale-while-revalidate books & covers */
"use strict";

const VERSION = "v2";
const SHELL_CACHE = `tree-book-shell-${VERSION}`;
const DATA_CACHE = `tree-book-data-${VERSION}`;

const SHELL_PATHS = [
  "./",
  "index.html",
  "styles.css",
  "app.js",
  "manifest.webmanifest",
  "apple-touch-icon.png",
  "icons/icon.svg",
  "icons/icon-maskable.svg",
  "icons/favicon-32.png",
  "icons/icon-192.png",
  "icons/icon-512.png",
  "icons/icon-maskable-192.png",
  "icons/icon-maskable-512.png",
  "icons/shortcut-latest-96.png",
  "icons/shortcut-random-96.png",
  "icons/shortcut-continue-96.png"
];

const scoped = (rel) => new URL(rel, self.registration.scope).href;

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
      await shellCache.addAll(SHELL_PATHS.map(scoped));
      await precacheBooksAndCovers();

      // Activate immediately on first visit (zero controlled clients yet),
      // while letting subsequent SW updates wait for user confirmation toast.
      const controlled = await self.clients.matchAll({
        type: "window",
        includeUncontrolled: false
      });
      if (controlled.length === 0) {
        await self.skipWaiting();
      }
    })()
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(
        names
          .filter((n) => n.startsWith("tree-book-") && n !== SHELL_CACHE && n !== DATA_CACHE)
          .map((n) => caches.delete(n))
      );
      await self.clients.claim();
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

  // 1. Navigation requests: offline-first app shell
  if (request.mode === "navigate") {
    event.respondWith(
      (async () => {
        const shellCache = await caches.open(SHELL_CACHE);
        const cached =
          (await shellCache.match(scoped("./"))) ||
          (await shellCache.match(scoped("index.html")));
        const refresh = fetch(scoped("index.html"), { cache: "no-store" })
          .then(async (res) => {
            if (res && res.ok) {
              await shellCache.put(scoped("./"), res.clone());
              await shellCache.put(scoped("index.html"), res.clone());
            }
            return res;
          })
          .catch(async () => {
            const cls = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
            for (const c of cls) c.postMessage({ type: "NETWORK_OFFLINE" });
            return null;
          });
        event.waitUntil(refresh);
        return cached || (await refresh) || Response.error();
      })()
    );
    return;
  }

  // 2. books.json: stale-while-revalidate + diff notification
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

  // 3. Covers & screenshots: stale-while-revalidate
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

  // 4. App shell static assets: cache-first with network fallback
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
