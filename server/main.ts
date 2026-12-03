import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";
import { createRenderer } from "./renderer.ts";

const port = 8021;
serve({ fetch: createApp(createRenderer()).fetch, port }, () => {
  console.log(`evey listening on port ${port}`);
});
