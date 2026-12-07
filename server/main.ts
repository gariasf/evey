import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";
import { systemClock } from "./clock.ts";
import { listenAddress } from "./listen-address.ts";
import { createRenderer } from "./renderer.ts";
import { openLiveOrFixtureStore } from "./store.ts";

const store = openLiveOrFixtureStore(process.env.EVEY_LIVE_STORE_PATH);
const { terminal, backoffice } = createApp(createRenderer(), store, systemClock);
const listeners = [
  {
    name: "terminal",
    fetch: terminal.fetch,
    hostname: listenAddress(process.env.EVEY_TERMINAL_ADDRESS),
    port: 8021,
  },
  {
    name: "backoffice",
    fetch: backoffice.fetch,
    hostname: listenAddress(process.env.EVEY_BACKOFFICE_ADDRESS),
    port: Number(process.env.EVEY_BACKOFFICE_PORT ?? 8022),
  },
];
for (const { name, fetch, hostname, port } of listeners) {
  serve({ fetch, hostname, port }, () => {
    console.log(`evey ${name} listening on ${hostname}:${port}`);
  });
}
