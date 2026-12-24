// The backoffice's service worker: keeps the shopping list as the server last answered it, and
// serves that copy, marked data-unreachable, when no answer comes or the answer is an error. Any other
// page that gets no answer leads to the list.
const cacheName = "evey-shopping-list";
const listPath = "/shopping";
const serverWaitMs = 3000;
const pageWaitMs = 6000;

async function freshList() {
  const response = await fetch(listPath, { signal: AbortSignal.timeout(serverWaitMs) });
  if (!response.ok) throw new Error(`the server answered ${response.status}`);
  const markedList = (await response.clone().text()).replace("<html", "<html data-unreachable");
  const cache = await caches.open(cacheName);
  await cache.put(
    listPath,
    new Response(markedList, { headers: { "Content-Type": "text/html; charset=UTF-8" } }),
  );
  return response;
}

async function freshOrKeptList() {
  try {
    return await freshList();
  } catch {
    const cache = await caches.open(cacheName);
    return (await cache.match(listPath)) ?? Response.error();
  }
}

async function pageOrList(request) {
  const noAnswer = new Promise((_resolve, reject) => setTimeout(reject, pageWaitMs));
  try {
    return await Promise.race([fetch(request), noAnswer]);
  } catch {
    return Response.redirect(listPath);
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(freshList().then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  if (new URL(event.request.url).pathname === listPath) event.respondWith(freshOrKeptList());
  else if (event.request.mode === "navigate") event.respondWith(pageOrList(event.request));
});
