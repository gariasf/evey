# Working on evey from Windows

How a Windows PC runs the npm scripts through Docker Desktop. Reaching the terminal over USB from Windows is in `docs/terminal-over-usb.md`.

Every command here was run on Windows 11 with Docker Desktop on 2026-12-07, except where marked untested.

## Tools, once

- **Git for Windows**, which brings Git Bash. The npm scripts are POSIX shell and run in it.
- **Node 24.12 or later**, as `package.json` asks, and the **GitHub CLI**.
- **Docker Desktop** with its WSL 2 engine. Start it before any npm script. When it's down, docker says `failed to connect to the docker API at npipe:////./pipe/dockerDesktopLinuxEngine`.
- **npm's script shell.** npm runs scripts with `cmd.exe` unless told otherwise, and `cmd.exe` knows neither `mkdir -p` nor `$PWD`. Point it at Git Bash, once per user:

  ```sh
  npm config set script-shell "C:\Program Files\Git\bin\bash.exe"
  ```

## Line endings

`.gitattributes` checks every text file out with LF, whatever `core.autocrlf` says. Git for Windows sets `core.autocrlf=true` by default, which would check them out with CRLF. The verify image copies the working tree as it is, so CRLF fails `biome ci` on every file in `server/` and puts a `\r` on each line of `host/wizard.sh`.

A clone made before `.gitattributes` keeps its CRLF files until they are checked out again. On a clean tree:

```sh
git ls-files --eol | awk '$2 == "w/crlf" {print $NF}' | xargs rm -- && git checkout -- .
```

`git ls-files --eol` then shows no `w/crlf`.

## Mounting host folders

The scripts mount host folders as `--mount type=bind,source="$PWD/data",target=/app/data`. Git Bash rewrites `source=/c/src/evey/data` to `C:/src/evey/data` before docker sees it, and Docker Desktop mounts that.

Don't write new mounts as `--volume "$PWD/data:/app/data"`. Git Bash reads that argument as a list of two paths and rewrites it to `C:\src\evey\data;C:\Program Files\Git\app\data`, so docker mounts the wrong folder.

## Serving to the terminal

Untested: `npm run serve` publishes port 8021 on every interface of the PC, and Windows Firewall may ask before the terminal can reach it. Give the terminal the PC's address as its server name (`ipconfig`, the Wi-Fi adapter's IPv4 address), not its `.local` name, until that name is checked.
