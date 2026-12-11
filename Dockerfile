# syntax=docker/dockerfile:1
# One image for every host (amd64 + arm64). Node 26 LTS, base pinned by multi-arch index digest (Dependabot bumps it).
# deps/build run on the build machine's own architecture ($BUILDPLATFORM): the output is plain JS, so a multi-arch
# build never runs `next build` under emulation. Only the small final stage is per target architecture.
ARG NODE_IMAGE=node:26.13.1-alpine@sha256:6bd9ab43c0ec0190ca7b2d193906cb8b7edf6e7f4afa43ddeccd6452710bffb5

FROM --platform=$BUILDPLATFORM ${NODE_IMAGE} AS deps
ENV NEXT_TELEMETRY_DISABLED=1
WORKDIR /app
# Node 25+ ships without corepack: install the pnpm version package.json pins ("packageManager", kept current by Dependabot).
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN npm install -g "$(node -p "require('./package.json').packageManager")"
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store pnpm install --frozen-lockfile

FROM deps AS build
COPY . .
# better-sqlite3's traced prebuilds are for the build machine (every OS): drop them; the run stage adds the target's one.
RUN --mount=type=cache,id=next-cache,target=/app/.next/cache pnpm build && pnpm build:admin \
 && rm -rf .next/standalone/node_modules/.pnpm/better-sqlite3@*/node_modules/better-sqlite3/prebuilds

FROM ${NODE_IMAGE} AS run
ARG TARGETARCH
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 NEXT_MANUAL_SIG_HANDLE=true PORT=3000 HOSTNAME=0.0.0.0 \
    DB_DIALECT=sqlite DATABASE_URL=file:/data/artifactgate.db STORAGE_PATH=/data/blobs
WORKDIR /app
# npm isn't used at runtime. Removing it doesn't shrink the image (it's in the base layer), but it's gone from what runs and what scanners see.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx
# App files stay root-owned: the server (user node) can read but never rewrite its own code. It writes only /data
# (and /tmp); the Helm chart mounts the rest read-only.
COPY --from=build /app/.next/standalone ./
COPY --from=build /app/.next/static ./.next/static
COPY --from=build /app/public ./public
# Read at runtime from the working folder: built-in guides, downloads, mermaid bundle, admin CLI.
COPY --from=build /app/docs/user ./docs/user
COPY --from=build /app/docs/admin ./docs/admin
COPY --from=build /app/cli/ag.mjs ./cli/ag.mjs
COPY --from=build /app/skills/artifactgate ./skills/artifactgate
COPY --from=build /app/node_modules/mermaid/dist/mermaid.min.js ./node_modules/mermaid/dist/mermaid.min.js
COPY --from=build /app/dist/admin.mjs ./admin.mjs
# better-sqlite3: only the musl prebuild for this image's architecture (amd64 → x64), linked at the top level for admin.mjs.
COPY --from=build /app/node_modules/better-sqlite3/prebuilds /tmp/prebuilds
RUN set -e; arch=$([ "$TARGETARCH" = amd64 ] && echo x64 || echo "$TARGETARCH"); \
    dir=$(ls -d node_modules/.pnpm/better-sqlite3@*/node_modules/better-sqlite3); \
    mkdir -p "$dir/prebuilds" && cp "/tmp/prebuilds/linuxmusl-$arch.node" "$dir/prebuilds/" && rm -rf /tmp/prebuilds; \
    ln -s "${dir#node_modules/}" node_modules/better-sqlite3; \
    mkdir /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD wget -qO- http://127.0.0.1:3000/healthz >/dev/null || exit 1
CMD ["node", "server.js"]
