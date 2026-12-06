# Setting up the host

`host/wizard.sh` moves the evey server from the PC to the host: run it once on the host, and again whenever a stage fails, since finished stages pass on their own. It leaves the terminal app answering on `evey.local:8021` from the LAN only and the backoffice on the tailnet only. It needs a Debian-based host with systemd, sudo, 2 GB of RAM and an SSH server the PC can reach (ADR 0004).

## Run it

On the host, as the user that will own the server:

```sh
curl --fail --silent --show-error --location --remote-name \
  https://raw.githubusercontent.com/gariasf/evey/main/host/wizard.sh
bash wizard.sh
```

It stops on the first failure with what to fix. Two stages ask for the PC: copying the live store over `scp`, and setting the terminal up again over serial, and both print the command to run there.

## What it leaves behind

| Stage | Result |
|---|---|
| Docker | `docker.io`, started at boot; the user in the `docker` group |
| Tailscale | the host on the tailnet; the backoffice binds to its tailnet address |
| LAN address | an address the owner reserved in the router; the terminal app binds to it |
| mDNS | `evey.local` announced by the `evey-mdns` service, `avahi-publish --no-reverse` (an entry in `/etc/avahi/hosts` would collide with the host's own reverse record) |
| Data volume | `/srv/evey/data`, owned by the container's user (uid 1000), holding `live.sqlite` |
| Image | `ghcr.io/gariasf/evey:main` |
| Server | container `evey`, host network, `--restart unless-stopped` |
| Terminal | set up against `evey.local`, its token minted on the host |

The wizard checks that `POST /terminal` with a fresh token returns `200 image/png`, that the backoffice answers on the tailnet and not on the LAN, and that the terminal fetched a frame after its setup. Each run mints a token at the server stage, so a run that stops before the terminal stage leaves the terminal on 401 until the next run gets past it.
