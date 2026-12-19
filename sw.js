// CryptoNexus offline helper (Dec 19 2026). Network first, so every update arrives at once;
// the saved copy is used only when there is no internet. Never touches the backend, Pi sign-in,
// /api/* or validation-key.txt: those requests go straight to the network as if this file didn't exist.
const C = "cn-v1";
self.addEventListener("install", e => {
  e.waitUntil(caches.open(C).then(c => c.addAll(["./", "icon-192.png"])).catch(() => {}).then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== C).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", e => {
  const r = e.request, u = new URL(r.url);
  if(r.method !== "GET" || u.origin !== location.origin || u.pathname.startsWith("/api/")) return;
  if(!(r.mode === "navigate" || /\.(png|json)$/.test(u.pathname)) || /validation-key/.test(u.pathname)) return;
  e.respondWith(fetch(r).then(res => {
    if(res.ok && !res.redirected && res.type === "basic"){
      const cp = res.clone(), key = r.mode === "navigate" && (u.pathname === "/" || u.pathname === "/index.html") ? "./" : r;
      caches.open(C).then(c => c.put(key, cp)).catch(() => {});
    }
    return res;
  }).catch(() => caches.match(r, {ignoreSearch: true}).then(m => m || (r.mode === "navigate" ? caches.match("./") : undefined)).then(m => m || Response.error())));
});
