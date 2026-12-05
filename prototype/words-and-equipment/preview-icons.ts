// PROTOTYPE (#77): writes the pictograms at 24 to 64 px to frames/icons-preview.png, to check the drawing.
import { mkdirSync, writeFileSync } from "node:fs";
import { encodePng } from "../../server/png.ts";
import { createRenderer } from "../../server/renderer.ts";
import { pictogram, pictogramNames } from "./icons.ts";

const sizes = [24, 32, 36, 48, 64];
const rows = pictogramNames
  .map((name) => `<tr>${sizes.map((size) => `<td>${pictogram(name, size)}</td>`).join("")}<td>${name}</td></tr>`)
  .join("");
const renderer = createRenderer();
const bitmap = await renderer.render(`<!doctype html><html><head><meta charset="utf-8"><style>
* { margin: 0; padding: 0; } html, body { width: 800px; height: 480px; background: #fff; font: 14px "DejaVu Sans"; }
td { padding: 2px 8px; vertical-align: middle; } svg { display: block; }
</style></head><body><table>${rows}</table></body></html>`);
mkdirSync(new URL("./frames/", import.meta.url), { recursive: true });
writeFileSync(new URL("./frames/icons-preview.png", import.meta.url), encodePng(bitmap));
await renderer.close();
