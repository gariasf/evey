// What the backoffice sections share: the page shell (style, section bar, the script that redraws
// in place, shows a list as it was left, queues taps and counts what is ticked to delete), the name filter, the line that says what is on hand or owned and
// changes it in one tap, the plan's stepper and the way to Week's picker. A section's own page and
// routes are in the file named after it.
import { html } from "hono/html";
import type { RecipeDocument } from "../recipe.ts";
import { multipliers } from "../store.ts";
import { timeToEatingLabel } from "../time-to-eating.ts";

export const sectionTitles = {
  week: "Week",
  shopping: "Shopping",
  kitchen: "Kitchen",
  recipes: "Recipes",
} as const;
export type Section = keyof typeof sectionTitles;

const groundColour = { light: "hsl(42 26% 93%)", dark: "hsl(36 12% 8%)" };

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
<meta name="color-scheme" content="light dark">
<meta name="theme-color" content="${groundColour.light}" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="${groundColour.dark}" media="(prefers-color-scheme: dark)">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="evey">
<link rel="apple-touch-icon" href="/icon.png">
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='30 31 120 120'%3E%3Crect x='30' y='31' width='120' height='120' rx='24' fill='%231d1a16'/%3E%3Cg fill='%23f2efe9'%3E%3Cpath d='M86 65V53a4 4 0 0 1 8 0v12z'/%3E%3Crect x='46' y='61' width='88' height='9' rx='4.5'/%3E%3Crect x='39' y='91' width='102' height='8' rx='4'/%3E%3Crect x='51' y='76' width='78' height='58' rx='5'/%3E%3C/g%3E%3C/svg%3E">
<title>evey · ${sectionTitles[section]}</title>
<style>
/* A sheet is a box a step lighter than the ground: a list, a group of folds, a set of fields. */
/* A block is a large surface that stands out: a main button, the session being cooked. */
/* A fill is a small one: a multiplier, what is chosen or ticked. */
:root { --tap-target: 44px; --bar-height: 54px; --rail-width: 88px; --press: hsl(40 22% 88%); --hover: hsl(42 28% 95%); --glide: cubic-bezier(0.2, 0.8, 0.2, 1); --corner: 6px; --ink: hsl(35 12% 10%); --block: var(--ink); --block-edge: var(--ink); --block-hover: hsl(35 10% 20%); --block-press: hsl(35 8% 28%); --on-block: #fff; --quiet-on-block: hsl(40 20% 80%); --fill: var(--ink); --on-fill: #fff; --quiet: hsl(35 8% 34%); --ground: ${groundColour.light}; --sheet: #fff; --bar: hsl(42 26% 97%); --warning: #fff3cd; --rule: hsl(38 16% 85%); --sheet-edge: hsl(38 12% 72%); --stepper-edge: var(--sheet-edge); --field-edge: hsl(35 7% 46%); --have: hsl(162 78% 25%); --danger: hsl(5 65% 39%); --select-arrow: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 12' fill='none' stroke='black' stroke-width='1.8' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M2.5 4.5 6 8l3.5-3.5'/%3E%3C/svg%3E"); }
@media (prefers-color-scheme: dark) {
  :root { --press: hsl(36 8% 22%); --hover: hsl(36 8% 18%); --ink: hsl(40 24% 90%); --block: hsl(36 9% 24%); --block-edge: var(--quiet); --block-hover: hsl(36 9% 29%); --block-press: hsl(36 9% 34%); --on-block: var(--ink); --quiet-on-block: var(--quiet); --fill: hsl(38 14% 72%); --on-fill: var(--ground); --quiet: hsl(38 10% 68%); --ground: ${groundColour.dark}; --sheet: hsl(36 9% 14%); --bar: hsl(36 10% 11%); --warning: hsl(42 48% 17%); --rule: hsl(36 8% 22%); --sheet-edge: hsl(36 8% 32%); --stepper-edge: var(--field-edge); --field-edge: hsl(36 7% 52%); --have: hsl(158 42% 58%); --danger: hsl(8 78% 70%); --select-arrow: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 12' fill='none' stroke='%23ece8df' stroke-width='1.8' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M2.5 4.5 6 8l3.5-3.5'/%3E%3C/svg%3E"); }
}
* { box-sizing: border-box; }
[hidden] { display: none !important; }
html { background: var(--ground); font-size: 17px; scroll-padding-bottom: calc(var(--bar-height) + env(safe-area-inset-bottom)); }
/* Only iOS has the property, and there the body font is the text size set on the phone. */
@supports (-webkit-touch-callout: none) { html { font: -apple-system-body; } }
body { margin: 0 auto; max-width: 40rem; font: 1rem/1.35 system-ui, sans-serif; color: var(--ink); -webkit-text-size-adjust: 100%; }
main { container: page / inline-size; padding: 0 12px calc(var(--bar-height) + 2.5rem + env(safe-area-inset-bottom)); overflow-wrap: anywhere; }
/* Columns are what a wide page puts side by side. */
.columns, .columns > section { display: contents; }
:where(main, .columns > section) > p { margin-left: 4px; margin-right: 4px; }
main > p:has(> button) { margin-left: 0; }
h1 { font-size: 1.76rem; line-height: 1.15; letter-spacing: -0.02em; margin: 1.25rem 4px 0.75rem; }
h2 { font-size: 1.18rem; line-height: 1.2; letter-spacing: -0.01em; margin: 1.75rem 4px 0.5rem; display: flex; align-items: baseline; }
.count { margin-left: auto; font-size: 0.82rem; font-weight: 400; letter-spacing: 0; color: var(--quiet); }
h1 .count { margin-left: 0.25rem; }
a { color: inherit; }
ul, ol { list-style: none; margin: 0; padding: 0; }
button, input, select, textarea { font: inherit; color: inherit; }
.quiet { color: var(--quiet); font-size: 0.82rem; line-height: 1.3; }
.text-link { display: inline-flex; align-items: center; min-height: var(--tap-target); }
.title-row { display: flex; align-items: center; justify-content: space-between; margin: 0.8rem 0 0.6rem; }
.title-row h1 { margin: 0 4px; }
.back { margin-top: 0.25rem; margin-bottom: 0; }
.back .text-link { text-decoration: none; font-weight: 500; }
.back + h1 { margin-top: 0; }
.under-title { margin-top: -0.35rem; line-height: 1.5; }
.under-title .text-link { display: inline-block; min-height: 0; padding: 14px 0; margin: -14px 0; }

nav { position: fixed; z-index: 2; left: 0; right: 0; bottom: 0; max-width: 40rem; margin: 0 auto; display: flex; background: var(--bar); border-top: 1px solid var(--sheet-edge); padding-bottom: env(safe-area-inset-bottom); }
nav a { flex: 1; min-width: 0; min-height: var(--bar-height); display: grid; place-items: center; align-content: center; gap: 0.1rem; text-decoration: none; color: var(--quiet); font-size: min(11.5px, 5.1vw); font-weight: 500; }
nav a[aria-current] { color: var(--ink); font-weight: 700; }
nav a::before { content: ""; width: 25px; height: 25px; background: currentColor; -webkit-mask: var(--icon) center / contain no-repeat; mask: var(--icon) center / contain no-repeat; }
nav a[href="/week"] { --icon: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.8' stroke-linejoin='round' stroke-linecap='round'%3E%3Crect x='3.5' y='5' width='17' height='15.5' rx='1.5'/%3E%3Cpath d='M8 3v4M16 3v4M3.5 10.5h17'/%3E%3C/svg%3E"); }
nav a[href="/week"][aria-current] { --icon: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.8' stroke-linejoin='round' stroke-linecap='round'%3E%3Cpath fill='black' d='M3.5 10.5h17v10h-17z'/%3E%3Crect x='3.5' y='5' width='17' height='15.5' rx='1.5'/%3E%3Cpath d='M8 3v4M16 3v4'/%3E%3C/svg%3E"); }
nav a[href="/shopping"] { --icon: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.8' stroke-linejoin='round' stroke-linecap='round'%3E%3Cpath d='M3.5 9.5h17l-1.8 11H5.300zM8 9.500l3-6M16 9.500l-3-6'/%3E%3C/svg%3E"); }
nav a[href="/shopping"][aria-current] { --icon: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.8' stroke-linejoin='round' stroke-linecap='round'%3E%3Cpath fill='black' d='M3.5 9.5h17l-1.8 11H5.3z'/%3E%3Cpath d='M8 9.500l3-6M16 9.500l-3-6'/%3E%3C/svg%3E"); }
nav a[href="/kitchen"] { --icon: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.8' stroke-linejoin='round' stroke-linecap='round'%3E%3Cpath d='M5 10h14v10H5zM2.500 13H5M19 13h2.500M4 7h16M12 7V4.500'/%3E%3C/svg%3E"); }
nav a[href="/kitchen"][aria-current] { --icon: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.8' stroke-linejoin='round' stroke-linecap='round'%3E%3Cpath fill='black' d='M5 10h14v10H5z'/%3E%3Cpath d='M2.500 13H5M19 13h2.500M4 7h16M12 7V4.500'/%3E%3C/svg%3E"); }
nav a[href="/recipes"] { --icon: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.8' stroke-linejoin='round' stroke-linecap='round'%3E%3Cpath d='M5 3.500h14v17H5zM9 8h6M9 12h6'/%3E%3C/svg%3E"); }
nav a[href="/recipes"][aria-current] { --icon: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.8' stroke-linejoin='round' stroke-linecap='round'%3E%3Cpath fill='black' fill-rule='evenodd' stroke='none' d='M4 2.600h16v18.800H4zM8.200 7v2h7.600V7zM8.200 11v2h7.600v-2z'/%3E%3C/svg%3E"); }

.lines, .read, .folds, fieldset, .plan-control { background: var(--sheet); border: 1px solid var(--sheet-edge); border-radius: var(--corner); }
.lines, .folds { overflow: hidden; }
.lines:empty { display: none; }
#picker > section:has(li):not(:has(li:not([hidden]))) { display: none; }
#picker p { margin: 0 4px; }
.lines > li { display: flex; flex-wrap: wrap; align-items: center; column-gap: 0.4rem; padding: 0 12px; border-bottom: 1px solid var(--rule); }
.lines > li:last-child, .read li:last-child { border-bottom: 0; }
.line-text { flex: 1; min-width: 0; min-height: 52px; display: flex; flex-direction: column; justify-content: center; padding: 0.45rem 0; }
.lines > li:has(> .stepper) > .line-text { flex-basis: 9rem; }
a.line-text, .line-link { text-decoration: none; }
.line-link { flex: 1; min-width: 0; display: flex; align-items: center; column-gap: 0.4rem; }
.name { font-weight: 500; line-height: 1.25; }
.aside { flex: none; max-width: 45%; margin-left: auto; padding-left: 0.6rem; text-align: right; font-size: 0.88rem; font-variant-numeric: tabular-nums; }
.chevron { width: 1.5rem; text-align: center; font-size: 1.41rem; color: var(--quiet); }
a.chevron { width: var(--tap-target); line-height: var(--tap-target); margin-right: -12px; text-decoration: none; }
.read { padding: 0 12px; }
.read li { display: flex; align-items: baseline; gap: 0.6rem; padding: 0.6rem 0; line-height: 1.3; border-bottom: 1px solid var(--rule); }
.amount { flex: none; width: 5rem; font-weight: 600; font-variant-numeric: tabular-nums; }
.number { flex: none; width: 1.2rem; }
.detail { display: block; }
.on-hand { flex: none; margin-left: auto; color: var(--have); font-size: 0.85rem; }
.ours { border: 1px dashed var(--field-edge); border-radius: var(--corner); padding: 0 12px 0.6rem; margin-top: 1.75rem; }
.ours .title-row { flex-wrap: wrap; margin: 0.4rem 0 0; }
.ours :is(h2, p) { margin: 0; }
/* Leaves room beside it for a link, and none for a sentence. */
.ours h2 { flex: 1 1 60%; }
.ours .read { background: none; border: 0; padding: 0; }

button, .control { min-width: var(--tap-target); min-height: var(--tap-target); padding: 0 0.7rem; border: 1px solid var(--field-edge); border-radius: var(--corner); background: var(--sheet); font-weight: 600; touch-action: manipulation; cursor: pointer; }
.control { display: grid; place-items: center; text-decoration: none; }
form.stacked > button, button[data-copies], .title-row .control { background: var(--block); border-color: var(--block-edge); color: var(--on-block); }
form.stacked > button, button[data-copies] { min-height: 48px; }
.title-row .control { padding: 0 1.1rem; }
button:disabled { opacity: 0.35; }
:focus-visible { outline: 2px solid var(--ink); outline-offset: -3px; }
:is(form.stacked > button, button[data-copies], .title-row .control, .cooking button):focus-visible { outline-color: var(--on-block); }
.chips [aria-current]:focus-visible { outline-color: var(--on-fill); }
:is(input[type="checkbox"], h1, h2):focus-visible { outline-offset: 2px; }
.chips { display: flex; margin: 0 0 0.5rem; border: 1px solid var(--field-edge); border-radius: var(--corner); overflow: hidden; background: var(--sheet); }
.chips a { flex: 1; min-width: 0; padding: 0; border: 0; border-radius: 0; background: none; font-size: 0.88rem; font-weight: 500; }
.chips a + a { border-left: 1px solid var(--rule); }
.chips a[aria-current] { background: var(--fill); color: var(--on-fill); }
.stepper { display: flex; align-items: center; margin-left: auto; }
.stepper button { padding: 0; border-color: var(--stepper-edge); background: var(--ground); font-size: 1.22rem; font-weight: 500; }
output, .times { background: var(--fill); color: var(--on-fill); border-radius: 2px; font-weight: 600; font-variant-numeric: tabular-nums; }
output { min-width: 2rem; margin: 0 0.25rem; padding: 0.1rem 0.35rem; text-align: center; }
.times { flex: none; margin-left: auto; padding: 0.05rem 0.35rem; font-size: 0.88rem; }
.bin { --icon: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M4 6.5h16M9 6.500V3.500h6v3M6 6.500l1 14h10l1-14M10 10.500v6M14 10.500v6'/%3E%3C/svg%3E"); display: block; width: 1.15rem; height: 1.15rem; margin: auto; background: currentColor; -webkit-mask: var(--icon) center / contain no-repeat; mask: var(--icon) center / contain no-repeat; }
.plan-control { display: flex; flex-wrap: wrap; align-items: center; gap: 0.6rem; padding: 0.4rem 0.6rem 0.4rem 12px; }
.plan-control b { font-weight: 500; }

.tick { flex: 1; min-width: 0; display: flex; align-items: center; gap: 0.6rem; margin-left: -12px; padding: 0 0 0 12px; border: 0; border-radius: 0; background: none; text-align: left; font-weight: inherit; }
.tick:only-child { margin-right: -12px; padding-right: 12px; }
.choice { flex: 1; min-width: 0; display: flex; align-items: center; gap: 0.6rem; }
.mark, input[type="checkbox"] { flex: none; width: 1.5rem; height: 1.5rem; border: 2px solid var(--field-edge); border-radius: 4px; display: grid; place-items: center; font-size: 0.8rem; color: var(--on-fill); }
input[type="checkbox"] { -webkit-appearance: none; appearance: none; min-height: 0; margin: 0; padding: 0; }
input[type="checkbox"]:checked { background: var(--fill); border-color: var(--fill); }
input[type="checkbox"]:checked::after { content: "✓"; }
input[type="checkbox"]:disabled { opacity: 0.4; }
.choice:has(:disabled) .name { color: var(--quiet); }
[aria-pressed="true"] .mark { background: var(--have); border-color: var(--have); }

/* An iPhone zooms into a focused field whose text is under 16px. */
input, select, textarea { font-size: max(1rem, 16px); width: 100%; min-height: var(--tap-target); padding: 0 0.7rem; border: 1px solid var(--field-edge); border-radius: var(--corner); background: var(--sheet); }
input[type="search"] { margin-bottom: 0.5rem; }
::placeholder { color: var(--quiet); opacity: 1; }
select { -webkit-appearance: none; appearance: none; padding-right: 2.2rem; text-overflow: ellipsis; background: var(--sheet) var(--select-arrow) right 0.8rem center / 0.8rem no-repeat; }
textarea { min-height: 12rem; padding: 0.7rem; }
.prompt { min-height: 7rem; color: var(--quiet); }
.note { min-height: 5rem; }
form.stacked { display: grid; gap: 0.9rem; }
form.stacked > p { margin: 0 4px; }
form.stacked > h2 { margin-bottom: 0; }
form.stacked label { display: grid; gap: 0.25rem; text-indent: 4px; }
form.stacked :is(label > *, fieldset label) { text-indent: 0; }
fieldset { min-width: 0; margin: 0; padding: 0.2rem 12px 0.7rem; }
/* Floated, a legend sits inside its box and not across the edge. */
legend { float: left; width: 100%; padding: 0.5rem 0 0.3rem; font-weight: 600; }
legend + * { clear: both; }
fieldset label + label { margin-top: 0.9rem; }
.shop-fields { display: flex; gap: 0.3rem; }
.shown-last { order: 1; }

summary { min-height: 48px; display: flex; align-items: center; font-weight: 500; list-style: none; cursor: pointer; }
summary::-webkit-details-marker { display: none; }
summary::after { content: ""; flex: none; width: 0.5rem; height: 0.5rem; margin: -0.2rem 0.35rem 0 0.8rem; border: solid var(--quiet); border-width: 0 2px 2px 0; transform: rotate(45deg); }
summary:not(:has(.count))::after { margin-left: auto; }
details[open] > summary::after { transform: rotate(-135deg) translate(-0.2rem, -0.2rem); }
.folds { margin-top: 0.5rem; }
main > .folds { margin-top: 1.75rem; }
h2 + .folds { margin-top: 0; }
.folds > details + details { border-top: 1px solid var(--rule); }
.folds > details > summary { padding: 0 12px; }
.folds > details[open] > summary { font-weight: 700; }
.folds > details > :is(p, .stacked) { margin-left: 12px; margin-right: 12px; }
.folds > details > :last-child:not(.lines, form:not(.stacked)) { margin-bottom: 12px; }
.folds > details > textarea { width: calc(100% - 24px); margin: 0 12px; }
.folds .stacked p { margin: 0; }
.folds .lines { border-width: 1px 0 0; border-radius: 0; }
.folds .stacked .lines { margin: 0 -12px; border-bottom-width: 1px; }
.folds .lines > li { padding-left: 24px; }
.folds .tick { margin-left: -24px; padding-left: 24px; }

[role="alert"], .cooking { padding: 0.6rem 0.6rem 0.6rem 0.9rem; border-radius: var(--corner); margin: 0.6rem 0; }
[role="alert"] { background: var(--warning); }
[role="alert"] > :first-child { margin-top: 0; }
[role="alert"] > :last-child { margin-bottom: 0; }
.cooking { display: flex; flex-wrap: wrap; align-items: center; gap: 0.6rem; background: var(--block); color: var(--on-block); }
.cooking span { flex: 1; display: grid; }
.cooking .quiet { color: var(--quiet-on-block); }
.cooking b { font-weight: 600; }
.cooking button { background: none; border-color: var(--quiet-on-block); }
h2.shop { position: sticky; top: 0; z-index: 1; background: var(--ground); margin: 1.25rem -12px 0; padding: 0.6rem 16px 0.5rem; }
section:first-child > h2.shop { margin-top: 0; }
h2.shop::after { content: ""; position: absolute; left: 12px; right: 12px; bottom: -1px; height: 1px; background: var(--sheet-edge); }
.stays { position: sticky; bottom: calc(var(--bar-height) + env(safe-area-inset-bottom)); background: var(--ground); padding: 0.6rem 0; }
.deletes { width: 100%; min-height: 48px; border-color: var(--danger); color: var(--danger); }
.deletes:disabled { opacity: 1; border-color: var(--sheet-edge); background: none; color: var(--quiet); }
html:not([data-unreachable]) .as-of { display: none; }

/* Text at twice its size: what sits beside a line goes under it. */
@container (max-width: 15rem) {
  .lines .stepper { margin-bottom: 0.4rem; }
  .chips { flex-wrap: wrap; }
  .chips a { flex: 1 1 3.5rem; }
  .cooking span { flex-basis: 100%; }
  .read li { flex-wrap: wrap; row-gap: 0.1rem; }
  .read li > span:not(.on-hand) { flex: 1 1 8rem; }
  .amount { width: 100%; }
  .amount:empty { display: none; }
}

button, summary, .control, a.line-text, .line-link, .chevron { -webkit-tap-highlight-color: transparent; -webkit-user-select: none; user-select: none; transition: background-color 0.2s; }
@media (hover: hover) {
  :is(button:where(:not(:disabled)), summary, a.chevron, :is(.chips, nav) a:where(:not([aria-current]))):hover, .lines > li:has(> :is(.line-link, a.line-text):hover) { background-color: var(--hover); }
  :is(form.stacked > button, .title-row .control, button[data-copies], .cooking button):hover { background-color: var(--block-hover); }
  .text-link:hover { text-decoration: underline; }
}
:is(button, summary, .chips a:where(:not([aria-current])), a.chevron):active, .lines > li:has(> :is(.line-link, a.line-text):active) { background-color: var(--press); transition-duration: 0s; }
:is(form.stacked > button, .title-row .control, button[data-copies], .cooking button):active { background-color: var(--block-press); }

@media (min-width: 60rem) {
  html { scroll-padding: 3.5rem 0 5rem; }
  body { max-width: none; padding-left: var(--rail-width); }
  nav { top: 0; right: auto; width: var(--rail-width); flex-direction: column; gap: 0.35rem; padding: 1.1rem 8px; border-top: 0; border-right: 1px solid var(--sheet-edge); }
  nav a { flex: none; min-height: 62px; border-radius: var(--corner); }
  nav a[aria-current] { background: var(--block); color: var(--on-block); }
  nav a[aria-current]:focus-visible { outline-color: var(--on-block); }
  main { max-width: 76rem; margin: 0 auto; padding: 0 32px 3rem; }
  main:not(:has(> .columns)) > *, main > :is(form.stacked, .folds) { max-width: 40rem; }
  .plan-control { width: fit-content; }
  .stays { bottom: 0; }
}
/* Measured in the text's own size, so large text keeps one column. The phone's page is never this wide. */
@container page (min-width: 42rem) {
  .columns { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 2rem; align-items: start; margin-top: 1rem; }
  .columns.recipe { grid-template-columns: minmax(0, 5fr) minmax(0, 7fr); }
  .columns.shops { grid-template-columns: repeat(auto-fit, minmax(min(17rem, 100%), 1fr)); gap: 1.5rem; }
  .columns.shops > section { max-width: 40rem; }
  .columns > section { display: block; container-type: inline-size; }
  .columns > section > h2:first-child { margin-top: 0; }
  .keeps-in-view { position: sticky; top: 1rem; max-height: calc(100vh - 2rem); overflow-y: auto; }
  /* A time picked above the list reloads Week at this heading, and the page's top holds the plan. */
  #pick { scroll-margin-top: 100vh; }
}

@media (prefers-reduced-motion: no-preference) {
  @view-transition { navigation: auto; }
  nav { view-transition-name: bar; }
  ::view-transition { pointer-events: none; background: var(--ground); }
  ::view-transition-group(bar) { z-index: 5; }
  ::view-transition-old(bar), ::view-transition-new(bar) { animation: none; mix-blend-mode: normal; }
  ::view-transition-old(root), ::view-transition-new(root) { animation-duration: 0.16s; }
}
@media (prefers-reduced-motion: no-preference) and (width < 60rem) {
  html:active-view-transition-type(deeper)::view-transition-new(root) { animation: from-right 0.32s var(--glide); }
  html:active-view-transition-type(deeper)::view-transition-old(root) { animation: to-left 0.32s var(--glide); }
  html:active-view-transition-type(back)::view-transition-new(root) { animation: from-left 0.32s var(--glide); }
  html:active-view-transition-type(back)::view-transition-old(root) { animation: to-right 0.32s var(--glide); z-index: 1; }
}
@keyframes from-right { from { transform: translateX(100%); } }
@keyframes to-left { to { transform: translateX(-25%); filter: brightness(0.92); } }
@keyframes from-left { from { transform: translateX(-25%); filter: brightness(0.92); } }
@keyframes to-right { to { transform: translateX(100%); } }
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
    if (text && !line.hidden) line.closest("details")?.setAttribute("open", "");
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
const foldsAndColumns = () => ({
  openFoldIds: [...document.querySelectorAll("main details[open]")].map(({ id }) => id),
  columnScrollsPx: [...document.querySelectorAll(".keeps-in-view")].map((column) => column.scrollTop),
});
function restoreFoldsAndColumns({ openFoldIds, columnScrollsPx }) {
  for (const id of openFoldIds) document.getElementById(id)?.setAttribute("open", "");
  document.querySelectorAll(".keeps-in-view").forEach((column, index) => { column.scrollTop = columnScrollsPx[index]; });
}
function redrawFrom(drawnText, scrollPx = scrollY) {
  const drawn = new DOMParser().parseFromString(drawnText, "text/html");
  const drawnMain = drawn.querySelector("main");
  if (!drawnMain) return false;
  const before = placesOfBlocksAndLines();
  const shown = foldsAndColumns();
  const held = focusHeld();
  // WebKit goes to the top of the page when main is replaced and, where the columns apply, when its content is.
  document.querySelector("main").replaceChildren(...drawnMain.childNodes);
  queuedTaps().forEach(showTap);
  applyFilter();
  showTickedCount();
  restoreFoldsAndColumns(shown);
  if (scrollY !== scrollPx) scrollTo(0, scrollPx);
  if (held) returnFocus(held);
  glideFrom(before);
  return true;
}
const linesIn = (region) => [...region.querySelectorAll("li:not([hidden])")];
// What a control does, in words that stay the same when its press changes its value.
function controlKey(control) {
  const { localName, name, value, form } = control;
  if (form?.matches(".stepper")) return (control === form.lastElementChild ? "more " : "fewer ") + form.querySelector("[type=hidden]").value;
  const acted = name === "tap" ? value.slice(value.indexOf(" ")) : localName === "button" ? value : "";
  return [localName, name, acted, form?.getAttribute("action"), control.getAttribute("href")].join("|");
}
// A list or fold whose lines change needs an id: it is where the focus is looked for after a redraw.
function focusHeld() {
  const control = document.activeElement;
  if (!control.matches("main :focus-visible")) return undefined;
  // On a touch screen a field given the focus again would bring its keyboard back.
  if (control.matches("input, textarea") && matchMedia("(pointer: coarse)").matches) return undefined;
  const region = control.parentElement.closest("main [id], main");
  const line = control.closest("li, .plan-control");
  return { regionId: region.id, key: controlKey(control), inPlanControl: line?.matches(".plan-control"), lineIndex: linesIn(region).indexOf(line) };
}
// The focus returns to the same control or, without it, to a place where a second press does nothing.
function returnFocus({ regionId, key, inPlanControl, lineIndex }) {
  const main = document.querySelector("main");
  const region = regionId ? document.getElementById(regionId) : main;
  const controls = [...(region?.querySelectorAll("a, summary, button, input:not([type=hidden]), select, textarea, [tabindex]") ?? [])];
  const control = controls.find((candidate) => controlKey(candidate) === key && candidate.checkVisibility());
  if (control && !control.disabled) return control.focus({ focusVisible: true });
  const lines = lineIndex >= 0 && region ? linesIn(region) : [];
  const heading = region?.previousElementSibling?.matches("h2") && region.previousElementSibling;
  const place = control?.parentElement ?? (inPlanControl ? main.querySelector(".plan-control") : lines[Math.min(lineIndex, lines.length - 1)]) ?? (heading || main.querySelector("h1"));
  if (!place) return;
  place.tabIndex = -1;
  place.focus({ focusVisible: true });
}
function placesOfBlocksAndLines() {
  const blocks = [...document.querySelectorAll("main h2, main .lines, main details, main .folds")]
    .filter((block) => !block.parentElement.closest("details, .folds"))
    .map((block) => ({ element: block, place: block.getBoundingClientRect() }));
  const lines = new Map();
  for (const { element: block } of blocks) {
    if (!block.matches(".lines")) continue;
    for (const line of block.querySelectorAll("[data-line]")) {
      lines.set(line.dataset.line, { element: line, block, pressed: pressedIn(line), place: line.getBoundingClientRect() });
    }
  }
  return { blocks, lines };
}
const pressedIn = (line) => line.querySelector('[name="tap"]')?.value;
function glideFrom(before) {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const after = placesOfBlocksAndLines();
  const easing = getComputedStyle(document.documentElement).getPropertyValue("--glide");
  const moveBetween = (earlier, later) => ({ x: earlier.left - later.left, y: earlier.top - later.top });
  const glide = (element, { x, y }, raised = {}) => {
    if (Math.abs(x) < 1 && Math.abs(y) < 1) return;
    element.animate([{ ...raised, transform: "translate(" + x + "px, " + y + "px)" }, { ...raised, transform: "none" }], {
      duration: 280,
      easing,
    });
  };
  const movedBy = new Map();
  if (before.blocks.length === after.blocks.length) {
    after.blocks.forEach(({ element, place }, index) => {
      const earlier = before.blocks[index].place;
      const wasHidden = earlier.height === 0;
      if (wasHidden) return;
      const move = moveBetween(earlier, place);
      movedBy.set(element, move);
      glide(element, move);
    });
  }
  for (const [key, { element, block, place }] of after.lines) {
    const earlier = before.lines.get(key);
    if (!earlier) continue;
    const move = moveBetween(earlier.place, place);
    const blockMove = movedBy.get(block) ?? { x: 0, y: 0 };
    glide(element, { x: move.x - blockMove.x, y: move.y - blockMove.y }, earlier.pressed === pressedIn(element) ? {} : { zIndex: 1 });
  }
}
// The way back is the page a "‹" names.
const wayBackKey = "way-back";
const leftPageKey = (path) => "left " + path;
const lineKey = (line) => line.dataset.line + " " + line.querySelector("a")?.getAttribute("href");
function rememberPage(link) {
  const line = link.closest("li");
  const shown = foldsAndColumns();
  const leftPage = { ...shown, scrollPx: scrollY, openedLineKey: line && lineKey(line) };
  sessionStorage.setItem(leftPageKey(location.pathname), JSON.stringify(leftPage));
  history.replaceState(shown, "");
}
const openedByBack = performance.getEntriesByType("navigation")[0]?.type === "back_forward";
function showAsLeft() {
  // The phone's own Back scrolls by itself, once the folds are open.
  if (openedByBack && history.state) restoreFoldsAndColumns(history.state);
  const isWayBack = sessionStorage.getItem(wayBackKey) === location.pathname;
  sessionStorage.removeItem(wayBackKey);
  const leftPage = JSON.parse(sessionStorage.getItem(leftPageKey(location.pathname)));
  if (!isWayBack || !leftPage) return;
  restoreFoldsAndColumns(leftPage);
  scrollTo(0, leftPage.scrollPx);
  const line = [...document.querySelectorAll("main li")].find((candidate) => lineKey(candidate) === leftPage.openedLineKey);
  line?.closest("details")?.setAttribute("open", "");
  line?.scrollIntoView({ block: "nearest" });
}
document.addEventListener("click", (event) => {
  const link = event.target.closest("a[href^='/']");
  if (!link || event.metaKey || event.ctrlKey || event.shiftKey) return;
  const staysOnPage = link.hash && link.pathname + link.search === location.pathname + location.search;
  if (staysOnPage) return;
  leaving = true;
  setTimeout(() => { leaving = false; }, answerWaitMs);
  rememberPage(link);
  sessionStorage.removeItem(wayBackKey);
  if (link.closest("nav, .chips")) return;
  const goesBack = link.closest(".back");
  sessionStorage.setItem("direction", goesBack ? "back" : "deeper");
  if (!goesBack) return;
  sessionStorage.setItem(wayBackKey, link.pathname);
  // The browser would scroll to the link's #pick after the page is shown as it was left.
  if (sessionStorage.getItem(leftPageKey(link.pathname))) link.setAttribute("href", link.pathname + link.search);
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
const oppositeKinds = { tick: "untick", untick: "tick", "put-on": "take-out", "take-out": "put-on", owned: "not-owned", "not-owned": "owned" };
function flipTapButton(button) {
  const [kind, ...names] = button.value.split(" ");
  button.value = [oppositeKinds[kind], ...names].join(" ");
  const pressed = button.getAttribute("aria-pressed") !== "true";
  button.setAttribute("aria-pressed", pressed);
  button.querySelector(".mark").textContent = pressed ? "✓" : "";
}
// A press made before the redraw then counts on from this one.
function showCount(form, count) {
  const [fewer, more] = form.querySelectorAll("button");
  form.querySelector("output").textContent = count;
  fewer.value = Math.max(count - 1, 0);
  more.value = count + 1;
}
function showTap(tap) {
  const [kind, ingredientKey] = tap.split(" ");
  const button = [...document.querySelectorAll('[name="tap"]')].find(
    ({ value }) => value === kind + " " + ingredientKey,
  );
  if (button) flipTapButton(button);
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
// Leaving cuts off what is being fetched, and a reload then would cancel the leaving.
let leaving = false;
let unansweredPosts = 0;
let refusalText;
let redrawsAsked = 0;
async function redrawOnceAnswered() {
  if (unansweredPosts > 0) return;
  const redraw = ++redrawsAsked;
  const refusal = refusalText;
  refusalText = undefined;
  try {
    // A saved post redraws the page it was made on, never the page its redirect names.
    const drawnText = refusal ?? (await pageText(location.href));
    if (unansweredPosts > 0 || redraw !== redrawsAsked) return;
    if (redrawFrom(drawnText, refusal === undefined ? scrollY : 0)) return;
  } catch {}
  if (!leaving) location.reload();
}
document.addEventListener("submit", async (event) => {
  const form = event.target;
  if (form.matches("[data-opens-next-page]")) {
    if (form.matches("[data-goes-back]")) sessionStorage.setItem(wayBackKey, document.querySelector(".back a").pathname);
    return;
  }
  event.preventDefault();
  if (form.matches("[data-queues-taps]")) {
    const tap = event.submitter.value + " " + Date.now();
    queueTaps([...queuedTaps(), tap]);
    showTap(tap);
    syncTaps();
    return;
  }
  const path = event.submitter?.getAttribute("formaction") ?? form.action;
  const body = new URLSearchParams(new FormData(form, event.submitter));
  if (event.submitter?.matches(".tick")) flipTapButton(event.submitter);
  if (event.submitter?.name === "count") showCount(form, Number(event.submitter.value));
  unansweredPosts++;
  try {
    // keepalive refuses a body over 64 KB, which a pasted recipe can be.
    const keepalive = !form.matches(".stacked");
    const response = await fetch(path, { method: "POST", body, redirect: "manual", keepalive });
    if (response.type !== "opaqueredirect") refusalText = await response.text();
  } catch {}
  unansweredPosts--;
  redrawOnceAnswered();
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
  leaving = false;
  if (!event.persisted && !openedByBack) return;
  if (onShoppingList) syncTaps();
  else redrawOnceAnswered();
});
if (onShoppingList) {
  addEventListener("online", syncTaps);
  addEventListener("offline", syncTaps);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") syncTaps();
  });
}
function showTickedCount() {
  const button = document.querySelector("[data-deletes-ticked]");
  if (!button) return;
  const count = button.form.querySelectorAll(":checked").length;
  button.disabled = count === 0;
  button.textContent =
    count === 0 ? "Tick what to delete" : "Delete " + count + (count === 1 ? " recipe" : " recipes");
}
document.addEventListener("change", showTickedCount);
addEventListener("pageshow", showTickedCount);
applyFilter();
showAsLeft();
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

export function nameFilter(listed: "recipes" | "ingredients") {
  return html`<input type="search" data-filter aria-label="Filter ${listed} by name" placeholder="Filter by name">`;
}

export function filterableNames({ source: { name } }: RecipeDocument) {
  return `${name.english} ${name.romaji}`.toLowerCase();
}

// `aside` is how much or how long, in the column at the right of the list.
type TapButton = {
  tap: string;
  pressed: boolean;
  name: string;
  detail?: string;
  aside?: string;
};

export function tapButton({ tap, pressed, name, detail, aside }: TapButton) {
  return html`<button class="tick" name="tap" value="${tap}" aria-pressed="${String(pressed)}"><span class="mark" aria-hidden="true">${pressed && "✓"}</span><span class="line-text"><span class="name">${name}</span> ${detail && html`<span class="quiet">${detail}</span>`}</span>${aside && html`<span class="aside">${aside}</span>`}</button>`;
}

// The − ×N + control of one recipe, ×N + where it only adds; a multiplier of 0 is a recipe that is
// not planned.
export function stepper(recipeId: string, multiplier: number, { addsOnly = false } = {}) {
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

export function recipeDetail(recipe: RecipeDocument) {
  return [timeToEatingLabel(recipe), recipe.additions.batchRating].filter(Boolean).join(" · ");
}
