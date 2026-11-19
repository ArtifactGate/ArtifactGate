# Ship basics (Phase 7 part 1) — plan, approved 2026-11-19 (Node 26 LTS instead of 24)

Spec: docs/specs/2026-11-16-artifactgate-design.md §8 (healthz/readyz, rate limits on login/token auth/publish, one multi-arch image, compose). Standards: common-tech ci-supply-chain.md, multi-arch-images.md (QEMU like ciamik: private repo).

- [ ] 1. Health: `GET /healthz` (200 `{ok:true}`), `GET /readyz` (DB `select 1` + storage dir writable; 503 + which check failed). No auth, no cookies. Proxy lets both through on any Host (probes use IP Host).
- [ ] 2. Rate limits: shared sliding-window `src/lib/rate-limit.ts` (`limiter(windowMs, max).hit(key) → { ok, retryAfterSec }`); password-reset `allow` moves onto it. MCP: per IP for failed bearer auth (20/min, IP only with CLIENT_IP_HEADER), per token 120/min, publish/update per user 30/min → 429 + Retry-After. `/auth/login/[idp]` per IP 20/min. Tests per limiter + MCP 429.
- [ ] 3. Node 26: `.nvmrc` 26.13.1, `engines.node >=26.13`, `@types/node` ^26, docs (install.md, development.md). CLI stays Node ≥18.
- [ ] 4. Image: `next.config` `output: 'standalone'`; Dockerfile (node:26.13.1-alpine@sha256:6bd9…, pnpm via npm, non-root, `/data` volume, HEALTHCHECK) copying docs/ cli/ skills/ mermaid bundle; admin CLI bundled to `admin.mjs` (esbuild). `.dockerignore`. `docker-compose.yml` (SQLite) + `docker-compose.postgres.yml`; ports on 127.0.0.1. Verify: local build, run, healthz/readyz, docs seeded, mermaid + downloads served, `node admin.mjs create-admin`.
- [ ] 5. CI `.github/workflows/ci.yml`: test job (lint, typecheck, test, test:pg with postgres service, build); image job on push to main (QEMU + buildx, linux/amd64+arm64 → ghcr.io/marvello/artifactgate: latest, sha-<short>). Actions pinned by SHA, `permissions: contents: read`. `.github/dependabot.yml` (actions, docker).
- [ ] 6. Docs: Admin guide deployment (Docker/compose, health, rate limits), CLAUDE.md, backlog ticks.
