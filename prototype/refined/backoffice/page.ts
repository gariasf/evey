// What the backoffice sections share: the page shell (style, section bar, the script that redraws
// in place and queues taps), the name filter, the line that says what is on hand or owned and
// changes it in one tap, the plan's stepper and the way to Week's picker. A section's own page and
// routes are in the file named after it.
import { html } from "hono/html";
import type { RecipeDocument } from "../../../server/recipe.ts";
import { multipliers } from "../../../server/store.ts";

export const sectionTitles = {
  week: "Week",
  shopping: "Shopping",
  kitchen: "Kitchen",
  recipes: "Recipes",
} as const;
export type Section = keyof typeof sectionTitles;

export function page(section: Section, body: unknown) {
  const links = Object.entries(sectionTitles).map(([name, title]) =>
    name === section
      ? html`<a href="/${name}" aria-current="page">${title}</a>`
      : html`<a href="/${name}">${title}</a>`,
  );
  return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>evey · ${sectionTitles[section]}</title>
<style>
:root { --tap-target: 44px; --accent: #0b6b58; --rule: #d9d9d9; --quiet: #5c5c5c; }
* { box-sizing: border-box; }
[hidden] { display: none !important; }
body { margin: 0 auto; max-width: 40rem; font: 17px/1.35 system-ui, sans-serif; color: #111; background: #fff; -webkit-text-size-adjust: 100%; }
main { padding: 0 1rem calc(var(--tap-target) + 3rem + env(safe-area-inset-bottom)); }
h1 { font-size: 1.5rem; margin: 1rem 0 0.5rem; }
h2 { font-size: 1.1rem; margin: 1.5rem 0 0.25rem; }
a { color: var(--accent); }
ul, ol { list-style: none; margin: 0; padding: 0; }
button, input, select, textarea { font: inherit; color: inherit; }
.quiet { color: var(--quiet); font-size: 0.9rem; }
nav { position: fixed; z-index: 2; left: 0; right: 0; bottom: 0; max-width: 40rem; margin: 0 auto; display: flex; background: #fff; border-top: 1px solid var(--rule); padding-bottom: env(safe-area-inset-bottom); }
nav a { flex: 1; display: grid; place-items: center; min-height: calc(var(--tap-target) + 4px); text-decoration: none; color: var(--quiet); font-weight: 600; font-size: 0.95rem; }
nav a[aria-current] { color: var(--accent); box-shadow: inset 0 3px var(--accent); }
.lines > li { display: flex; flex-wrap: wrap; align-items: center; column-gap: 0.4rem; border-bottom: 1px solid var(--rule); }
.line-text { flex: 1; min-width: 0; min-height: var(--tap-target); display: flex; flex-direction: column; justify-content: center; padding: 0.55rem 0; }
a.line-text, .line-link { color: inherit; text-decoration: none; }
.line-link { flex: 1; min-width: 0; display: flex; align-items: center; column-gap: 0.4rem; }
.chevron { width: 1.5rem; text-align: center; font-size: 1.5rem; color: var(--quiet); }
a.chevron { width: var(--tap-target); line-height: var(--tap-target); text-decoration: none; }
.text-link { display: inline-flex; align-items: center; min-height: var(--tap-target); }
.plan-control { display: flex; align-items: center; gap: 0.6rem; }
.read li { display: flex; align-items: baseline; gap: 0.6rem; padding: 0.45rem 0; border-bottom: 1px solid var(--rule); }
.amount { flex: none; width: 5.5rem; }
.number { flex: none; width: 1.6rem; color: var(--quiet); }
.detail { display: block; }
.on-hand { flex: none; margin-left: auto; color: var(--accent); font-size: 0.9rem; }
.ours { background: #f3f3f3; border-radius: 0.5rem; padding: 0.1rem 0.8rem; margin-top: 1.5rem; }
.below-line { flex-basis: 100%; display: flex; gap: 0.3rem; padding-bottom: 0.5rem; }
button, .control { min-width: var(--tap-target); min-height: var(--tap-target); padding: 0 0.7rem; border: 1px solid var(--rule); border-radius: 0.5rem; background: #fff; font-weight: 600; touch-action: manipulation; cursor: pointer; }
button:disabled { opacity: 0.35; }
.control { display: grid; place-items: center; text-decoration: none; color: inherit; }
.chips { display: flex; gap: 0.3rem; margin: 0.5rem 0; }
.chips a { flex: 1; }
.chips [aria-current] { border-color: var(--accent); color: var(--accent); }
.stepper { display: flex; align-items: center; }
.stepper button { padding: 0; font-size: 1.3rem; }
output { min-width: 2.4rem; text-align: center; font-weight: 600; }
input, select, textarea { width: 100%; min-height: var(--tap-target); padding: 0 0.7rem; border: 1px solid var(--rule); border-radius: 0.5rem; background: #fff; }
input[type="checkbox"] { flex: none; width: 1.5rem; min-height: 1.5rem; accent-color: var(--accent); }
textarea { min-height: 12rem; padding: 0.7rem; }
.prompt { min-height: 7rem; color: var(--quiet); font-size: 0.9rem; }
[role="alert"], .cooking { background: #fff3cd; padding: 0.6rem 0.8rem; border-radius: 0.5rem; margin: 0.6rem 0; }
.cooking { background: #e3f1ee; display: flex; align-items: center; gap: 0.6rem; }
.cooking span { flex: 1; }
h2.shop { position: sticky; top: 0; z-index: 1; background: #fff; margin-bottom: 0; padding: 0.4rem 0; border-bottom: 2px solid #111; }
.tick { flex: 1; min-width: 0; display: flex; align-items: center; gap: 0.6rem; padding: 0; border: 0; text-align: left; font-weight: inherit; }
.choice { flex: 1; min-width: 0; display: flex; align-items: center; gap: 0.6rem; }
.stays { position: sticky; top: 0; z-index: 1; background: #fff; padding: 0.5rem 0; }
.mark { flex: none; width: 1.5rem; height: 1.5rem; border: 2px solid var(--quiet); border-radius: 50%; display: grid; place-items: center; font-size: 0.85rem; color: #fff; }
[aria-pressed="true"] .mark { background: var(--accent); border-color: var(--accent); }
summary { min-height: var(--tap-target); display: flex; align-items: center; color: var(--quiet); cursor: pointer; }
form.stacked { display: grid; gap: 0.9rem; }
form.stacked label { display: grid; gap: 0.25rem; }
fieldset { min-width: 0; margin: 0; padding: 0.2rem 0.8rem 0.6rem; border: 1px solid var(--rule); border-radius: 0.5rem; }
legend { padding: 0 0.3rem; font-weight: 600; }
details label + label { margin-top: 0.9rem; }
.shop-fields { display: flex; gap: 0.3rem; }
.shown-last { order: 1; }
html:not([data-unreachable]) .as-of { display: none; }
</style>
<script>
addEventListener("pagereveal", (event) => {
  const direction = sessionStorage.getItem("direction");
  sessionStorage.removeItem("direction");
  if (direction) event.viewTransition?.types?.add(direction);
});
</script>
</head>
<body>
<nav>${links}</nav>
<main>
${body}
</main>
<script>
function applyFilter() {
  const search = document.querySelector("[data-filter]");
  if (!search) return;
  const text = sessionStorage.getItem(location.pathname) ?? "";
  if (search.value !== text) search.value = text;
  for (const line of document.querySelectorAll("[data-name]")) {
    line.hidden = !line.dataset.name.includes(text.toLowerCase());
  }
}
let fieldEdited = false;
document.addEventListener("input", (event) => {
  if (!event.target.matches("[data-filter]")) {
    fieldEdited = true;
    return;
  }
  sessionStorage.setItem(location.pathname, event.target.value);
  applyFilter();
});
function redrawFrom(drawnText) {
  const drawn = new DOMParser().parseFromString(drawnText, "text/html");
  const main = drawn.querySelector("main");
  if (!main) return false;
  for (const { id } of document.querySelectorAll("main details[open]")) {
    main.querySelector("#" + CSS.escape(id))?.setAttribute("open", "");
  }
  const swap = () => {
    document.querySelector("main").replaceWith(main);
    queuedTaps().forEach(showTap);
    applyFilter();
  };
  const before = places();
  swap();
  glideFrom(before);
  return true;
}
// Where every block of the page and every line in it stands, to glide each from there after a redraw.
function places() {
  const blocks = [...document.querySelectorAll("main h2, main .lines, main details, main .folds")]
    .filter((block) => !block.parentElement.closest("details, .folds"))
    .map((block) => ({ element: block, top: block.getBoundingClientRect().top }));
  const lines = new Map();
  for (const { element: block } of blocks) {
    if (!block.matches(".lines")) continue;
    for (const line of block.querySelectorAll("[data-line]")) {
      lines.set(line.dataset.line, { element: line, block, pressed: pressedIn(line), top: line.getBoundingClientRect().top });
    }
  }
  return { blocks, lines };
}
const pressedIn = (line) => line.querySelector('[name="tap"]')?.value;
function glideFrom(before) {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const after = places();
  const glide = (element, distance, raised = {}) => {
    if (Math.abs(distance) < 1) return;
    element.animate([{ ...raised, transform: "translateY(" + distance + "px)" }, { ...raised, transform: "none" }], {
      duration: 280,
      easing: "cubic-bezier(0.2, 0.8, 0.2, 1)",
    });
  };
  const movedBy = new Map();
  if (before.blocks.length === after.blocks.length) {
    after.blocks.forEach(({ element, top }, index) => {
      movedBy.set(element, before.blocks[index].top - top);
      glide(element, before.blocks[index].top - top);
    });
  }
  for (const [key, { element, block, top }] of after.lines) {
    const held = before.lines.get(key);
    if (held) glide(element, held.top - top - (movedBy.get(block) ?? 0), held.pressed === pressedIn(element) ? {} : { zIndex: 1 });
  }
}
document.addEventListener("click", (event) => {
  const link = event.target.closest("main a[href^='/']");
  if (!link || link.closest(".chips")) return;
  sessionStorage.setItem("direction", link.closest(".back") ? "back" : "deeper");
}, true);
// iOS shows a pressed state only on a page that listens for touches.
document.addEventListener("touchstart", () => {}, { passive: true });
// Queued taps are kept on the phone, as /shopping/taps takes them, until the server has answered them.
const tapQueueKey = "evey-queued-taps";
const answerWaitMs = 5000;
const onShoppingList = location.pathname === "/shopping";
const queuedTaps = () => JSON.parse(localStorage.getItem(tapQueueKey) ?? "[]");
const queueTaps = (taps) => localStorage.setItem(tapQueueKey, JSON.stringify(taps));
const unreachableMark = "data-unreachable";
function showTap(tap) {
  const [kind, ingredientKey] = tap.split(" ");
  const button = [...document.querySelectorAll('[name="tap"]')].find(
    ({ value }) => value === kind + " " + ingredientKey,
  );
  if (!button) return;
  const ticked = kind === "tick";
  button.value = (ticked ? "untick " : "tick ") + ingredientKey;
  button.setAttribute("aria-pressed", ticked);
  button.querySelector(".mark").textContent = ticked ? "✓" : "";
}
async function pageText(path) {
  const response = await fetch(path, { signal: AbortSignal.timeout(answerWaitMs) });
  if (!response.ok) throw new Error(path + " answered " + response.status);
  return response.text();
}
async function sendTapsAndRedraw() {
  const taps = queuedTaps();
  if (taps.length === 0 && !onShoppingList) return;
  try {
    if (taps.length > 0) {
      const response = await fetch("/shopping/taps", {
        method: "POST",
        body: new URLSearchParams(taps.map((tap) => ["tap", tap])),
        redirect: "manual",
        signal: AbortSignal.timeout(answerWaitMs),
      });
      if (response.type !== "opaqueredirect") throw new Error("the taps were not taken");
    }
    // The worker's kept list lacks these taps until it has read the list again, so they stay queued.
    const list = await pageText("/shopping");
    if (list.includes("<html " + unreachableMark)) throw new Error("the list is a kept copy");
    queueTaps(queuedTaps().filter((tap) => !taps.includes(tap)));
    document.documentElement.removeAttribute(unreachableMark);
    if (onShoppingList) redrawFrom(list);
    else if (!fieldEdited) redrawFrom(await pageText(location.href));
  } catch {
    document.documentElement.setAttribute(unreachableMark, "");
  }
}
let syncing = false;
let syncAgain = false;
async function syncTaps() {
  syncAgain = true;
  if (syncing) return;
  syncing = true;
  while (syncAgain) {
    syncAgain = false;
    await sendTapsAndRedraw();
  }
  syncing = false;
}
document.addEventListener("submit", async (event) => {
  const form = event.target;
  if (form.matches("[data-opens-next-page]")) return;
  event.preventDefault();
  if (form.matches("[data-queues-taps]")) {
    const tap = event.submitter.value + " " + Date.now();
    queueTaps([...queuedTaps(), tap]);
    showTap(tap);
    syncTaps();
    return;
  }
  let redrawn = false;
  if (event.submitter?.matches(".tick")) {
    const pressed = event.submitter.getAttribute("aria-pressed") !== "true";
    event.submitter.setAttribute("aria-pressed", pressed);
    event.submitter.querySelector(".mark").textContent = pressed ? "✓" : "";
  }
  try {
    const response = await fetch(event.submitter?.getAttribute("formaction") ?? form.action, {
      method: "POST",
      body: new URLSearchParams(new FormData(form, event.submitter)),
      redirect: "manual",
    });
    // A saved post redraws the page it was made on, never the page its redirect names.
    const drawn = response.type === "opaqueredirect" ? await fetch(location.href) : response;
    redrawn = redrawFrom(await drawn.text());
  } catch {}
  if (!redrawn) location.reload();
});
// navigator.clipboard is missing on http://, where the backoffice is.
document.addEventListener("click", (event) => {
  const button = event.target.closest("[data-copies]");
  if (!button) return;
  const field = document.getElementById(button.dataset.copies);
  field.focus();
  field.setSelectionRange(0, field.value.length);
  button.textContent = document.execCommand("copy") ? "Copied" : "Not copied: use the phone's own Copy";
});
// Going back restores the page as it was left, with a plan another page may have changed since.
addEventListener("pageshow", (event) => {
  const [navigation] = performance.getEntriesByType("navigation");
  if (event.persisted || navigation?.type === "back_forward") pageText(location.href).then(redrawFrom, () => location.reload());
});
if (onShoppingList) {
  addEventListener("online", syncTaps);
  addEventListener("offline", syncTaps);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") syncTaps();
  });
}
applyFilter();
queuedTaps().forEach(showTap);
if (queuedTaps().length > 0 || document.documentElement.hasAttribute(unreachableMark)) syncTaps();
navigator.serviceWorker?.register("/worker.js").catch(() => {});
</script>
</body>
</html>
`;
}

export function refused(section: Section, title: string, message: string) {
  return page(
    section,
    html`<h1>${title}</h1>
<p>${message}</p>
<p><a class="control" href="/${section}">Back to ${sectionTitles[section]}</a></p>`,
  );
}

export function byEnglishName(first: RecipeDocument, second: RecipeDocument) {
  return first.source.name.english.localeCompare(second.source.name.english);
}

export function nameFilter(listed: "recipes" | "ingredients") {
  return html`<input type="search" data-filter aria-label="Filter ${listed} by name" placeholder="Filter by name">`;
}

export function filterableNames({ source: { name } }: RecipeDocument) {
  return `${name.english} ${name.romaji}`.toLowerCase();
}

type TapButton = { tap: string; pressed: boolean; name: string; detail: string; aside?: unknown };

export function tapButton({ tap, pressed, name, detail, aside }: TapButton) {
  return html`<button class="tick" name="tap" value="${tap}" aria-pressed="${String(pressed)}"><span class="mark" aria-hidden="true">${pressed && "✓"}</span><span class="line-text"><span class="name">${name}</span> ${detail && html`<span class="quiet">${detail}</span>`}</span>${aside && html`<span class="aside">${aside}</span>`}</button>`;
}

// The − ×N + control of one recipe; a multiplier of 0 is a recipe that is not planned.
export function stepper(recipeId: string, multiplier: number, addsOnly = false) {
  const fewer =
    multiplier === 1
      ? html`<button formaction="/plan/remove" aria-label="Remove from the plan"><span class="bin" aria-hidden="true"></span></button>`
      : html`<button name="multiplier" value="${multiplier - 1}" aria-label="Once fewer">−</button>`;
  return html`<form method="post" action="/plan" class="stepper"><input type="hidden" name="recipe" value="${recipeId}">
${multiplier > 0 && html`${!addsOnly && fewer}<output>×${multiplier}</output>`}
<button name="multiplier" value="${multiplier + 1}" aria-label="${multiplier > 0 ? "Once more" : "Plan"}"${multipliers.includes(multiplier + 1) ? "" : " disabled"}>+</button></form>`;
}

export function weekPickerPath(withinMinutes: number | undefined) {
  return `/week${withinMinutes === undefined ? "" : `?within=${withinMinutes}`}#pick`;
}
