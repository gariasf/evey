# Moving the server to the Umbrel

`host/wizard.sh` moves the evey server and its live store from the Mac to the owner's Umbrel, where evey runs as the app `guillem-evey` from the owner's community app store, [`gariasf/umbrel-community-app-store`](https://github.com/gariasf/umbrel-community-app-store). Run it once from the evey checkout on the Mac, and again whenever a stage fails, since finished stages pass on their own. How this way in was chosen is in [`research/umbrelos-host.md`](research/umbrelos-host.md).

## Run it

On the Mac, in the evey checkout:

```sh
bash host/wizard.sh
```

The steps on the Umbrel itself happen in its web UI, and the wizard says which. It checks from the Mac what it can reach: the backoffice and the terminal app on the Umbrel's `.local` name, and the terminal's boot finding the Umbrel over mDNS.

## What it leaves behind

| Where | Result |
|---|---|
| Umbrel apps | `guillem-evey` from the owner's community store; Tailscale, optional, to reach the backoffice away from home |
| The router | the Umbrel's LAN address reserved, since the terminal app binds to it |
| evey's app data | `data/live.sqlite`, copied from the Mac's `data/live.sqlite` |
| The owner's private backup repo | a deploy key with write access, whose private half is evey's `data/backup-key`; the server pushes the store's dump to it each night at 03:00 in the container's time zone, and the backoffice warns once the last push is 3 days old |
| The terminal | its server name set to the Umbrel's `.local` name, with a token minted in the evey app's terminal |

## How the app runs

- **Host network.** The terminal app listens on port 8021 at the address of the interface holding the lowest-metric default route (`EVEY_TERMINAL_ADDRESS=default-route`). An address setting can also be a literal address or an interface's name.
- **The backoffice is the app's page.** umbrelOS opens an app on its manifest port, 8023, forwards that port on every interface to `127.0.0.1:8023`, and adds HTTPS in front. The backoffice listens there (`EVEY_BACKOFFICE_ADDRESS=127.0.0.1`, `EVEY_BACKOFFICE_PORT=8023`). It answers on the home Wi-Fi and, with the Umbrel's Tailscale app signed in, over Tailscale. It has no login, so anyone on the Wi-Fi can reach it.
- **A new release** is a new `version` and image digest in the store's `docker-compose.yml`. The Umbrel shows it as an update, installed with Update.
- **Port 8021** is also the manifest port of another App Store app. Installing it beside evey would clash.
