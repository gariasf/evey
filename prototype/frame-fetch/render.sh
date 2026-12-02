#!/bin/sh
set -eu
directory="$(cd "$(dirname "$0")" && pwd)"
docker run --rm -v "$directory/frames:/frames" evey-frame-render sh -c '
  mkdir -p /frames/out
  for screen in step-a step-b grid-12 grid-15 grid-17; do
    chromium --headless --no-sandbox --disable-gpu --hide-scrollbars --force-device-scale-factor=1 \
      --window-size=800,480 --screenshot=/frames/out/$screen.screenshot.png "file:///frames/screens.html#$screen" 2>/dev/null
  done
  chromium --version
  python3 /frames/convert.py /frames/out'
