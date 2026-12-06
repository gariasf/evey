#!/usr/bin/env bash
set -euo pipefail

image=ghcr.io/gariasf/evey:main
container=evey
data_directory=/srv/evey/data
container_user_id=1000
terminal_port=8021
backoffice_port=8022
server_name=evey.local
incoming_store="$HOME/evey-live.sqlite"
total_stages=11
stage_index=0

if [[ -t 1 ]]; then
  bold=$'\033[1m' dim=$'\033[2m' red=$'\033[31m' green=$'\033[32m' blue=$'\033[34m' reset=$'\033[0m'
else
  bold='' dim='' red='' green='' blue='' reset=''
fi

stage() {
  stage_index=$((stage_index + 1))
  printf '\n%s%s▸ Stage %s/%s · %s%s\n' "$bold" "$blue" "$stage_index" "$total_stages" "$1" "$reset"
}
say() { printf '  %s\n' "$1"; }
command_line() { printf '\n    %s%s%s\n\n' "$bold" "$1" "$reset"; }
passed() { printf '  %s✓ %s%s\n' "$green" "$1" "$reset"; }
stop() {
  printf '  %s✗ %s%s\n' "$red" "$1" "$reset"
  printf '  %sFix it, then run the wizard again: finished stages pass on their own.%s\n' "$dim" "$reset"
  exit 1
}
pause() {
  printf '  %s%s%s ' "$dim" "${1:-Press Enter when done}" "$reset"
  read -r _
}
confirm() {
  local reply=''
  printf '  %s [y/N] ' "$1"
  read -r reply
  [[ "$reply" =~ ^[Yy] ]]
}
recipe_count_of() {
  docker run --rm --volume "$1:/check/live.sqlite:ro" "$image" \
    sqlite3 -readonly /check/live.sqlite "select count(*) from recipes"
}
http_status() {
  curl --silent --output /dev/null --max-time 3 --write-out '%{http_code}' "$@" || true
}

printf '\n%s%sMove the evey server to this host%s\n' "$bold" "$blue" "$reset"
say "Each stage says what to do, checks the result and stops on the first failure."

stage "This machine"
[[ -f /etc/debian_version ]] || stop "the wizard needs Debian or a distribution built on it"
command -v systemctl >/dev/null || stop "the wizard needs systemd"
case "$(dpkg --print-architecture)" in
  amd64 | arm64) ;;
  *) stop "the image is built for amd64 and arm64, not $(dpkg --print-architecture)" ;;
esac
memory_kb=$(awk '/^MemTotal:/ { print $2 }' /proc/meminfo)
((memory_kb >= 1900000)) || stop "the host needs 2 GB of RAM, it has $((memory_kb / 1024)) MB"
sudo true || stop "the wizard needs sudo"
sudo apt-get update --quiet >/dev/null || stop "apt-get update failed"
sudo apt-get install --yes --quiet curl iproute2 openssh-server >/dev/null || stop "could not install curl, iproute2 and openssh-server"
systemctl is-active --quiet ssh || stop "the SSH server is not running: sudo systemctl enable --now ssh"
passed "Debian, $(dpkg --print-architecture), $((memory_kb / 1024)) MB, SSH server running"

stage "Docker"
if ! command -v docker >/dev/null; then
  sudo apt-get install --yes --quiet docker.io >/dev/null || stop "could not install docker.io"
fi
sudo systemctl enable --now docker >/dev/null 2>&1 || stop "could not start Docker"
if ! grep --quiet --word-regexp docker <<<"$(id --name --groups)"; then
  sudo usermod --append --groups docker "$USER" || stop "could not add $USER to the docker group"
  stop "$USER was added to the docker group: log out, log back in"
fi
docker info >/dev/null 2>&1 || stop "docker info fails for $USER"
passed "Docker $(docker version --format '{{.Server.Version}}') starts at boot"

stage "Tailscale"
if ! command -v tailscale >/dev/null; then
  say "Installing Tailscale from tailscale.com/install.sh."
  curl --fail --silent --show-error --location https://tailscale.com/install.sh | sh || stop "could not install Tailscale"
fi
if ! tailscale ip -4 >/dev/null 2>&1; then
  say "Open the link Tailscale prints and sign in with the account the phone uses."
  sudo tailscale up || stop "tailscale up failed"
fi
tailnet_address=$(tailscale ip -4 2>/dev/null | head -n 1 || true)
[[ -n "$tailnet_address" ]] || stop "this host has no tailnet address"
passed "tailnet address $tailnet_address"

stage "LAN address"
lan_address=$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{ for (field = 1; field < NF; field++) if ($field == "src") print $(field + 1) }' || true)
[[ -n "$lan_address" ]] || stop "no route to the LAN"
say "This host's LAN address is $lan_address. The terminal finds it by name, but the server binds to it,"
say "so it must not change: reserve it for this host in the router's DHCP settings."
confirm "Is $lan_address reserved for this host?" || stop "reserve the address first"
passed "LAN address $lan_address"

stage "Announce $server_name over mDNS"
sudo apt-get install --yes --quiet avahi-daemon avahi-utils libnss-mdns >/dev/null || stop "could not install Avahi"
announce_unit="[Unit]
Description=Announce $server_name over mDNS
Requires=avahi-daemon.service
After=avahi-daemon.service

[Service]
ExecStart=/usr/bin/avahi-publish --address --no-reverse $server_name $lan_address
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target"
if [[ "$(cat /etc/systemd/system/evey-mdns.service 2>/dev/null || true)" != "$announce_unit" ]]; then
  echo "$announce_unit" | sudo tee /etc/systemd/system/evey-mdns.service >/dev/null
  sudo systemctl daemon-reload
  sudo systemctl enable evey-mdns >/dev/null 2>&1 || stop "could not enable evey-mdns"
  sudo systemctl restart evey-mdns || stop "could not start evey-mdns"
  sleep 2
fi
announced_address=$(avahi-resolve --name -4 "$server_name" 2>/dev/null | awk '{ print $2 }' || true)
[[ "$announced_address" == "$lan_address" ]] || stop "$server_name resolves to '${announced_address}', not $lan_address"
passed "$server_name answers with $lan_address"

stage "Data volume"
sudo install --directory --owner "$container_user_id" --group "$container_user_id" --mode 700 "$data_directory" ||
  stop "could not make $data_directory"
passed "$data_directory, owned by the container's user"

stage "Image"
docker pull --quiet "$image" >/dev/null || stop "could not pull $image"
passed "$image $(docker image inspect --format '{{.Id}}' "$image" | cut -c 8-19)"

stage "Copy the live store from the PC"
copy_store=yes
if sudo test -f "$data_directory/live.sqlite"; then
  say "This host already has a live store."
  if ! confirm "Replace it with the PC's? Every change made on this host since is lost."; then
    copy_store=no
  fi
fi
if [[ "$copy_store" == yes ]]; then
  say "On the PC, stop the server (Ctrl-C in npm run serve), then run this in the evey checkout:"
  command_line "sqlite3 data/live.sqlite \".backup data/live-for-host.sqlite\" && scp data/live-for-host.sqlite $USER@$server_name:evey-live.sqlite && rm data/live-for-host.sqlite"
  pause
  [[ -f "$incoming_store" ]] || stop "no $incoming_store"
  recipe_count=$(recipe_count_of "$incoming_store") || stop "$incoming_store is not a live store"
  ((recipe_count > 0)) || stop "$incoming_store holds no recipes"
  docker rm --force "$container" >/dev/null 2>&1 || true
  sudo install --owner "$container_user_id" --group "$container_user_id" --mode 600 \
    "$incoming_store" "$data_directory/live.sqlite"
  rm "$incoming_store"
fi
recipe_count=$(recipe_count_of "$data_directory/live.sqlite") || stop "no live store in $data_directory"
passed "live store in $data_directory, select count(*) from recipes: $recipe_count"

stage "Backup deploy key"
say "Nothing to do yet: the nightly backup fills this stage."
passed "skipped"

stage "Run the server"
docker rm --force "$container" >/dev/null 2>&1 || true
docker run --detach --name "$container" --restart unless-stopped --init --network host \
  --env EVEY_LIVE_STORE_PATH=/app/data/live.sqlite \
  --env EVEY_TERMINAL_ADDRESS="$lan_address" \
  --env EVEY_BACKOFFICE_ADDRESS="$tailnet_address" \
  --volume "$data_directory:/app/data" \
  "$image" >/dev/null || stop "the container did not start"
for _ in $(seq 30); do
  backoffice_status=$(http_status "http://$tailnet_address:$backoffice_port/")
  [[ "$backoffice_status" == 200 ]] && break
  sleep 1
done
[[ "$backoffice_status" == 200 ]] || stop "the backoffice on the tailnet answers '$backoffice_status': docker logs $container"
backoffice_lan_status=$(http_status "http://$lan_address:$backoffice_port/")
[[ "$backoffice_lan_status" == 000 ]] || stop "the backoffice answers on the LAN with $backoffice_lan_status"
token=$(docker exec "$container" node server/token.ts) || stop "could not mint a token"
terminal_reply=$(curl --silent --include --max-time 10 --request POST --output /dev/null \
  --write-out '%{http_code} %{content_type}' \
  --header "Authorization: Bearer $token" "http://$server_name:$terminal_port/terminal" || true)
[[ "$terminal_reply" == "200 image/png" ]] || stop "POST http://$server_name:$terminal_port/terminal answers '$terminal_reply'"
passed "backoffice on $tailnet_address:$backoffice_port only, terminal on $server_name:$terminal_port answers 200 image/png"

stage "Set up the terminal against this host"
say "Plug the terminal into the PC, then run this in the evey checkout there:"
command_line "\"\$(brew --prefix esptool)/libexec/bin/python\" -I firmware/drive.py /dev/cu.usbserial-* setup ~/.config/evey/wifi $server_name $USER@$server_name"
say "It mints the terminal's token on this host over SSH. Its boot shows source=mdns when the terminal found this host by name."
stage_started_at=$(date --utc +%Y-%m-%dT%H:%M:%SZ)
pause
grep --quiet '^terminal ' <<<"$(docker logs --since "$stage_started_at" "$container" 2>&1)" ||
  stop "no request from the terminal reached the server since $stage_started_at"
passed "the terminal fetched a frame from this host"

stage "The phone"
say "With Tailscale on, open http://$tailnet_address:$backoffice_port/ on the phone."
confirm "Does the backoffice answer?" || stop "the phone does not reach the backoffice"
say "On the PC, with Tailscale off or from another machine on the Wi-Fi, run:"
command_line "curl --max-time 3 http://$lan_address:$backoffice_port/"
confirm "Did it fail to connect?" || stop "the backoffice answers on the LAN"
passed "the backoffice answers over Tailscale and not on the LAN"

printf '\n%s%s✓ The server runs on this host.%s\n\n' "$bold" "$green" "$reset"
