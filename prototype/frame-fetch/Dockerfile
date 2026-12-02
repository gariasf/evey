FROM node:24-bookworm
RUN apt-get update && apt-get install -y --no-install-recommends chromium fonts-dejavu-core python3-pil && rm -rf /var/lib/apt/lists/*
COPY fonts.conf /etc/evey/fonts.conf
ENV FONTCONFIG_FILE=/etc/evey/fonts.conf
