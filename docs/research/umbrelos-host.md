# Running the server on umbrelOS

**2026-12-09:** Tailscale is no longer used ([ADR 0004](../adr/0004-the-server-runs-at-home-in-a-container.md), [#166](https://github.com/gariasf/evey/pull/166)). This note was written while it was: the server binding a tailnet address beside the LAN one, and the Tailscale app's networking and start order, describe that time. The server binds no tailnet address ([`host.md`](../host.md)). The findings stay as written.

Checked 2026-12-07. Facts come from the source of `getumbrel/umbrel` at `49652079`, `getumbrel/umbrel-apps` at `8eaf37f0` and the `getumbrel/umbrel-community-app-store` template at `1b147ae7`, all read with `gh api`, plus umbrelOS release notes on GitHub, Umbrel staff comments on issue #2124 and Rugix's own documentation. umbrel.com support pages and community.umbrel.com were not needed for any claim below. Nothing was tried on a real Umbrel. Anything not confirmed from a primary source is marked UNVERIFIED and collected at the end.

**In short.** There are three ways in: an evey app in the owner's own community app store, a Portainer stack, or a container started by hand with umbrelOS's Docker. All three survive reboots and OS updates, because umbrelOS keeps Docker's data and `/home` on the data partition and resets only the root filesystem, which since umbrelOS 1.7 happens on every shutdown. The app is the only one umbrelOS manages: it starts it at boot, includes its data in Umbrel backups and lets it use host networking, so it can bind the LAN and tailnet addresses itself. Its cost is that a new image arrives only when the owner presses Update. Unattended OS security updates do not exist on umbrelOS: OS updates, including security fixes, are signed releases the owner installs, so ADR 0004's host contract would need that line changed whichever way is chosen.

| | Community store app | Portainer stack | Container by hand |
|---|---|---|---|
| Survives OS update / reboot | Yes. App data under `app-data/<id>` and images under `/var/lib/docker` are on the data partition [U-fstab], [UA-package] | Yes, while its data is in named volumes. Bind-mounted data is lost when the Portainer app restarts or updates [UA-portainer] | Yes, as Docker state is on the data partition [U-fstab]. umbreld's recovery path removes every container if the app environment fails to start [U-apps] |
| Restart after power cut | umbreld starts installed apps at boot unless autostart is off [U-apps], [U-app] | umbreld starts Portainer, its inner `dockerd` restarts containers with `unless-stopped` or `always` [UA-portainer] | Docker's restart policy, when `dockerd` starts at boot. UNVERIFIED on umbrelOS |
| LAN-only and tailnet-only binding | `network_mode: host` is allowed [UA-package], so the server binds both addresses itself. The manifest `port` must be a third port (below) | Inner `dockerd` runs in the host network [UA-portainer], so `network_mode: host` or `-p <address>:port` should work. UNVERIFIED | `--network host`, or `-p <address>:port` per listener |
| `evey.local` | Host-network sidecar with `/run/dbus` mounted runs `avahi-publish`; or rename the host | No host D-Bus inside Docker-in-Docker. Rename the host, or the terminal uses the Umbrel's own name | Same as the app, as a second container |
| Data and copying the store in | `${APP_DATA_DIR}/data/...`, which Files shows under Apps [U-files]. Upload in Files, or `scp` over SSH | A named volume inside `app-data/portainer/data/docker` [UA-portainer]. Copy with `sudo` over SSH | Any folder under `/home/umbrel`. `scp` over SSH |
| Image updates | Pulled only on install and update [U-app]. Bump the app `version` in the store, then the owner presses Update | Portainer re-pull and redeploy, by hand or from a Git stack | A `docker pull` and recreate from a scheduler that lasts (below) |
| Nightly backup job | A sidecar service with a sleep loop, key in app data | A second container in the stack | A second container, or a transient timer recreated by the pre-start hook |
| Owner effort | Add the store URL once, install, press Update per release | Install Portainer, keep data in named volumes | SSH and `sudo` for every change, outside anything umbrelOS shows or backs up by design |

**Community store app.** A community store is a Git repository from the template, with an `umbrel-app-store.yml` id that prefixes every app id. The owner adds its URL once, and umbreld pulls every store every 5 minutes [UCAS], [UA-package], [U-appstore]. Apps from it are not reviewed, and run like App Store apps [UA-readme]. The package is `umbrel-app.yml` and `docker-compose.yml`, and persistent state must be bind-mounted from `${APP_DATA_DIR}/data/...`, owned by uid 1000 [UA-package], which matches the image's user. Host networking is allowed "for LAN discovery, multicast/broadcast", and Home Assistant ships with it and `/run/dbus` mounted [UA-package], [UA-ha]. The catch is the manifest `port`: umbrelOS redirects inbound TCP on that port, on every interface but loopback, to its own proxy, which forwards to `127.0.0.1:<port>` [U-ingress]. Setting it to 8021 or 8022 would expose that listener on both the LAN and the tailnet and still fail to reach a server bound to one address. The manifest port has to be a third port, such as a small status page on loopback. Images are pulled only on install and update, never on start [U-app], and no automatic app update was found in umbreld. A floating `:main` tag therefore does not move: each release needs a new `version`, ideally with the image pinned by digest, and a press of Update. Pressing it from the phone, from the MCP server (umbrelOS 2.0) or with `sudo umbreld client apps.update.mutate` [UA-test] are the ways in. The app's data is in Umbrel backups unless excluded [U-backups].

**Portainer stack.** The Portainer app runs its own `dockerd` (`docker:dind`, privileged, `network_mode: host`) with its data under the app's data folder [UA-portainer]. Umbrel staff point SSH users who want to run their own software to it [U-2124b]. Its listing warns that bind-mounted data is lost when Portainer restarts or updates, and asks for named volumes and `unless-stopped` [UA-portainer]. Because the inner daemon shares the host network, an inner container should see the LAN and tailnet addresses, but a host path such as `/run/dbus` names a path inside the Docker-in-Docker container, not the host. umbrelOS 2.1 Beta 1 fixed "Docker-in-Docker apps" [U-rel-2.1b1], so behaviour on 2.0 may differ.

**Container by hand.** `/var/lib/docker` and `/home` are bind mounts from the data partition [U-fstab], so a container, its image and a data folder under `/home/umbrel` survive reboots and OS updates. umbreld's image cleanup spares images any container uses [U-imgclean]. If the app environment fails to start, umbreld runs `docker stop` and `docker rm` on every container, its own and any other [U-apps]. The `umbrel` user is in `sudo`, not in `docker` [U-osdocker]. SSH is off by default on new installs from umbrelOS 2.1 [U-rel-2.1b3], [U-ssh]. Staff say terminal access "is only enabled for debugging purposes" [U-2124b].

## Cross-cutting

- **Tailscale app networking.** The app runs `tailscaled` with `network_mode: host`, `NET_ADMIN` and `/dev/net/tun`, in kernel TUN mode, so `tailscale0` and the tailnet address exist on the host [UA-tailscale]. Any host-network container can bind it. Its restart policy is `on-failure`, so after a reboot umbreld starts it with the other apps, in parallel [U-apps]. The server can start before the tailnet address exists, so its backoffice listener must retry or exit for a restart. The app's state is in `${APP_DATA_DIR}/data`, so the tailnet address persists.
- **What resets, and the sanctioned hook.** umbrelOS 1.7 moved to Rugix, which discards undeclared writes on reboot; umbrelOS declares only `/data` [Rugix], [U-rugix]. Staff confirm: "We changed in umbrelOS 1.7 to throwing away the overlay on every shutdown" [U-2124b]. umbrelOS 1.7.2 added `/home/umbrel/umbrel/custom-hooks/pre-start`, an executable run as a oneshot unit before umbreld on every boot, for changes that must last. It is advanced, and must be idempotent [U-hook], [U-2124a].
- **mDNS.** umbrelOS ships Avahi with D-Bus and rewrites its service file on every start because `/etc` is lost on updates [U-pkgs], [U-avahi]. Ways to announce `evey.local`: (a) a host-network container with `/run/dbus` mounted running `avahi-publish -a evey.local <LAN address>`; (b) the pre-start hook writing `/etc/avahi/hosts` and reloading Avahi each boot; (c) rename the host to `evey` in Settings (umbrelOS 1.7 [U-rel-1.7]), so umbrelOS announces `evey.local` itself and its own UI moves there; (d) point the terminal's configured server name at the Umbrel's existing `.local` name. umbrelOS 2.1 Beta 1 fixed the name drifting to `umbrel-2.local` [U-rel-2.1b1].
- **The LAN address must be stable** for a listener bound to it: a DHCP reservation, or the static IP setting for Ethernet from umbrelOS 1.7 [U-rel-1.7].
- **Nightly backup (#96).** The host has `git` and `openssh-client` but no cron package [U-pkgs], and system crontabs would not survive a reboot. The job runs in a container: in the app, a sidecar service that sleeps until the hour, with the deploy key under `${APP_DATA_DIR}/data`. That key is then in Umbrel's own backups unless `backupIgnore` lists it [UA-package]. Umbrel backups copy app data as files with Kopia [U-backups], and umbreld snapshots its own SQLite database first instead of copying it live, so the app could also `backupIgnore` the live store and keep a dump beside it.
- **OS security updates.** Packages come from a Debian snapshot pinned at build time [U-init], so `unattended-upgrades` has nothing to fetch, and changes it made would be discarded anyway. Fixes arrive in signed OS releases, such as 1.7.2 and 2.0.1, which shipped kernel CVE fixes and Debian security updates [U-rel-1.7.2], [U-rel-2.0.1]. umbreld installs a release when asked, from the UI or the API, and no automatic install was found in its update module [U-update]. ADR 0004's "takes unattended OS security updates" does not hold on umbrelOS for any of the three ways. What replaces it is the owner pressing Update for OS releases.
- **ADR 0004's host contract.** The container, volume, restart and two-listener rules all hold. The unattended-updates line needs rewording for an Umbrel. The ADR also says moving machines means copying the volume, which holds for all three.

## Options

1. **Community store app**, host networking, a status page as the manifest port, an `avahi-publish` sidecar and a backup sidecar. Managed by umbrelOS and in its backups. Each release needs a store bump and a press of Update.
2. **The same app, with the host renamed to `evey`**, so no announcement sidecar: one fewer moving part, and the Umbrel's own UI moves to `evey.local`.
3. **Portainer stack**: no store to maintain and redeploys from Portainer, but data must stay in named volumes, there is no host D-Bus, and the stack is outside Umbrel's view of apps.
4. **Container by hand, plus the pre-start hook** for mDNS and timers: closest to the draft wizard, works with plain `docker`, but relies on SSH, `sudo` and a debugging path staff do not support.
5. **Any of these plus a reworded ADR 0004**: the owner installs OS updates when the Umbrel offers them, instead of unattended updates.

## References

[U-fstab]: https://github.com/getumbrel/umbrel/blob/49652079d1312afec587e706bbaff319e9635851/packages/os/overlay/etc/fstab
[U-rugix]: https://github.com/getumbrel/umbrel/blob/49652079d1312afec587e706bbaff319e9635851/packages/os/rugix/recipes/setup-rugix/files/state-data.toml
[U-hook]: https://github.com/getumbrel/umbrel/blob/49652079d1312afec587e706bbaff319e9635851/packages/os/overlay/opt/umbrel-custom-hooks/run-pre-start (added in https://github.com/getumbrel/umbrel/commit/844a76aa6ec8, first released in 1.7.2)
[U-apps]: https://github.com/getumbrel/umbrel/blob/49652079d1312afec587e706bbaff319e9635851/packages/umbreld/source/modules/apps/apps.ts#L83-L99 (cleanup), #L245-L292 (start at boot)
[U-app]: https://github.com/getumbrel/umbrel/blob/49652079d1312afec587e706bbaff319e9635851/packages/umbreld/source/modules/apps/app.ts#L2420 (pull on install), #L2467 (pull on update), #L2506-L2531 (start without pull), #L2903 (autostart)
[U-appstore]: https://github.com/getumbrel/umbrel/blob/49652079d1312afec587e706bbaff319e9635851/packages/umbreld/source/modules/apps/app-store.ts#L78
[U-imgclean]: https://github.com/getumbrel/umbrel/blob/49652079d1312afec587e706bbaff319e9635851/packages/umbreld/source/modules/apps/image-cleanup.ts#L93-L96
[U-ingress]: https://github.com/getumbrel/umbrel/blob/49652079d1312afec587e706bbaff319e9635851/packages/umbreld/source/modules/lan-ingress/lan-ingress.ts#L593-L602 (host-network apps), #L1105 (target), #L1354-L1360 (nftables rule)
[U-backups]: https://github.com/getumbrel/umbrel/blob/49652079d1312afec587e706bbaff319e9635851/packages/umbreld/source/modules/backups/backups.ts#L845-L920
[U-update]: https://github.com/getumbrel/umbrel/blob/49652079d1312afec587e706bbaff319e9635851/packages/umbreld/source/modules/update/update.ts#L200-L245
[U-avahi]: https://github.com/getumbrel/umbrel/blob/49652079d1312afec587e706bbaff319e9635851/packages/umbreld/source/modules/system-ng/advertisement.ts#L15-L21
[U-files]: https://github.com/getumbrel/umbrel/blob/49652079d1312afec587e706bbaff319e9635851/packages/umbreld/source/modules/files/files.ts#L196-L199
[U-ssh]: https://github.com/getumbrel/umbrel/blob/49652079d1312afec587e706bbaff319e9635851/packages/umbreld/source/modules/system/ssh.ts#L28
[U-init]: https://github.com/getumbrel/umbrel/blob/49652079d1312afec587e706bbaff319e9635851/packages/os/build-steps/initialize.sh#L14-L25
[U-osdocker]: https://github.com/getumbrel/umbrel/blob/49652079d1312afec587e706bbaff319e9635851/packages/os/umbrelos.Dockerfile#L839-L841
[U-pkgs]: https://github.com/getumbrel/umbrel/blob/49652079d1312afec587e706bbaff319e9635851/packages/os/package-versions/amd64.txt
[U-2124a]: https://github.com/getumbrel/umbrel/issues/2124#issuecomment-4381126357 (staff)
[U-2124b]: https://github.com/getumbrel/umbrel/issues/2124#issuecomment-4384034973 (staff)
[U-rel-1.7]: https://github.com/getumbrel/umbrel/releases/tag/1.7.0
[U-rel-1.7.2]: https://github.com/getumbrel/umbrel/releases/tag/1.7.2
[U-rel-2.0.1]: https://github.com/getumbrel/umbrel/releases/tag/2.0.1
[U-rel-2.1b1]: https://github.com/getumbrel/umbrel/releases/tag/2.1.0-beta.1
[U-rel-2.1b3]: https://github.com/getumbrel/umbrel/releases/tag/2.1.0-beta.3
[Rugix]: https://rugix.org/docs/ctrl/state-management
[UA-tailscale]: https://github.com/getumbrel/umbrel-apps/blob/8eaf37f0988b43704a06bd393b706368dffbc3cd/tailscale/docker-compose.yml
[UA-portainer]: https://github.com/getumbrel/umbrel-apps/blob/8eaf37f0988b43704a06bd393b706368dffbc3cd/portainer/docker-compose.yml and https://github.com/getumbrel/umbrel-apps/blob/8eaf37f0988b43704a06bd393b706368dffbc3cd/portainer/umbrel-app.yml
[UA-ha]: https://github.com/getumbrel/umbrel-apps/blob/8eaf37f0988b43704a06bd393b706368dffbc3cd/home-assistant/docker-compose.yml
[UA-package]: https://github.com/getumbrel/umbrel-apps/blob/8eaf37f0988b43704a06bd393b706368dffbc3cd/.agents/skills/umbrel-package-app/SKILL.md
[UA-test]: https://github.com/getumbrel/umbrel-apps/blob/8eaf37f0988b43704a06bd393b706368dffbc3cd/.agents/skills/umbrel-test-app/SKILL.md
[UA-readme]: https://github.com/getumbrel/umbrel-apps/blob/8eaf37f0988b43704a06bd393b706368dffbc3cd/README.md
[UCAS]: https://github.com/getumbrel/umbrel-community-app-store/tree/1b147ae7209f42ef37917a94af2d99cf5b77cc7d

## UNVERIFIED

- **Nothing was run on an Umbrel.** Every behaviour above is read from source and docs, not observed.
- **Hand-made containers restart at boot.** Inferred from Docker's restart policies and `/var/lib/docker` being persisted; that `docker.service` is enabled was not checked.
- **Binding from Portainer.** That an inner container with `network_mode: host` sees the host's LAN and tailnet addresses is inferred from the Docker-in-Docker daemon running in the host network.
- **Copying into the app's folder from Files.** Files lists Apps as a base folder; that it accepts uploads there was not checked.
- **`avahi-publish` from a container**, and `/etc/avahi/hosts` written by the pre-start hook, are standard Avahi use; neither was checked against umbrelOS's Avahi or D-Bus policy.
- **Timers from the pre-start hook.** That a `systemd-run --on-calendar` unit started from the hook outlives it was not checked.
- **No automatic app or OS updates.** None was found in umbreld's apps and update modules; a setting elsewhere was not ruled out. Whether umbrelOS notifies the owner of an OS update was not checked.
- **Start order.** Whether a manifest dependency on `tailscale` makes umbreld start it first was not checked; boot starts apps in parallel.
- **Portainer Git stacks** that re-pull on a schedule are a Portainer feature; whether this CE version on Umbrel offers it was not checked.
