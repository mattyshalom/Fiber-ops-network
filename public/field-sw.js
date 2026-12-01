/*
 * FiberOps field jobs: opens /field with no signal (2026-12-01).
 *
 * Keeps only the /field page (when signed in: it carries data-field-shell) and the app's own
 * scripts, styles and fonts under /_next/static/ (their names change with every release, so a kept
 * copy is never stale). Nothing from /api is kept here: the jobs are saved by the page itself in
 * IndexedDB and wiped on sign-out (lib/jobs/field-store.ts), which also deletes these caches.
 */
const CACHE = "fiberops-field-v1";
const PAGE = "/field";

self.addEventListener("install", () => self.skipWaiting());

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key.startsWith("fiberops-field-") && key !== CACHE) await caches.delete(key);
    await self.clients.claim();
  })());
});

const OFFLINE_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>FiberOps field jobs</title></head>
<body style="font:16px/1.5 system-ui,sans-serif;margin:0;padding:24px 16px;background:#fff;color:#111">
<h1 style="font-size:20px">No signal</h1><p>Your job list has not been saved on this phone yet. Open it once while you have signal; after that it opens without signal too.</p>
<p><a href="/field">Try again</a></p></body></html>`;

/** Keep the signed-in page (never the sign-in page). */
async function keepPage(response) {
  if (!response.ok || response.redirected) return;
  const text = await response.clone().text();
  if (!text.includes('data-field-shell="1"')) return;
  await (await caches.open(CACHE)).put(PAGE, new Response(text, { headers: { "content-type": "text/html; charset=utf-8" } }));
}

async function page(request) {
  try {
    const response = await fetch(request);
    await keepPage(response).catch(() => {});
    return response;
  } catch {
    const kept = await (await caches.open(CACHE)).match(PAGE);
    return kept ?? new Response(OFFLINE_HTML, { headers: { "content-type": "text/html; charset=utf-8" } });
  }
}

async function asset(request) {
  const cache = await caches.open(CACHE);
  const kept = await cache.match(request);
  if (kept) return kept;
  const response = await fetch(request);
  if (response.ok) await cache.put(request, response.clone()).catch(() => {});
  return response;
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (request.mode === "navigate" && url.pathname === PAGE) { event.respondWith(page(request)); return; }
  if (url.pathname.startsWith("/_next/static/")) event.respondWith(asset(request));
});

/** The page sends what it loaded before this worker ran: keep those, drop older releases' files, keep the page. */
self.addEventListener("message", (event) => {
  const data = event.data;
  if (!data || data.type !== "keep" || !Array.isArray(data.urls)) return;
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    const wanted = new Set(data.urls.filter((u) => typeof u === "string" && new URL(u).origin === self.location.origin && new URL(u).pathname.startsWith("/_next/static/")));
    for (const u of wanted) if (!(await cache.match(u))) await cache.add(u).catch(() => {});
    if (wanted.size) for (const req of await cache.keys()) { const p = new URL(req.url).pathname; if (p.startsWith("/_next/static/") && !wanted.has(req.url)) await cache.delete(req); }
    try { await keepPage(await fetch(PAGE, { credentials: "include" })); } catch { /* no signal now */ }
  })());
});
