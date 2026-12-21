// Prototype for #174: a bare shopping list of made-up lines that a service worker keeps for offline
// opens, with ticks queued on the phone. Runs beside the real server and shares nothing with it.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { html } from "hono/html";

const port = 8174;
const logPath = "data/prototype-174.log";

const lines = [
  { id: "carrots", shop: "Supermarket", name: "Carrots", amount: "300 g" },
  { id: "onions", shop: "Supermarket", name: "Onions", amount: "2 pc" },
  { id: "eggs", shop: "Supermarket", name: "Eggs", amount: "6 pc" },
  { id: "rice", shop: "Supermarket", name: "Rice", amount: "500 g" },
  { id: "butter", shop: "Supermarket", name: "Butter", amount: "50 g" },
  { id: "spinach", shop: "Supermarket", name: "Spinach", amount: "200 g" },
  { id: "tofu", shop: "Asian grocery", name: "Firm tofu", amount: "400 g" },
  { id: "miso", shop: "Asian grocery", name: "Miso", amount: "2 tbsp" },
  { id: "nori", shop: "Asian grocery", name: "Nori", amount: "4 sheets" },
  { id: "sesame", shop: "Asian grocery", name: "Sesame seeds", amount: "1 tbsp" },
];

// An outbox entry is one tick or one browser event, written on the phone when it happened.
type OutboxEntry = { id: string; at: number; kind: string; text: string; line?: string; ticked?: boolean };

const tickedLines = new Set<string>();
const receivedEntryIds = new Set<string>();

function log(line: string) {
  console.log(line);
  appendFileSync(logPath, `${line}\n`);
}

function page(title: string, body: unknown) {
  return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
body { max-width: 40rem; margin: 0 auto; padding: 1rem; font: 1.1rem/1.4 system-ui, sans-serif; }
nav { display: flex; gap: 1rem; }
ul { list-style: none; padding: 0; }
li { border-bottom: 1px solid #ccc; }
label { display: flex; gap: 0.8rem; align-items: center; padding: 0.7rem 0; }
input[type="checkbox"] { width: 1.6rem; height: 1.6rem; }
button { font: inherit; padding: 0.4rem 0.6rem; }
.meta, #status { color: #555; font-size: 0.95rem; white-space: pre-wrap; }
</style>
</head>
<body>
<nav><a href="/">Shopping</a><a href="/other">Another page</a></nav>
${body}
<p id="status"></p>
<script src="/client.js"></script>
</body>
</html>
`;
}

const app = new Hono();

app.use(async (context, next) => {
  await next();
  context.header("Cache-Control", "no-store");
});

app.get("/", (context) => {
  const shops = Object.entries(Object.groupBy(lines, ({ shop }) => shop));
  return context.html(
    page(
      "Shopping",
      html`<h1>Shopping</h1>
<p class="meta">as of <time id="as-of" datetime="${new Date().toISOString()}"></time></p>
${shops.map(
  ([shop, shopLines = []]) => html`<h2>${shop}</h2>
<ul>${shopLines.map(
    ({ id, name, amount }) =>
      html`<li><label><input type="checkbox" data-line="${id}" ${tickedLines.has(id) ? "checked" : ""}>${name} <span class="meta">${amount}</span></label></li>`,
  )}</ul>`,
)}`,
    ),
  );
});

app.get("/other", (context) =>
  context.html(
    page(
      "Another page",
      html`<h1>Another page</h1>
<p>Stands in for any backoffice page: opening it at home sends what the phone holds.</p>
<p><button id="forget">Forget this phone's copy</button></p>
<p class="meta">Removes the worker, the kept pages and the waiting ticks, as clearing the site's data does.</p>`,
    ),
  ),
);

for (const script of ["client.js", "worker.js"]) {
  app.get(`/${script}`, (context) =>
    context.body(readFileSync(new URL(script, import.meta.url)), 200, {
      "Content-Type": "text/javascript",
    }),
  );
}

app.post("/outbox", async (context) => {
  const arrivedAt = new Date().toISOString();
  const scheme = context.req.header("x-forwarded-proto") ?? "http";
  const entries: OutboxEntry[] = await context.req.json();
  for (const entry of entries) {
    if (receivedEntryIds.has(entry.id)) continue;
    receivedEntryIds.add(entry.id);
    if (entry.kind === "tick" && entry.line !== undefined) {
      if (entry.ticked) tickedLines.add(entry.line);
      else tickedLines.delete(entry.line);
    }
    const text = String(entry.text).replace(/\s+/g, " ").slice(0, 400);
    log(`${entry.kind} ${text} at=${new Date(entry.at).toISOString()} arrived=${arrivedAt} over=${scheme}`);
  }
  return context.json(entries.map(({ id }) => id));
});

app.get("/log", (context) => context.text(existsSync(logPath) ? readFileSync(logPath, "utf8") : ""));

mkdirSync("data", { recursive: true });
serve({ fetch: app.fetch, hostname: "127.0.0.1", port }, () => {
  log(`prototype listening on 127.0.0.1:${port} at=${new Date().toISOString()}`);
});
