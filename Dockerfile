# Angel Mail as one image: the Next.js server in standalone form, plus the distro's Chromium for
# unsubscribe pages that need a button pressed (lib/unsubclick.ts, CHROME_PATH). docker-compose.yml
# runs it twice (the app, and the scheduled-task runner) beside Postgres. docs/REFERENCE.md "Run it yourself".
#
#   docker build -t angel-mail .
#   docker run -p 3400:3400 -v angel-data:/data --env-file .env angel-mail
#
# Secrets never go in the image: they come from the environment at run time (.env, written by
# `npx create-angel-mail --docker`). angel.config.ts is read at build time, so rebuild after
# changing it (docker compose up -d --build).

ARG NODE_IMAGE=node:22-bookworm-slim

# ---- 1. Dependencies (cached until package-lock.json changes) ----
FROM ${NODE_IMAGE} AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

# ---- 2. Build (.next/standalone: server.js and only the node_modules it uses) ----
FROM ${NODE_IMAGE} AS build
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# The commit this image came from, for /api/health (there is no .git in the build context).
ARG SM_BUILD_SHA=""
ENV NEXT_TELEMETRY_DISABLED=1 SM_STANDALONE=1 SM_BUILD_SHA=${SM_BUILD_SHA}
RUN npm run build \
  && cp -r public .next/standalone/public \
  && cp -r .next/static .next/standalone/.next/static

# ---- 3. Run ----
FROM ${NODE_IMAGE} AS run
RUN apt-get update \
  && apt-get install -y --no-install-recommends chromium fonts-liberation ca-certificates \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
# SM_DOCKER tells /setup where it runs (it shows the .env lines instead of writing a file).
# SM_DB_DIR: the embedded database when there is no DATABASE_URL, and the uploads folder beside it
# (/data/db-uploads); /data is the volume.
ENV NODE_ENV=production \
  NEXT_TELEMETRY_DISABLED=1 \
  SM_DOCKER=1 \
  PORT=3400 \
  HOSTNAME=0.0.0.0 \
  CHROME_PATH=/usr/bin/chromium \
  SM_DB_DIR=/data/db
COPY --from=build --chown=node:node /app/.next/standalone ./
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 3400
# 200 once the database answers and Gmail is set up (503 until /setup is done: lib/health.ts).
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3400)+'/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "server.js"]
