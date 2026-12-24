# Bouwen vanuit de hoofdmap van de repo: docker build -f server/Dockerfile .
FROM node:22-bookworm-slim
# Chromium maakt momentopnamen van webpagina-dia's (voor spelers zonder browser).
# poppler-utils leest pdf-dia's.
# pg_dump (versie 16, net als de database in docker-compose.yml) maakt de backups; die komt uit de PostgreSQL-repository.
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg poppler-utils ca-certificates chromium fonts-liberation fonts-noto-color-emoji postgresql-common \
 && /usr/share/postgresql-common/pgdg/apt.postgresql.org.sh -y \
 && apt-get install -y --no-install-recommends postgresql-client-16 \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY server/package.json server/package-lock.json ./
RUN npm ci --omit=dev
COPY server/tsconfig.json ./
COPY server/migrations ./migrations
COPY server/src ./src
# Spelersoftware, aangeboden via /install zodat een Pi hem van de server kan halen.
COPY player/install.sh player/rollback.sh /opt/signage-player/
COPY player/mpv /opt/signage-player/mpv
COPY player/signage_player /opt/signage-player/signage_player
COPY player/systemd /opt/signage-player/systemd
COPY player/wifi /opt/signage-player/wifi
COPY player/clock /opt/signage-player/clock
# Android-speler (APK), aangeboden via /apk. De workflow Server-image zet hem in android/dist.
COPY android/dist /opt/dialoop-android
# Handleiding (Markdown + schermafbeeldingen), getoond op /handleiding.
COPY docs/handleiding /opt/dialoop-handleiding
ENV NODE_ENV=production DATA_DIR=/data PLAYER_DIR=/opt/signage-player HANDLEIDING_DIR=/opt/dialoop-handleiding ANDROID_APK_DIR=/opt/dialoop-android
# /data moet van de gebruiker node zijn; een nieuw Docker-volume neemt deze eigenaar over.
RUN mkdir -p /data && chown node:node /data
VOLUME /data
EXPOSE 3000
USER node
CMD ["node_modules/.bin/tsx", "src/index.ts"]
