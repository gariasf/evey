import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";
import { systemClock } from "./clock.ts";
import { createRenderer } from "./renderer.ts";
import { openLiveOrFixtureStore } from "./store.ts";

const store = openLiveOrFixtureStore(process.env.EVEY_LIVE_STORE_PATH);
const { terminal, backoffice } = createApp(createRenderer(), store, systemClock);
const listeners = [
  { name: "terminal", app: terminal, hostname: process.env.EVEY_TERMINAL_ADDRESS, port: 8021 },
  {
    name: "backoffice",
    app: backoffice,
    hostname: process.env.EVEY_BACKOFFICE_ADDRESS,
    port: 8022,
  },
];
for (const { name, app, hostname = "localhost", port } of listeners) {
  serve({ fetch: app.fetch, hostname, port }, () => {
    console.log(`evey ${name} listening on ${hostname}:${port}`);
  });
}
