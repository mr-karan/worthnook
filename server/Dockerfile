# Build from the repository root:
# docker build -f server/Dockerfile -t ghcr.io/mr-karan/worthnook:latest .

# --- Stage 1: install server production deps ---------------------------------
FROM oven/bun:1.4.3 AS install

WORKDIR /app

COPY server/package.json server/bun.lock server/bunfig.toml ./
RUN bun install --frozen-lockfile --production

# --- Stage 2: build the Vite + React SPA -------------------------------------
FROM oven/bun:1.4.3 AS webapp

WORKDIR /app/webapp

COPY server/webapp/package.json server/webapp/bun.lock server/webapp/bunfig.toml ./
RUN bun install --frozen-lockfile
COPY server/webapp/ ./
COPY server/src/report_types.ts server/src/planning.ts server/src/limits.ts server/src/month.ts server/src/time.ts /app/src/
COPY --from=install /app/node_modules /app/node_modules
RUN bun run build

# --- Stage 3: runtime ---------------------------------------------------------
FROM oven/bun:1.4.3-slim

# The build identity. Homelab's image builder passes the git SHA as REVISION
# (WORTHNOOK_BUILD_REVISION still wins when given), so /api/v1/health can tell
# two builds of the same version apart and the image carries the same value as
# an OCI label.
ARG REVISION=dev
ARG WORTHNOOK_BUILD_REVISION=$REVISION
LABEL org.opencontainers.image.revision=$WORTHNOOK_BUILD_REVISION \
  org.opencontainers.image.source=https://github.com/mr-karan/worthnook \
  org.opencontainers.image.licenses=AGPL-3.0-only \
  org.opencontainers.image.title=Worthnook

WORKDIR /app

ENV NODE_ENV=production \
  WORTHNOOK_HOST=0.0.0.0 \
  WORTHNOOK_PORT=8787 \
  WORTHNOOK_DATA_DIR=/data \
  WORTHNOOK_BUILD_REVISION=$WORTHNOOK_BUILD_REVISION

COPY --from=install /app/node_modules ./node_modules
COPY server/package.json server/bunfig.toml server/drizzle.config.ts server/tsconfig.json ./
COPY server/src ./src
COPY server/scripts ./scripts
COPY server/drizzle ./drizzle
COPY --from=webapp /app/webapp/dist ./webapp/dist

# The server runs as the image's unprivileged bun user. A new named volume
# takes this directory's owner, so the ledger lands writable by that user.
RUN mkdir /data && chown bun:bun /data
USER bun

VOLUME ["/data"]
EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["bun", "-e", "fetch('http://localhost:8787/api/v1/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]

CMD ["bun", "src/index.ts"]
