FROM node:24-trixie-slim@sha256:83079001d4ca6bf276035aa1c7b819b9542fc87a858a4fdc52ccc014bbf92143 AS base
# Moving this date moves Chromium: move puppeteer-core to the release paired with it.
RUN sed --in-place 's|http://deb.debian.org/\(debian[a-z-]*\)|http://snapshot.debian.org/archive/\1/20261204T120000Z|' \
    /etc/apt/sources.list.d/debian.sources \
  && ! grep --quiet deb.debian.org /etc/apt/sources.list.d/debian.sources \
  && echo 'Acquire::Check-Valid-Until "false";' > /etc/apt/apt.conf.d/snapshot

FROM base AS toolchain
RUN apt-get update --error-on=any \
  && apt-get install --yes --no-install-recommends ca-certificates curl git python3 \
  && rm -rf /var/lib/apt/lists/*
RUN case "$(dpkg --print-architecture)" in \
    amd64) cli_architecture=64bit cli_sha256=321ee249f44c78053234fec0f36101092bc6021bf24939e15e0cc2449c5ed250 ;; \
    arm64) cli_architecture=ARM64 cli_sha256=2ed4e1436bb3be1265966af8eba95dd25e28f3a9f92d0a58d371ed14dbaf550f ;; \
  esac \
  && curl --fail --silent --show-error --location --output /tmp/arduino-cli.tar.gz \
    "https://downloads.arduino.cc/arduino-cli/arduino-cli_1.6.0_Linux_${cli_architecture}.tar.gz" \
  && echo "$cli_sha256  /tmp/arduino-cli.tar.gz" | sha256sum --check --quiet \
  && tar --extract --gzip --file /tmp/arduino-cli.tar.gz --directory /usr/local/bin arduino-cli \
  && rm /tmp/arduino-cli.tar.gz
ENV ARDUINO_BOARD_MANAGER_ADDITIONAL_URLS=https://raw.githubusercontent.com/espressif/arduino-esp32/gh-pages/package_esp32_index.json
ARG esp32_core_version=3.3.13
RUN arduino-cli core update-index \
  && arduino-cli core install "esp32:esp32@$esp32_core_version" >/dev/null \
  && cd /root/.arduino15 \
  && rm -rf staging packages/esp32/tools/esp32-libs packages/esp32/tools/esp32[!s]*-libs \
    packages/esp32/tools/esp32s2-libs
ARG seeed_gfx2_commit=b8436b2bd55170e510727f62c336db1731b2f079
RUN library_directory=/root/Arduino/libraries/Seeed_GFX2 \
  && git init --quiet "$library_directory" \
  && git -C "$library_directory" fetch --quiet --depth 1 \
    https://github.com/Seeed-Studio/Seeed_GFX2.git "$seeed_gfx2_commit" \
  && git -C "$library_directory" checkout --quiet FETCH_HEAD

FROM toolchain AS firmware
WORKDIR /app
COPY firmware firmware
RUN node firmware/build.ts

FROM toolchain AS firmware-licences
# In full, the commit that the core's versions.txt names.
ARG esp_idf_commit=a45de8ccca14543ede6e6342f1e16931a9c601ac
ARG tft_espi_commit=2e7c8224c719a4f36408ea87a3ca1eb1e31b24dc
WORKDIR /licences
COPY LICENSE evey.txt
RUN <<'EOF'
#!/bin/bash
set -euo pipefail
packages=/root/.arduino15/packages/esp32
core=$packages/hardware/esp32/$esp32_core_version
compiler=$(echo "$packages"/tools/esp-x32/*)

raw() {
  curl --fail --silent --show-error --retry 5 --retry-all-errors "https://raw.githubusercontent.com/$1"
}
esp_idf() {
  raw "espressif/esp-idf/$esp_idf_commit/$1"
}
opening_comment() {
  sed '/^#/,$d'
}

cp "$packages/tools/esp32s3-libs/$esp32_core_version/versions.txt" esp-idf-versions.txt
grep --quiet "^esp-idf: .* ${esp_idf_commit:0:11}$" esp-idf-versions.txt
lib_builder_commit=$(sed --quiet 's/^lib-builder: .* //p' esp-idf-versions.txt)
gcc_version=$("$compiler/bin/xtensa-esp32s3-elf-gcc" --version | sed --quiet '1s/.*crosstool-NG \([^)]*\)).*/\1/p')

export GIT_DIR=/tmp/esp-idf
git init --quiet
git remote add origin https://github.com/espressif/esp-idf.git
git fetch --quiet --depth 1 --filter=blob:none origin "$esp_idf_commit"
submodule_commit() {
  git rev-parse "$esp_idf_commit:components/$1"
}
lwip=espressif/esp-lwip/$(submodule_commit lwip/lwip)
cjson=DaveGamble/cJSON/$(submodule_commit json/cJSON)
protobuf_c=protobuf-c/protobuf-c/$(submodule_commit protobuf-c/protobuf-c)

raw "espressif/arduino-esp32/$esp32_core_version/LICENSE.md" > esp32-core.md
cat "$core/libraries/ESPmDNS/src/ESPmDNS.cpp" "$core/cores/esp32/Udp.h" \
  | sed --quiet '/^\/\*/,/\*\//p' > esp32-core-notices.txt
cp /root/Arduino/libraries/Seeed_GFX2/LICENSE seeed-gfx2.txt
raw "Bodmer/TFT_eSPI/$tft_espi_commit/license.txt" > tft-espi.txt
esp_idf LICENSE > esp-idf.txt
esp_idf docs/en/COPYRIGHT.rst > esp-idf-copyright.rst
for source in xtensa/xtensa_context.S lwip/port/hooks/tcp_isn_default.c esp_system/ubsan.c; do
  esp_idf "components/$source" | opening_comment
done > esp-idf-notices.txt
esp_idf components/freertos/FreeRTOS-Kernel/LICENSE.md > freertos.md
esp_idf components/wpa_supplicant/README > wpa-supplicant.txt
raw "$lwip/COPYING" > lwip.txt
for source in core/{dns,ipv4/{dhcp,etharp,igmp},ipv6/{dhcp6,ip6}} apps/sntp/sntp netif/ethernet \
  netif/ppp/{auth,fsm,ipcp,lcp,magic,ppp,pppos,upap,vj}; do
  raw "$lwip/src/$source.c" | opening_comment
done >> lwip.txt
raw "$cjson/LICENSE" > cjson.txt
raw "$protobuf_c/LICENSE" > protobuf-c.txt
cp "$compiler/share/licenses/newlib/COPYING.NEWLIB" newlib.txt
cp "$compiler/share/licenses/gcc/COPYING3" gcc.txt
cp "$compiler/share/licenses/gcc/COPYING.RUNTIME" gcc-runtime-exception.txt

cat > README.txt <<README
firmware.ino.bin is the firmware of evey's terminal. evey's own part is under the MIT licence
(evey.txt). Its source is at https://github.com/gariasf/evey, at the commit this image is tagged
with. "npm run firmware" there builds the firmware again, also with a changed core or library.

The firmware uses the following, each covered by its own licence:

- The ESP32 Arduino core $esp32_core_version, under the LGPL-2.1 (esp32-core.md), with parts under
  the MIT licence (esp32-core-notices.txt).
  Source: https://github.com/espressif/arduino-esp32/tree/$esp32_core_version
- Seeed_GFX2, under the MIT licence, with parts under the BSD licence (seeed-gfx2.txt). Its fonts
  come from TFT_eSPI (tft-espi.txt).
  Source: https://github.com/Seeed-Studio/Seeed_GFX2/tree/$seeed_gfx2_commit
- The ESP-IDF libraries that the core carries already built, under the Apache License 2.0
  (esp-idf.txt). esp-idf-copyright.rst lists the parts under other licences. Of those, the firmware
  links FreeRTOS (freertos.md), lwIP and its PPP code (lwip.txt), wpa_supplicant
  (wpa-supplicant.txt), cJSON (cjson.txt), protobuf-c (protobuf-c.txt), Xtensa's libhal, the TLSF
  allocator and FreeBSD's net80211. TLSF is under the same three-clause BSD licence as
  wpa_supplicant, and net80211 under its first two clauses. esp-idf-notices.txt has the notices of
  Cadence's Xtensa code, MINIX 3's TCP sequence numbers and the UBSAN runtime.
  Source: https://github.com/espressif/esp-idf/tree/$esp_idf_commit
  Its components from https://components.espressif.com are listed in esp-idf-versions.txt, and
  https://github.com/espressif/esp32-arduino-lib-builder/tree/$lib_builder_commit builds it.
- newlib, from the compiler, under BSD licences (newlib.txt), and GCC's libgcc and libstdc++, under
  the GPL-3.0 (gcc.txt) with the GCC Runtime Library Exception (gcc-runtime-exception.txt).
  Source: https://github.com/espressif/gcc/tree/$gcc_version
  and https://github.com/espressif/newlib-esp32, at the branch that
  https://github.com/espressif/crosstool-NG/tree/$gcc_version builds the compiler with
README
EOF

FROM base AS runtime
RUN apt-get update --error-on=any \
  && apt-get install --yes --no-install-recommends \
    chromium-headless-shell fonts-dejavu-core sqlite3 git openssh-client \
  && rm -rf /var/lib/apt/lists/*
ENV FONTCONFIG_FILE=/app/server/fonts.conf
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY --from=firmware /app/build/firmware/version /app/build/firmware/firmware.ino.bin build/firmware/
COPY --from=firmware-licences /licences build/firmware/licences
COPY server server
COPY fixtures/store fixtures/store
RUN mkdir data && chown node:node data
USER node
EXPOSE 8021 8022 8025
CMD ["node", "server/main.ts"]

FROM runtime AS verify
USER root
RUN npm ci
COPY . .
CMD ["npm", "run", "--silent", "checks"]
