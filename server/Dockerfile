FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY tsconfig.json ./
COPY migrations ./migrations
COPY src ./src
ENV NODE_ENV=production DATA_DIR=/data
VOLUME /data
EXPOSE 3000
USER node
CMD ["node_modules/.bin/tsx", "src/index.ts"]
