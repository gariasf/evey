# Moving the server to the Umbrel

`host/wizard.sh` moves the evey server and its live store from the Mac to the owner's Umbrel, where evey runs as the app `guillem-evey` from the owner's community app store, [`gariasf/umbrel-community-app-store`](https://github.com/gariasf/umbrel-community-app-store). Run it once from the evey checkout on the Mac, and again whenever a stage fails, since finished stages pass on their own. How this way in was chosen is in [`research/umbrelos-host.md`](research/umbrelos-host.md).

## Run it

On the Mac, in the evey checkout:

```sh
bash host/wizard.sh
```

The steps on the Umbrel itself happen in its web UI, and the wizard says which. It checks from the Mac what it can reach: the terminal app on the Umbrel's `.local` name, the backoffice not answering on the Wi-Fi, and the terminal's boot finding the Umbrel over mDNS.

## What it leaves behind

| Where | Result |
|---|---|
| Umbrel apps | Tailscale, signed in with the phone's account; `guillem-evey` from the owner's community store, which needs Tailscale |
| The router | the Umbrel's LAN address reserved, since the terminal app binds to it |
| evey's app data | `data/live.sqlite`, copied from the Mac's `data/live.sqlite` |
| The terminal | its server name set to the Umbrel's `.local` name, with a token minted in the evey app's terminal |

## How the app runs

- **Host network.** The terminal app listens on port 8021 at the address of the interface holding the default route (`EVEY_TERMINAL_ADDRESS=default-route`), and the backoffice on 8022 at `tailscale0`'s address (`EVEY_BACKOFFICE_ADDRESS=tailscale0`). Either can also be a literal address or another interface's name.
- **Starting before Tailscale.** After a reboot the server can start before `tailscale0` has an address. It then exits, and the app's restart policy starts it again.
- **The launch port.** Umbrel opens an app on its manifest port, 8023, and forwards it to `127.0.0.1:8023` on every interface. The server answers there (`EVEY_LAUNCH_PORT`) with a redirect to the backoffice on the tailnet, so tapping evey on the Umbrel's home screen opens the backoffice from a phone with Tailscale on.
- **A new release** is a new `version` and image digest in the store's `docker-compose.yml`. The Umbrel shows it as an update, installed with Update.
- **Ports 8021 and 8022** are also the manifest ports of two other App Store apps. Installing either beside evey would clash.
