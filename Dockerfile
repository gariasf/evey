FROM node:24-trixie-slim@sha256:83079001d4ca6bf276035aa1c7b819b9542fc87a858a4fdc52ccc014bbf92143 AS runtime
RUN apt-get update \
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
EXPOSE 8021
CMD ["node", "server/main.ts"]

FROM runtime AS verify
USER root
RUN npm ci
COPY . .
CMD ["npm", "run", "--silent", "checks"]
