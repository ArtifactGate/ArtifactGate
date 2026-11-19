# syntax=docker/dockerfile:1
# One image for every host (amd64 + arm64). Node 26 LTS, base pinned by multi-arch index digest (Dependabot bumps it).
FROM node:26.13.1-alpine@sha256:6bd9ab43c0ec0190ca7b2d193906cb8b7edf6e7f4afa43ddeccd6452710bffb5 AS base
ENV NEXT_TELEMETRY_DISABLED=1
WORKDIR /app

FROM base AS deps
# Node 25+ ships without corepack: install the pnpm version package.json pins.
RUN npm install -g pnpm@9.5.0
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile

FROM deps AS build
COPY . .
RUN pnpm build && pnpm build:admin

FROM base AS run
ENV NODE_ENV=production PORT=3000 HOSTNAME=0.0.0.0 \
    DB_DIALECT=sqlite DATABASE_URL=file:/data/artifactgate.db STORAGE_PATH=/data/blobs
COPY --from=build --chown=node:node /app/.next/standalone ./
COPY --from=build --chown=node:node /app/.next/static ./.next/static
COPY --from=build /app/public ./public
# Read at runtime from the working folder: built-in guides, downloads, mermaid bundle, admin CLI.
COPY --from=build /app/docs/user ./docs/user
COPY --from=build /app/docs/admin ./docs/admin
COPY --from=build /app/cli/ag.mjs ./cli/ag.mjs
COPY --from=build /app/skills/artifactgate ./skills/artifactgate
COPY --from=build /app/node_modules/mermaid/dist/mermaid.min.js ./node_modules/mermaid/dist/mermaid.min.js
COPY --from=build /app/dist/admin.mjs ./admin.mjs
# The standalone tree keeps better-sqlite3 under .pnpm only; the bundled admin CLI imports it by name.
RUN cd node_modules && ln -s "$(ls -d .pnpm/better-sqlite3@*/node_modules/better-sqlite3)" better-sqlite3 && cd .. \
 && mkdir /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD wget -qO- http://127.0.0.1:3000/healthz >/dev/null || exit 1
CMD ["node", "server.js"]
