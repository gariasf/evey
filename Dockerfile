FROM node:24-trixie-slim@sha256:83079001d4ca6bf276035aa1c7b819b9542fc87a858a4fdc52ccc014bbf92143 AS runtime
# Moving this date moves Chromium: move puppeteer-core to the release paired with it.
RUN sed --in-place 's|http://deb.debian.org/\(debian[a-z-]*\)|http://snapshot.debian.org/archive/\1/20261204T120000Z|' \
    /etc/apt/sources.list.d/debian.sources \
  && ! grep --quiet deb.debian.org /etc/apt/sources.list.d/debian.sources \
  && echo 'Acquire::Check-Valid-Until "false";' > /etc/apt/apt.conf.d/snapshot \
  && apt-get update --error-on=any \
  && apt-get install --yes --no-install-recommends \
    chromium-headless-shell fonts-dejavu-core sqlite3 git openssh-client \
  && rm -rf /var/lib/apt/lists/*
ENV FONTCONFIG_FILE=/app/server/fonts.conf
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY server server
COPY fixtures/store fixtures/store
RUN mkdir data && chown node:node data
USER node
EXPOSE 8021 8022 8025
CMD ["node", "server/main.ts"]

FROM runtime AS verify
USER root
RUN apt-get update --error-on=any \
  && apt-get install --yes --no-install-recommends ca-certificates curl python3 \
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
RUN arduino-cli core update-index \
  && arduino-cli core install esp32:esp32@3.3.13 >/dev/null \
  && cd /root/.arduino15 \
  && rm -rf staging packages/esp32/tools/esp32-libs packages/esp32/tools/esp32[!s]*-libs \
    packages/esp32/tools/esp32s2-libs
RUN library_directory=/root/Arduino/libraries/Seeed_GFX2 \
  && git init --quiet "$library_directory" \
  && git -C "$library_directory" fetch --quiet --depth 1 \
    https://github.com/Seeed-Studio/Seeed_GFX2.git b8436b2bd55170e510727f62c336db1731b2f079 \
  && git -C "$library_directory" checkout --quiet FETCH_HEAD
RUN npm ci
COPY . .
CMD ["npm", "run", "--silent", "checks"]
