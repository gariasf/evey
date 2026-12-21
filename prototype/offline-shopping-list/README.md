# Offline shopping list prototype (#174)

A bare shopping list of made-up lines that answers [#174](https://github.com/gariasf/evey/issues/174): on the owner's iPhone, does a list opened at home open again in airplane mode, keep its ticks, and send them once back on the home Wi-Fi? It is throwaway: this branch is never merged, and what the answer calls for is built under #185.

## Serve it

On the Umbrel, as its own app, so umbrelOS puts the same HTTPS in front of it as in front of the backoffice (`docs/host.md`, "The backoffice is the app's page"). It runs evey's runtime image with `app/` mounted in, on port 8174, and shares nothing with evey.

```sh
cp -R prototype/offline-shopping-list/. <the app store's checkout>/guillem-evey-offline-list/
```

Commit and push the store, then install "evey offline list prototype" from the Umbrel's App Store, under Community App Stores. The list is at port 8174 of the Umbrel's `.local` name, over `https://`, and the log at `/log`. Uninstall the app and delete its folder from the store when the check is done.

On a Mac, for a browser that treats `127.0.0.1` as a secure context:

```sh
npm ci && node prototype/offline-shopping-list/app/serve.ts
```

## What it does

- **`app/worker.js`** keeps the last copy of `/`, `/other` and `/client.js` fetched while the server answered. It asks the server first, waits 3 s, and serves the kept copy when no answer comes.
- **`app/client.js`** queues every tick and every browser event in `localStorage`, each with the phone's time, and sends the queue on each new entry. What the server confirms leaves the queue. Ticks still waiting are drawn over the list.
- **`app/serve.ts`** logs each entry once, with the time it happened, the time it arrived and the scheme it came over. Every response is `Cache-Control: no-store`, so an offline open can only come from the worker or from Safari keeping the page alive, and `pageshow persisted=true` marks the second.
- **The lines under each page** say whether the page is a secure context, whether a worker controls it, and how much is waiting.
- **"Forget this phone's copy"**, on Another page, removes the worker, the kept pages and the queue, as clearing the site's data does. It is the reset between the two options.

## The owner's checks

Run once per option, in Safari outside Private Browsing. Option A installs nothing and taps through Safari's certificate warning. Option B first trusts the Umbrel's certificate authority on the iPhone, from the Umbrel's Settings, HTTPS access.

1. On the home Wi-Fi, open port 8174 of the Umbrel's `.local` name, over `https://`. The line under the list reads "secure context" and, after one reload, "worker in control".
2. Turn on airplane mode, with Wi-Fi off too. Close Safari and open the list again: at once, after an hour with the phone locked, and the next morning.
3. Tick five lines. Close Safari and open the list again: the five are ticked and "5 ticks waiting" shows.
4. Turn airplane mode off at home and open Another page: "0 ticks waiting" shows, and `/log` holds five `tick` lines whose `at=` is the time each was tapped.

## What the log holds

One line per entry: `tick <line> ticked|unticked` or `event <what>`, then `at=` (the phone's clock), `arrived=` (the server's) and `over=` (`http` or `https`). The `load` event carries the page, the scheme, `secure=`, `online=`, `controlled=` (a worker served this page), `standalone=` (opened from the Home Screen) and the browser's user agent. Other events: `worker registered` or `worker refused: <why>`, `storage persist granted=`, `pageshow persisted=`, `visibilitychange`, `online`, `offline`, `forgotten`.
