# Moving the server to the Umbrel

`host/wizard.sh` moves the evey server and its live store from the Mac to the owner's Umbrel, where evey runs as the app `guillem-evey` from the owner's community app store, [`gariasf/umbrel-community-app-store`](https://github.com/gariasf/umbrel-community-app-store). Run it once from the evey checkout on the Mac, and again whenever a stage fails, since finished stages pass on their own. How this way in was chosen is in [`research/umbrelos-host.md`](research/umbrelos-host.md). How the owner's assistant reaches evey there from the internet is in [The assistant's way in](#the-assistants-way-in).

## Run it

On the Mac, in the evey checkout:

```sh
bash host/wizard.sh
```

The steps on the Umbrel itself happen in its web UI, and the wizard says which. It checks from the Mac what it can reach: the backoffice and the terminal app on the Umbrel's `.local` name, and the terminal's boot finding the Umbrel over mDNS.

## What it leaves behind

| Where | Result |
|---|---|
| Umbrel apps | `guillem-evey` from the owner's community store |
| The router | the Umbrel's LAN address reserved, since the terminal app binds to it |
| evey's app data | `data/live.sqlite`, copied from the Mac's `data/live.sqlite` |
| The owner's private backup repo | a deploy key with write access, whose private half is evey's `data/backup-key`; the server pushes the store's dump to it each night at 03:00 in the home's time zone, and the backoffice warns once the last push is 3 days old |
| The terminal | its server name set to the Umbrel's `.local` name, with a token minted in the evey app's terminal |

## How the app runs

- **Host network.** The terminal app listens on port 8021 at the address of the interface holding the lowest-metric default route (`EVEY_TERMINAL_ADDRESS=default-route`). An address setting can also be a literal address or an interface's name.
- **The backoffice is the app's page.** umbrelOS opens an app on its manifest port, 8023, forwards that port on every interface to `127.0.0.1:8023`, and adds HTTPS in front. The backoffice listens there (`EVEY_BACKOFFICE_ADDRESS=127.0.0.1`, `EVEY_BACKOFFICE_PORT=8023`). It answers on the home Wi-Fi only: away from home it is not reached (ADR 0004). It has no login, so anyone on the Wi-Fi can reach it.
- **The assistant's listener** answers `/mcp` on port 8025 and nothing else, and refuses every call without the assistant's key (ADR 0011). The store's compose file turns it on with `EVEY_MCP_ADDRESS=default-route`, which takes the same values as `EVEY_TERMINAL_ADDRESS`; without it nothing listens. Its log has one line per call, with the time, the tool and whether the call was refused. umbrelOS keeps at most 100 MB of an app's log and drops the oldest ([its Docker settings](https://github.com/getumbrel/umbrel/blob/2.1.1/packages/os/overlay/etc/docker/daemon.json)), so a flood of refused calls can't fill the disk.
- **The assistant's key** is made in the evey app's terminal with `node server/assistant-key.ts`, which prints it once; the store keeps only its hash. To replace it, run the command again: the key before it stops working at once, with no restart. On the Mac, `npm run assistant-key` does the same for the store there.
- **The shopping list opens away from home** on an iPhone, from `https://` on the Umbrel's address and port 8023. Set it up once at home: open `/shopping` there, tap through Safari's certificate warning, then Share, Add to Home Screen, and open it once from its icon. The icon keeps a list and ticks of its own, apart from Safari's, so use one of the two. Not yet seen: whether the icon opens under the Umbrel's own certificate; if it does not, bookmark the page in Safari. The app's icon on the Umbrel opens `http://`, where a browser keeps no page, and `https://` on the `.local` name stalls on the iPhone (#174).
  - **Each trip:** open the list at home before leaving. Away, it says when it is from ("as of Sat 10:12") and keeps the ticks made on it. They are sent when any backoffice page opens at home from the same `https://` address; a page on `http://` does not see them. Safari may clear what a site keeps after 7 to 30 days of use without a tap on it (`docs/research/offline-shopping-list-ios.md`), so ticks left waiting that long can be lost.
  - **The Umbrel's address has to stay the same,** so reserve it on the router. Under a new address the list is opened and added again, and ticks still waiting under the old one stay there.
  - **If the list still says "as of" at home,** open Week from it. Safari may want its warning tapped through again once umbrelOS has replaced the certificate, and it cannot ask from the kept list. Not seen yet.
- **A new release** is a new `version` in the store's `umbrel-app.yml` and a new image digest in its `docker-compose.yml`. CI's `publish` job commits both when a merge to `main` changes the runtime image's sources, with the subjects of the commits that changed them as the release notes. It pushes with the store's write deploy key `evey publish job`, held as the Actions secret `STORE_DEPLOY_KEY`. The Umbrel shows the release as an update within 5 minutes, installed with Update.
- **The home's time zone** is evey's `TZ` variable, set on the Umbrel and never in the public app store's compose file, since a zone name says roughly where the home is (ADR 0001). The days fresh food comes in and leaves, the nightly dump's 03:00, and the terminal's "as of" stamp and a sleeping timer's end time follow it. umbrelOS gives an app no time zone of its own, so without `TZ` they follow UTC. Set it once in evey's Settings, from its icon's menu: Advanced › Environment variables › Add custom variable, for `server`, named `TZ`, with the zone's IANA name as its value, such as `Europe/Paris` (umbrelOS 2.0 or later). Saving restarts evey, and its log's `evey time zone …` line names the zone in use.
- **Port 8021** is also the manifest port of another App Store app. Installing it beside evey would clash.

## The assistant's way in

The owner's assistant reaches `/mcp` from the internet through the Cloudflare Tunnel app on the Umbrel. The public address and the keys never go in this repo, an issue or the app store.

1. **Two-factor login.** In the Cloudflare dashboard, My Profile › Authentication shows it is on. Whoever controls that account controls the way in.
2. **The route.** Networking › Tunnels, the Umbrel's tunnel, Routes › Add route › Published application. Choose a hostname, and as its Service URL give `http://`, the Umbrel's address and `:8025`. evey's log names that address in its line `evey mcp listening on …`. It has to be the number: inside the tunnel app, `localhost` is its own container and the Umbrel's `.local` name is Docker's bridge, and evey listens on neither. With either, the public address answers `502`.
3. **Browser Integrity Check** refuses the assistant's client with `403` and error 1010 until a rule skips it. Security › Security rules › Create rule › Custom rules, with the expression `(http.host eq "<hostname>" and http.request.uri.path eq "/mcp")`, the action Skip, and only Browser Integrity Check ticked among what to skip.
4. **Bot Fight Mode** can't be skipped for one path. If it ever refuses the assistant (Security › Analytics › Events names it), it has to be off for the whole domain: Security › Settings › Bot traffic.
5. **Two keys,** each from `node server/assistant-key.ts` in the evey app's terminal. The second replaces the first.
6. **The check,** from the evey checkout on the Mac. Each `read` waits for a paste and shows nothing:

   ```sh
   (
     printf 'Address, with https://: '; read -rs EVEY_PUBLIC_ADDRESS; echo
     printf 'First key: '; read -rs EVEY_REPLACED_KEY; echo
     printf 'Second key: '; read -rs EVEY_ASSISTANT_KEY; echo
     export EVEY_PUBLIC_ADDRESS EVEY_REPLACED_KEY EVEY_ASSISTANT_KEY
     npm run --silent check-public-address
   )
   ```

   It prints one line per check, without the address or a key, and exits 1 if any fails. It uses up the minute's allowance without a key, so wait a minute before running it again.
7. **The assistant** gets the address ending in `/mcp`, and the second key as its bearer token.

## Restore drill

Untested on the Umbrel: #97's drill ran on the Mac only (2026-12-09), with the dump from a fresh clone of the private backup repo. The steps below restore the last dump the server pushed, `data/backup/store.sql`, into a fresh container beside the app, and compare the two stores. The app must run a release with `restore` and `counts` (#97), installed with Update. In the Umbrel's Settings › Advanced settings › Terminal › umbrelOS, where `sudo` asks for the Umbrel's password:

```sh
live=$(sudo docker ps --quiet --filter label=com.docker.compose.project=guillem-evey)
image=$(sudo docker inspect --format '{{.Config.Image}}' "$live")
drill=$(mktemp -d)
sudo cp ~/umbrel/app-data/guillem-evey/data/backup/store.sql "$drill/"
run_drill() { sudo docker run --rm --mount type=bind,source="$drill",target=/app/data --env EVEY_LIVE_STORE_PATH=/app/data/live.sqlite "$@"; }
run_drill "$image" node server/backup.ts restore /app/data/store.sql
sudo docker exec "$live" node server/backup.ts counts
```

- **The two lines match:** `restored recipes=… vocabulary=…` from the fresh store, `store …` from the live one. A recipe or word added since 03:00 accounts for a difference, as does a plan changed since then for the check below.
- **`restore` refuses a path that already holds a store,** and a dump that fails to load, or doesn't end in `COMMIT;`, leaves no store behind.
- **A restored store brings back the assistant's key of that day,** which may be one replaced since. When a restored store becomes the live one, make a new key and give it to the assistant.
- **The restored backoffice:** `run_drill --detach --name evey-drill --network host --env EVEY_TERMINAL_ADDRESS=127.0.0.1 --env EVEY_BACKOFFICE_ADDRESS=0.0.0.0 --env EVEY_BACKOFFICE_PORT=8024 "$image"`, then open port 8024 on the Umbrel's `.local` name beside the app's page and compare the recipe list and the plan.
- **Afterwards:** `sudo docker stop evey-drill; rm -rf "$drill"`.
