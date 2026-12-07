import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";
import { systemClock } from "./clock.ts";
import { listenAddress } from "./listen-address.ts";
import { createRenderer } from "./renderer.ts";
import { openLiveOrFixtureStore } from "./store.ts";

const terminalAddress = listenAddress(process.env.EVEY_TERMINAL_ADDRESS);
const backofficeAddress = listenAddress(process.env.EVEY_BACKOFFICE_ADDRESS);
const terminalPort = 8021;
const backofficePort = 8022;
const store = openLiveOrFixtureStore(process.env.EVEY_LIVE_STORE_PATH);
const { terminal, backoffice } = createApp(createRenderer(), store, systemClock);
const listeners = [
  { name: "terminal", fetch: terminal.fetch, hostname: terminalAddress, port: terminalPort },
  {
    name: "backoffice",
    fetch: backoffice.fetch,
    hostname: backofficeAddress,
    port: backofficePort,
  },
];
if (process.env.EVEY_LAUNCH_PORT) {
  const backofficeUrl = `http://${backofficeAddress}:${backofficePort}/`;
  listeners.push({
    name: "launch",
    fetch: () => Response.redirect(backofficeUrl, 302),
    hostname: "127.0.0.1",
    port: Number(process.env.EVEY_LAUNCH_PORT),
  });
}
for (const { name, fetch, hostname, port } of listeners) {
  serve({ fetch, hostname, port }, () => {
    console.log(`evey ${name} listening on ${hostname}:${port}`);
  });
}
