# Build from the repository root with docker build -f server/Dockerfile .
# Packages and the web build hold no machine code, so the builder's own CPU makes them once for every platform.
FROM --platform=$BUILDPLATFORM oven/bun:1.4.3@sha256:ec06c3b6cea04192ae6770c434f668ca41d343ad19fa6472216c7b48be39c598 AS install
WORKDIR /app
COPY server/package.json server/bun.lock server/bunfig.toml ./
RUN bun install --frozen-lockfile --production

FROM install AS webapp
WORKDIR /app/webapp
COPY server/webapp/package.json server/webapp/bun.lock server/webapp/bunfig.toml ./
RUN bun install --frozen-lockfile
COPY server/webapp/ ./
COPY server/src/report_types.ts server/src/planning.ts server/src/limits.ts server/src/month.ts server/src/time.ts /app/src/
COPY server/src/transactions/card_payments/rules.ts /app/src/transactions/card_payments/
COPY server/src/merchants/brands.ts server/src/merchants/brands.json /app/src/merchants/
RUN bun run build

FROM install AS runtime-deps
RUN find node_modules -type f \( -name '*.map' -o -name '*.d.ts' -o -name '*.d.cts' -o -name '*.d.mts' \) -delete

FROM oven/bun:1.4.3-alpine@sha256:629e17411f1f129dbec3af78d5af9c9f2a937435c80349437206c6b0b7422373
WORKDIR /app
COPY --from=runtime-deps /app/node_modules ./node_modules
COPY server/package.json server/bunfig.toml server/tsconfig.json ./
COPY server/src ./src
COPY server/scripts ./scripts
COPY server/drizzle ./drizzle
COPY --from=webapp /app/webapp/dist ./webapp/dist

# Keep the uid and gid that own existing ledgers. New volumes inherit them.
RUN mkdir /data && chown bun:bun /data
USER bun
VOLUME ["/data"]
EXPOSE 8787

# Homelab builds supply REVISION. The release workflow supplies the full build identity.
ARG REVISION=dev
ARG WORTHNOOK_BUILD_REVISION=$REVISION
ARG VERSION=dev
ARG CREATED
LABEL org.opencontainers.image.title="Worthnook" \
  org.opencontainers.image.description="A self-hosted household budget with a web app, HTTP API and MCP server." \
  org.opencontainers.image.url="https://worthnook.app" \
  org.opencontainers.image.documentation="https://worthnook.app/docs/" \
  org.opencontainers.image.source="https://github.com/worthnook/worthnook" \
  org.opencontainers.image.licenses="AGPL-3.0-only" \
  org.opencontainers.image.version=$VERSION \
  org.opencontainers.image.created=$CREATED \
  org.opencontainers.image.revision=$WORTHNOOK_BUILD_REVISION

ENV NODE_ENV=production \
  WORTHNOOK_HOST=0.0.0.0 \
  WORTHNOOK_PORT=8787 \
  WORTHNOOK_DATA_DIR=/data \
  WORTHNOOK_BUILD_REVISION=$WORTHNOOK_BUILD_REVISION

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["bun", "-e", "const r = await fetch('http://127.0.0.1:' + (process.env.WORTHNOOK_PORT || 8787) + '/api/v1/health'); process.exit(r.ok && (await r.json()).db === true ? 0 : 1)"]

CMD ["bun", "src/index.ts"]
