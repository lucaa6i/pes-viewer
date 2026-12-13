/* Service Worker: macht den PES-Viewer offline nutzbar und nimmt geteilte Dateien entgegen (Android „Teilen an …“).
 * __BUILD__ ersetzt die CI beim Veröffentlichen durch den Commit – so bekommt jede Version einen eigenen Cache. */
const CACHE = "pes-viewer-__BUILD__";
const SHARE = "pes-viewer-share";
const ASSETS = [
  "./", "index.html", "manifest.webmanifest",
  "fonts/figtree-400.woff2", "fonts/figtree-600.woff2", "fonts/figtree-800.woff2",
  "icons/icon.svg", "icons/icon-192.png", "icons/icon-512.png", "icons/icon-maskable-512.png", "icons/apple-touch-icon.png"
];

self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith("pes-viewer-") && k !== CACHE && k !== SHARE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener("fetch", e => {
  const req = e.request, url = new URL(req.url);
  if (url.origin !== location.origin) return;
  if (req.method === "POST" && url.pathname.endsWith("/share-target")) { e.respondWith(receiveShare(req)); return; }
  if (req.method !== "GET") return;
  if (req.mode === "navigate") {
    // Seite: zuerst aus dem Netz (Updates kommen sofort an), offline aus dem Cache
    e.respondWith(fetch(req).then(res => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put("index.html", copy)); }
      return res;
    }).catch(() => caches.match("index.html")));
    return;
  }
  // Schriften, Icons, Manifest: Cache zuerst
  e.respondWith(caches.match(req, { ignoreSearch: true }).then(hit => hit || fetch(req)));
});

async function receiveShare(req) {
  try {
    const form = await req.formData(), f = form.get("file");
    if (f && typeof f !== "string") {
      const c = await caches.open(SHARE);
      await c.put("shared-file", new Response(f, { headers: { "Content-Type": f.type || "application/octet-stream", "X-File-Name": encodeURIComponent(f.name || "geteilt") } }));
    }
  } catch (err) { /* ohne Datei einfach die App öffnen */ }
  return Response.redirect(new URL("./?shared=1", self.registration.scope).href, 303);
}
