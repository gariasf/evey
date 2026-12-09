import { dirname } from "node:path";
import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";
import { lastBackup, startNightlyBackup } from "./backup.ts";
import { systemClock } from "./clock.ts";
import { listenAddress } from "./listen-address.ts";
import { createRenderer } from "./renderer.ts";
import { openLiveOrFixtureStore } from "./store.ts";

const liveStorePath = process.env.EVEY_LIVE_STORE_PATH;
const store = openLiveOrFixtureStore(liveStorePath);
console.log(`evey time zone ${Intl.DateTimeFormat().resolvedOptions().timeZone}`);
const { terminal, backoffice } = createApp(createRenderer(), store, systemClock, () =>
  liveStorePath ? lastBackup(dirname(liveStorePath)) : undefined,
);
if (liveStorePath) startNightlyBackup(liveStorePath, systemClock);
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
