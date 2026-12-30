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
WORKDIR /licences
COPY LICENSE evey.txt
RUN <<'EOF'
set -eu
core_libraries=/root/.arduino15/packages/esp32/tools/esp32s3-libs/$esp32_core_version
cp "$core_libraries/versions.txt" esp-idf-versions.txt
grep --quiet "^esp-idf: .* $(printf %.11s "$esp_idf_commit")$" esp-idf-versions.txt
cp /root/Arduino/libraries/Seeed_GFX2/LICENSE seeed-gfx2.txt

download() {
  curl --fail --silent --show-error --output "$1" "https://raw.githubusercontent.com/$2"
}
download esp32-core.md "espressif/arduino-esp32/$esp32_core_version/LICENSE.md"

export GIT_DIR=/tmp/esp-idf
git init --quiet
git remote add origin https://github.com/espressif/esp-idf.git
git fetch --quiet --depth 1 --filter=blob:none origin "$esp_idf_commit"
git show "$esp_idf_commit:LICENSE" > esp-idf.txt
git show "$esp_idf_commit:docs/en/COPYRIGHT.rst" > esp-idf-copyright.rst
git show "$esp_idf_commit:components/newlib/COPYING.NEWLIB" > newlib.txt
git show "$esp_idf_commit:components/freertos/FreeRTOS-Kernel/LICENSE.md" > freertos.md
git show "$esp_idf_commit:components/wpa_supplicant/README" > wpa-supplicant.txt
submodule_commit() {
  git rev-parse "$esp_idf_commit:components/$1"
}
download lwip.txt "espressif/esp-lwip/$(submodule_commit lwip/lwip)/COPYING"
download cjson.txt "DaveGamble/cJSON/$(submodule_commit json/cJSON)/LICENSE"
download protobuf-c.txt "protobuf-c/protobuf-c/$(submodule_commit protobuf-c/protobuf-c)/LICENSE"

cat > README.txt <<README
firmware.ino.bin is the firmware of evey's terminal. evey's own part is under the MIT licence
(evey.txt). Its source is at https://github.com/gariasf/evey, at the commit this image is tagged
with. "npm run firmware" there builds the firmware again, also with a changed core or library.

The firmware uses the following, each covered by its own licence:

- The ESP32 Arduino core $esp32_core_version, under the LGPL-2.1 (esp32-core.md).
  Source: https://github.com/espressif/arduino-esp32/tree/$esp32_core_version
- Seeed_GFX2, under the MIT licence, with parts under the BSD licence (seeed-gfx2.txt).
  Source: https://github.com/Seeed-Studio/Seeed_GFX2/tree/$seeed_gfx2_commit
- The ESP-IDF libraries that the core carries already built, under the Apache License 2.0
  (esp-idf.txt). esp-idf-copyright.rst lists the parts under other licences. Of those, this
  firmware holds newlib (newlib.txt), FreeRTOS (freertos.md), lwIP (lwip.txt), wpa_supplicant
  (wpa-supplicant.txt), cJSON (cjson.txt), protobuf-c (protobuf-c.txt), Xtensa's libhal, the TLSF
  allocator and FreeBSD's net80211. TLSF is under the same three-clause BSD licence as
  wpa_supplicant, and net80211 under its first two clauses.
  Source: https://github.com/espressif/esp-idf/tree/$esp_idf_commit
  Its components from https://components.espressif.com are listed in esp-idf-versions.txt, and
  https://github.com/espressif/esp32-arduino-lib-builder builds the libraries.
- GCC's libgcc and libstdc++, under the GPL-3.0 with the GCC Runtime Library Exception.
  Source: https://github.com/espressif/gcc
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
