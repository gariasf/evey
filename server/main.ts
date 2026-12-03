import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";
import { createRenderer } from "./renderer.ts";
import { openLiveOrFixtureStore } from "./store.ts";

const store = openLiveOrFixtureStore(process.env.EVEY_LIVE_STORE_PATH);
const port = 8021;
serve({ fetch: createApp(createRenderer(), store).fetch, port }, () => {
  console.log(`evey listening on port ${port}`);
});
