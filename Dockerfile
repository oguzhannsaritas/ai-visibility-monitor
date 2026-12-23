# syntax=docker/dockerfile:1
# To pin the base in a release, supply NODE_IMAGE=node:24-bookworm-slim@sha256:<approved-digest>.
ARG NODE_IMAGE=node:24-bookworm-slim
FROM ${NODE_IMAGE} AS build
WORKDIR /build
COPY package.json package-lock.json ./
RUN node -e "const [major,minor]=process.versions.node.split('.').map(Number); if (major<24 || major===24 && minor<14) process.exit(1)" \
    && npm ci --include=dev --ignore-scripts --no-audit --no-fund
COPY tsconfig.json ./
COPY web/ ./web/
COPY runner/ ./runner/
COPY server/ ./server/
RUN npm run typecheck && npm run build \
    && npm prune --omit=dev --ignore-scripts --no-audit --no-fund

FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production \
    AVM_MODE=cloud \
    AVM_BIND_HOST=0.0.0.0 \
    PORT=4317 \
    AVM_CLOUD_USER=operator \
    AVM_PASSWORD_FILE=/run/secrets/avm_password \
    AVM_DATA_DIR=/var/lib/avm/data \
    AVM_PROFILE_DIR=/var/lib/avm/profiles \
    AVM_CHROME_PATH=/usr/bin/chromium \
    HOME=/tmp/avm-home \
    XDG_CONFIG_HOME=/tmp/avm-home/config \
    XDG_CACHE_HOME=/tmp/avm-home/cache \
    XDG_RUNTIME_DIR=/tmp/avm-runtime
RUN apt-get update \
    && apt-get install -y --no-install-recommends chromium chromium-sandbox fonts-liberation fonts-noto-core ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && install -d -o node -g node -m 0700 /var/lib/avm/data /var/lib/avm/profiles
WORKDIR /app
COPY --from=build /build/node_modules ./node_modules
COPY --from=build /build/package.json ./package.json
COPY --from=build /build/dist ./dist
COPY --from=build /build/server ./server
COPY --from=build /build/runner ./runner
COPY deploy/backup.mjs deploy/restore.mjs deploy/remove-fixture.mjs ./deploy/
COPY --chmod=0555 deploy/entrypoint.sh /usr/local/bin/avm-start
USER 1000:1000
EXPOSE 4317
ENTRYPOINT ["/usr/local/bin/avm-start"]
CMD ["node","--disable-warning=ExperimentalWarning","server/main.ts"]
