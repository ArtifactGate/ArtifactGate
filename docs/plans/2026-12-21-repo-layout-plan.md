# Repo layout cleanup (2026-12-21)

Goal: easier navigation. Moves only, no behaviour change. One commit per step; each one updates every reference (code, CI, Dockerfile, docs, CLAUDE.md) and passes lint, typecheck, `pnpm test` and `pnpm build`.

- [x] 1. Dev/override compose stacks (`dev`, `postgres`, `mysql`, `mariadb`, `azurite`) → `deploy/compose/`. `docker-compose.yml` stays at the root (the quick start). The dev stack sets `name: artifactgate` so its project/volume name doesn't change; Dependabot scans both directories.
- [x] 2. `tests/` → subfolders mirroring `src/` (`auth/`, `domain/`, `content/`, …); `tests/helpers/` unchanged; repo-wide checks stay in `tests/`. `cli/ag.mjs` keeps its old `tests/client-versions.test.ts` comment: any edit there forces a client version bump.
- [ ] 3. `src/web/` → feature folders (share, viewer, watermark, tokens, …).

Out of scope: `src/app/` (paths are routes), `src/domain/` and the other `src/` layers (already grouped), `docs/`.
