// PROTOTYPE (#296): serves the judged frames to the terminal, one per press, each after a title card.
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { encodePng } from "../../server/png.ts";
import { createRenderer } from "../../server/renderer.ts";
import { highlighted, judgedFrames } from "./frames.ts";
import { titleCard } from "./screens.ts";

const renderer = createRenderer();
const sequence: { name: string; png: Buffer<ArrayBuffer>; refreshKind: string }[] = [];
for (const { name, title, screen, highlightedStop } of judgedFrames) {
  const card = await renderer.render(await titleCard(title));
  const frame = highlighted(await renderer.render(screen), highlightedStop);
  sequence.push({ name: `${name} title`, png: encodePng(card), refreshKind: "partial" });
  sequence.push({ name, png: encodePng(frame), refreshKind: "full" });
}
await renderer.close();

let position = 0;
let framesServed = 0;
const app = new Hono()
  .post("/terminal", (context) => {
    const { name, png, refreshKind } = sequence[position];
    console.log(`serving ${name}`);
    position = (position + 1) % sequence.length;
    framesServed++;
    return context.body(png, 200, {
      "Content-Type": "image/png",
      "Frame-Id": `prototype${framesServed}`,
      "Refresh-Kind": refreshKind,
    });
  })
  .post("/show/:name", (context) => {
    const start = sequence.findIndex(({ name }) => name.startsWith(context.req.param("name")));
    if (start < 0) return context.text("no such frame\n", 404);
    position = start;
    return context.text(`next press shows ${sequence[start].name}\n`);
  });
serve({ fetch: app.fetch, port: 8021 }, () => console.log("prototype frames on port 8021"));
