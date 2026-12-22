#!/usr/bin/env bash
set -euo pipefail

store_url=https://github.com/gariasf/umbrel-community-app-store
terminal_port=8021
backoffice_port=8023
wifi_file="$HOME/.config/evey/wifi"
repository_root=$(cd "$(dirname "$0")/.." && pwd)
total_stages=8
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
http_status() {
  curl --silent --output /dev/null --max-time 3 --write-out '%{http_code}' "$@" || true
}
evey_running() {
  [[ "$(http_status --location "http://$umbrel_name:$backoffice_port/")" == 200 ]]
}

printf '\n%s%sMove the evey server to the Umbrel%s\n' "$bold" "$blue" "$reset"
say "Run this on the Mac, in the evey checkout. Each stage says what to do, checks the result"
say "and stops on the first failure."

stage "This Mac"
cd "$repository_root"
for tool in curl git sqlite3 dscacheutil brew; do
  command -v "$tool" >/dev/null || stop "the wizard needs $tool"
done
esptool_python="$(brew --prefix esptool 2>/dev/null)/libexec/bin/python"
[[ -x "$esptool_python" ]] || stop "the wizard needs esptool: brew install esptool"
[[ -f data/live.sqlite ]] || stop "no data/live.sqlite in $repository_root"
[[ -f "$wifi_file" ]] || stop "no Wi-Fi file at $wifi_file (docs/terminal-over-usb.md)"
passed "evey checkout, live store, esptool and Wi-Fi file found"

stage "The Umbrel on the Wi-Fi"
printf '  The Umbrel'"'"'s .local name %s[umbrel.local]%s: ' "$dim" "$reset"
read -r umbrel_name
umbrel_name=${umbrel_name:-umbrel.local}
lan_address=$(dscacheutil -q host -a name "$umbrel_name" | awk '/^ip_address:/ { print $2; exit }')
[[ -n "$lan_address" ]] || stop "$umbrel_name does not resolve on this Mac"
say "$umbrel_name is $lan_address. The server binds to it when it starts, so reserve it for the Umbrel"
say "in the router's DHCP settings."
confirm "Is $lan_address reserved for the Umbrel?" || stop "reserve the address first"
passed "$umbrel_name at $lan_address"

stage "Install evey"
if evey_running; then
  passed "evey is installed and running"
else
  say "In the Umbrel's App Store, open ⋯ › Community App Stores and install evey from Guillem's Apps."
  say "If that store isn't listed, add it with this URL first:"
  command_line "$store_url"
  say "evey stops right after it starts until it has a live store: the next stage copies it."
  confirm "Is evey installed?" || stop "install evey first"
  passed "evey installed"
fi

stage "Copy the live store from the Mac"
copy_store=yes
recipe_count=
if evey_running; then
  say "evey on the Umbrel already runs with a live store."
  confirm "Replace it with the Mac's? Every change made on the Umbrel since is lost." || copy_store=no
fi
if [[ "$copy_store" == yes ]]; then
  outgoing_directory=$(mktemp -d)
  say "Stop the Mac's server first (Ctrl-C in npm run serve)."
  pause
  sqlite3 data/live.sqlite ".backup $outgoing_directory/live.sqlite" || stop "could not copy data/live.sqlite"
  recipe_count=$(sqlite3 -readonly "$outgoing_directory/live.sqlite" "select count(*) from recipes") ||
    stop "data/live.sqlite is not a live store"
  ((recipe_count > 0)) || stop "data/live.sqlite holds no recipes"
  say "In the Umbrel's Files, open Apps › evey › data and upload this file, replacing any live.sqlite there:"
  command_line "$outgoing_directory/live.sqlite"
  say "Then right-click evey on the Umbrel's home screen and choose Restart."
  pause
  for _ in $(seq 60); do
    evey_running && break
    sleep 2
  done
  rm -r "$outgoing_directory"
fi
evey_running || stop "evey is not running: Settings › Troubleshoot shows its logs"
backoffice_url="http://$umbrel_name:$backoffice_port/"
passed "evey runs, its backoffice is at $backoffice_url"

stage "The terminal's token"
say "In the Umbrel, open Settings › Advanced settings › Terminal, choose evey under App, and run:"
command_line "node server/token.ts && sqlite3 -readonly data/live.sqlite 'select count(*) from recipes'"
say "It prints the token, then the number of recipes in the Umbrel's live store."
printf '  Paste the token (hidden): '
read -rs token
printf '\n'
[[ -n "$token" ]] || stop "no token"
printf '  The number of recipes: '
read -r umbrel_recipe_count
[[ -z "$recipe_count" || "$umbrel_recipe_count" == "$recipe_count" ]] ||
  stop "the Umbrel's live store holds $umbrel_recipe_count recipes, the Mac's $recipe_count"
terminal_reply=$(curl --silent --max-time 10 --request POST --output /dev/null \
  --write-out '%{http_code} %{content_type}' \
  --header "Authorization: Bearer $token" "http://$umbrel_name:$terminal_port/terminal" || true)
[[ "$terminal_reply" == "200 image/png" ]] ||
  stop "POST http://$umbrel_name:$terminal_port/terminal answers '$terminal_reply'"
passed "POST http://$umbrel_name:$terminal_port/terminal answers 200 image/png"

stage "Backup deploy key"
printf '  The private backup repo, as owner/name: '
read -r backup_repository
[[ "$backup_repository" == */* ]] || stop "give the repo as owner/name"
backup_url="git@github.com:$backup_repository.git"
if [[ -n "$(git ls-remote "$backup_url" main 2>/dev/null)" ]]; then
  passed "$backup_repository already holds a dump"
else
  say "Create $backup_repository on GitHub as an empty private repo, with no README."
  say "In the evey app's terminal on the Umbrel, run:"
  command_line "node server/backup.ts setup $backup_url"
  say "It prints a public key. Add it to $backup_repository under Settings › Deploy keys,"
  say "with Allow write access ticked. Then push the first dump from the same terminal:"
  command_line "node server/backup.ts"
  say "It prints 'backup pushed'. From then on the server pushes each night."
  pause
  [[ -n "$(git ls-remote "$backup_url" main 2>/dev/null)" ]] ||
    stop "$backup_repository has no main branch yet: the server's terminal shows why"
  passed "$backup_repository holds the first dump"
fi

stage "Set up the terminal against the Umbrel"
say "Plug the terminal into the Mac."
pause
board_ports=(/dev/cu.usbserial-*)
board_port=${board_ports[0]}
[[ -e "$board_port" ]] || stop "no /dev/cu.usbserial-* port: replug the terminal"
setup_log=$("$esptool_python" -I firmware/drive.py "$board_port" setup "$wifi_file" "$umbrel_name" "$token" 2>&1) ||
  stop "setup failed: $setup_log"
address_line=$(grep 'board: server_address ' <<<"$setup_log" | tail -n 1 || true)
[[ "$address_line" == *"source=mdns"* ]] || stop "the terminal did not find $umbrel_name over mDNS: '$address_line'"
grep -q 'board: shown ' <<<"$setup_log" || stop "the terminal showed no frame"
passed "${address_line#  board: }"

stage "The phone"
say "On the phone, on the home Wi-Fi, tap evey on the Umbrel's home screen or open $backoffice_url."
confirm "Does the backoffice answer?" || stop "the phone does not reach the backoffice"
passed "the backoffice answers on the home Wi-Fi"

printf '\n%s%s✓ The server runs on the Umbrel.%s\n\n' "$bold" "$green" "$reset"
