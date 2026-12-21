// The service worker of #174's prototype: keeps the last copy of each page fetched while the server
// answered, and serves that copy when it does not.
const cacheName = "evey-prototype-174";
const keptPaths = ["/", "/other", "/client.js"];
const serverWaitMs = 3000;

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(cacheName)
      .then((cache) => cache.addAll(keptPaths))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("fetch", (event) => {
  const { pathname } = new URL(event.request.url);
  if (event.request.method === "GET" && keptPaths.includes(pathname)) {
    event.respondWith(freshOrKept(pathname));
  }
});

async function freshOrKept(pathname) {
  const cache = await caches.open(cacheName);
  try {
    const response = await fetch(pathname, { signal: AbortSignal.timeout(serverWaitMs) });
    if (response.ok) await cache.put(pathname, response.clone());
    return response;
  } catch {
    return (await cache.match(pathname)) ?? Response.error();
  }
}
