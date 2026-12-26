// PROTOTYPE (#296): writes every judged frame to frames/ as an 800×480 1-bit PNG.
import { mkdirSync, writeFileSync } from "node:fs";
import { encodePng } from "../../server/png.ts";
import { createRenderer } from "../../server/renderer.ts";
import { highlighted, judgedFrames } from "./frames.ts";

const outputDirectory = new URL("./frames/", import.meta.url);
mkdirSync(outputDirectory, { recursive: true });
const renderer = createRenderer();
for (const { name, screen, highlightedStop } of judgedFrames) {
  const frame = await renderer.render(screen);
  writeFileSync(
    new URL(`${name}.png`, outputDirectory),
    encodePng(highlighted(frame, highlightedStop)),
  );
  console.log(name, `stops=${frame.stops.length}`, JSON.stringify(frame.dataset));
}
await renderer.close();
