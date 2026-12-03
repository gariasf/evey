import { Hono } from "hono";
import { encodePng } from "./png.ts";
import type { Renderer } from "./renderer.ts";
import { emptySessionStart } from "./screens.ts";

export function createApp(renderer: Renderer) {
  return new Hono().post("/terminal", async (context) => {
    const frame = encodePng(await renderer.render(emptySessionStart));
    return context.body(frame, 200, { "Content-Type": "image/png" });
  });
}
