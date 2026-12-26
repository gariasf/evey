# The server runs at home, in a container

evey's server runs on an always-on machine the owner already has at home, as one Linux container with a persistent data volume. The server is not exposed to the public internet, except for the one path the owner's assistant calls ([ADR 0011](0011-the-owners-assistant-reaches-evey-through-one-public-path.md), 2026-12-24), and away from home the phone does not reach the backoffice (amended 2026-12-09: Tailscale is no longer used). The owner decided this on 2026-11-20 in [Where the server runs](https://github.com/gariasf/evey/issues/14). The machine is the owner's Umbrel, running umbrelOS, named here since the owner chose how the server runs on it on 2026-12-07 ([#94](https://github.com/gariasf/evey/issues/94)); its model and the home network stay out ([ADR 0001](0001-the-repo-is-public-recipe-content-stays-out.md)).

A home server keeps the terminal working when the internet is down, because the terminal and the server share the home network. It has no monthly fee, and the corpus and the owner's data stay off third-party disks. Latency does not separate the options: the panel's partial refresh (435 ms on the reTerminal E1001, [`interactive-epaper-clients-esp32.md`](../research/interactive-epaper-clients-esp32.md)) outweighs a home network or a nearby cloud host.

## Considered options

- **A small cloud host.** Nothing to look after and reachable from anywhere. But the terminal goes dark whenever the home internet drops, it costs money every month, and the private store would sit on someone else's disk.
- **A Raspberry Pi Zero 2 W.** It idles at about 0.7 W ([`hardware-alternative-routes.md`](../research/hardware-alternative-routes.md)), but it has 512 MB of RAM and a Cortex-A53. InkyPi needs zram and earlyoom to run headless Chromium on it and still reports freezes. @napi-rs/canvas's arm64 builds need a Cortex-A57 or newer ([`server-1bit-rendering.md`](../research/server-1bit-rendering.md)). It would constrain [Server stack](https://github.com/gariasf/evey/issues/19) before that ticket is decided.
- **The owner's desktop PC.** It sleeps, and the terminal needs the server whenever it refreshes.
- **A public URL with a login.** It would mean maintaining TLS, authentication and patches for an internet-facing app, for one household.
- **Plain WireGuard.** It needs a forwarded port on the home router. Tailscale needs none. Its coordination server only exchanges keys and policies, and traffic between devices stays end-to-end encrypted (Tailscale, [How Tailscale works](https://tailscale.com/blog/how-tailscale-works)). The free Personal plan covers up to six users ([pricing](https://tailscale.com/pricing)).

## Decisions

- **The host contract is one Linux container**, arm64 or x86-64, with a persistent data volume. The server stack is free to choose anything that builds into such a container. Moving to another machine means copying the volume.
- **The host has at least 2 GB of RAM** and runs the container all the time. It restarts the container by itself after a reboot or a power cut, and gets OS security fixes. umbrelOS has no unattended updates: its fixes come as signed OS releases the owner installs from the Umbrel's settings ([umbrelOS host](../research/umbrelos-host.md), 2026-12-07).
- **Away from home, the backoffice is not reached**, until the owner decides how it is reached from the internet ([#130](https://github.com/gariasf/evey/issues/130), at M2's charting). Amended 2026-12-09: the owner no longer uses Tailscale ("we not using tailscale anymore"), so it is not a way in. Until 2026-12-09 this read: reached over Tailscale only ([#128](https://github.com/gariasf/evey/issues/128), 2026-12-07).
- **The owner's assistant reaches one path, `/mcp`, from the internet,** through a Cloudflare Tunnel and behind a key. Nothing else is served there ([ADR 0011](0011-the-owners-assistant-reaches-evey-through-one-public-path.md), 2026-12-24).
- **On the home network, the terminal talks to the server directly**, not over Tailscale.
- **The backoffice answers on the home network, and the terminal's endpoint on the home network only.** Amended 2026-12-07 ([#128](https://github.com/gariasf/evey/issues/128)): the owner won't keep Tailscale on, or require it on every device that opens the backoffice. Until public access brings a login, anyone on the Wi-Fi can reach the backoffice. This replaces the M1 charting rule that kept the backoffice to the tailnet so that a guest on the Wi-Fi could not reach the plans ([M1 charting](https://github.com/gariasf/evey/issues/2#issuecomment-7455415773), 2026-12-06).
- **No hardware is bought for the server.** A machine that meets the contract already exists.

## Consequences

- **Backups are the private store's job.** This ADR only requires that the host can push a backup off the machine. What is backed up, how often and where is decided in [The private store: where the corpus and the owner's data live](https://github.com/gariasf/evey/issues/18).
- **The shopping list has to open with no signal.** A shop may have no coverage, so the backoffice shows the shopping list from the phone's last sync.
- **Development starts on the owner's PC.** The terminal's firmware reads the server's address from configuration and never hard-codes it, so [Key press to frame on the real board](https://github.com/gariasf/evey/issues/21) does not wait for the host. The [Milestone ladder: M0 onward](https://github.com/gariasf/evey/issues/24) decides when the server moves to the host.
- **How a new server version reaches the host** is for [Server stack](https://github.com/gariasf/evey/issues/19) and the ladder.
- **When the host is down**, the terminal keeps its last frame (amended 2026-12-26, [owner's decision](https://github.com/gariasf/evey/issues/2#issuecomment-8090295676): its timers and buzzer kept running too). What it shows meanwhile is for [Terminal–server protocol](https://github.com/gariasf/evey/issues/22).
