// The page script of #174's prototype: registers the worker, queues ticks and browser events in
// localStorage, and sends the queue whenever the server answers.
const outboxKey = "evey-prototype-174-outbox";
const statusElement = document.getElementById("status");

function outbox() {
  return JSON.parse(localStorage.getItem(outboxKey) ?? "[]");
}

function queue(kind, text, tick = {}) {
  const entry = { id: `${Date.now()}-${Math.random()}`, at: Date.now(), kind, text, ...tick };
  localStorage.setItem(outboxKey, JSON.stringify([...outbox(), entry]));
  send();
}

async function send() {
  const entries = outbox();
  if (entries.length === 0) return;
  try {
    const response = await fetch("/outbox", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(entries),
    });
    if (!response.ok) return;
    const receivedIds = new Set(await response.json());
    localStorage.setItem(
      outboxKey,
      JSON.stringify(outbox().filter(({ id }) => !receivedIds.has(id))),
    );
    // Has the worker keep the list as the server now holds it.
    fetch("/").catch(() => {});
  } catch {
    // The server is out of reach: the queue waits.
  } finally {
    showStatus();
  }
}

function showStatus() {
  const entries = outbox();
  const ticksWaiting = entries.filter(({ kind }) => kind === "tick").length;
  statusElement.textContent = [
    isSecureContext ? "secure context" : "not a secure context, so no worker",
    navigator.serviceWorker?.controller ? "worker in control" : "no worker in control",
    `${ticksWaiting} ticks waiting`,
    `${entries.length} entries waiting`,
  ].join("\n");
}

if (location.protocol === "http:") {
  statusElement.insertAdjacentHTML(
    "beforebegin",
    `<p><a href="https://${location.host}${location.pathname}">Open this page over https</a></p>`,
  );
}

const asOf = document.getElementById("as-of");
if (asOf) {
  asOf.textContent = new Date(asOf.dateTime).toLocaleString("en-GB", {
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

for (const { line, ticked } of outbox().filter(({ kind }) => kind === "tick")) {
  const checkbox = document.querySelector(`[data-line="${line}"]`);
  if (checkbox) checkbox.checked = ticked;
}

document.addEventListener("change", ({ target }) => {
  const line = target.dataset.line;
  if (!line) return;
  queue("tick", `${line} ${target.checked ? "ticked" : "unticked"}`, {
    line,
    ticked: target.checked,
  });
});

document.getElementById("forget")?.addEventListener("click", async () => {
  for (const registration of (await navigator.serviceWorker?.getRegistrations()) ?? []) {
    await registration.unregister();
  }
  for (const name of (await globalThis.caches?.keys()) ?? []) await caches.delete(name);
  localStorage.removeItem(outboxKey);
  queue("event", "forgotten");
  location.reload();
});

queue(
  "event",
  `load ${location.pathname} ${location.protocol} secure=${isSecureContext} online=${navigator.onLine} controlled=${Boolean(navigator.serviceWorker?.controller)} standalone=${matchMedia("(display-mode: standalone)").matches} agent=${navigator.userAgent}`,
);

navigator.serviceWorker?.register("/worker.js").then(
  () => queue("event", "worker registered"),
  (error) => queue("event", `worker refused: ${error.message}`),
);
navigator.storage
  ?.persist()
  .then((granted) => queue("event", `storage persist granted=${granted}`));

addEventListener("pageshow", (event) => queue("event", `pageshow persisted=${event.persisted}`));
document.addEventListener("visibilitychange", () =>
  queue("event", `visibilitychange ${document.visibilityState}`),
);
addEventListener("online", () => queue("event", "online"));
addEventListener("offline", () => queue("event", "offline"));
