# Built-in docs ("How to use") — Design

**Date:** 2026-11-19 · **Status:** approved (approach A, option 2 layout), 2026-11-19

## Intent
A fresh ArtifactGate should explain itself inside the app. The repo's guides are split into what **users** need and what **instance admins** need. On first start both are published into the app, so people read them where they work. Users without repo access also need the `ag` CLI and the agent skill, so the app serves those too.

## Goals / non-goals / anti-goals
- Goals: split `docs/` into `docs/user/` and `docs/admin/`; seed them on startup as two projects in a built-in entity, one guide artifact each; keep them current when the repo docs change; every user can read the User guide, only instance admins the Admin guide; signed-in users can download `ag.mjs` and `SKILL.md` from the app.
- Non-goals: links between separate artifacts (a later feature); a general "visible to everyone" setting; seeding `docs/development.md` or `docs/specs/`.
- Anti-goals: the Admin guide (env vars, deployment, pepper handling) reaching non-admins; recreating docs an admin deliberately deleted; a loginable system account; overwriting history (updates are new versions).

## Approaches
- **A (picked):** one built-in entity, each guide one multi-file Markdown artifact (page-to-page links already work inside an artifact).
  - Layout, option 2 (owner's pick): project **"How to use"** (User guide) shared viewer with every user; project **"Admin guide"** (Admin guide) with no shares, so only instance admins see it. Access inside a project comes from the project's shares (`locate()` in `src/domain/access.ts`), so the two guides can't share one project.
  - Rejected layouts: both in one project (would expose the Admin guide); Admin guide as a loose artifact; changing the access rules.
- B (rejected for now): one artifact per page; needs cross-artifact links and an instance-wide visibility flag first.

## Design

### Repo docs
```
docs/README.md           index: User guide, Admin guide, development, specs
docs/user/index.md       entry: what ArtifactGate is + links to the pages below
docs/user/using.md       entities, projects, sharing, viewer, diffs, comments, tags, search, Markdown/Mermaid, library,
                         "If you're an entity admin" (members, tags, activity log, domains as seen by entity admins)
docs/user/agents.md      tokens, MCP setup, the ag CLI install, the skill install, review loop
docs/user/cli.md         ag reference
docs/admin/index.md      entry
docs/admin/install.md    (was getting-started)
docs/admin/configuration.md, sign-in.md, google-groups.md, deployment.md, admin-cli.md
docs/development.md      repo only
```
Rule: links inside `docs/user/` stay inside it, same for `docs/admin/`, except two allowed download links in the User guide written repo-relative: `../../cli/ag.mjs` and `../../skills/artifactgate/SKILL.md` (they work on GitHub). The Admin guide may name the User guide in text. A test enforces this.

### Seeding (`src/jobs/builtin-docs.ts`, run from `src/instrumentation.ts` at startup, also `pnpm admin seed-docs`)
- New migration `0009_instance_settings`: table `instance_settings(key text pk, value text not null)`. Keys: `docs.system_user`, `docs.entity`, `docs.user_project`, `docs.user_guide`, `docs.admin_project`, `docs.admin_guide`, `docs.seeded`.
- **First run** (no `docs.seeded` key) runs as resumable steps: each step checks its key, creates its object with the existing domain functions, then writes the key, so a crash mid-way resumes instead of duplicating. Steps:
  - a system user: email `docs@artifactgate.invalid`, name "ArtifactGate", status `active`, not instance admin, no identity, no password. It can't sign in (no identity; `.invalid` email is never verified by a real IdP; no invite can target an existing email).
  - entity: slug `artifactgate` (or `artifactgate-docs`, `-2`… if taken), name "ArtifactGate", system user as entity **admin**.
  - project "How to use" (slug `how-to-use`) with artifact "User guide"; project "Admin guide" (slug `admin-guide`) with artifact "Admin guide". Published by the actor `{ userId: systemUser }` (entity admin → owner) through the normal domain functions; audit events as usual.
  - viewer shares (`target_type = 'project'`, `source = 'builtin'`) on "How to use" for every existing user except the system user; then `docs.seeded`.
- **Every start after that:** for each guide whose artifact and project still exist and aren't deleted, build the file set; if any path or content differs from the current version, publish a new version as the system user (message "Docs updated"). Deleted guide/project/entity → skip, never recreate. Missing `docs/` folder (e.g. a slim deploy) → log a warning, skip.
- File set = every `.md` under the guide folder (paths relative, `index.md` entry), with the two download links rewritten to `${APP_URL}/downloads/ag.mjs` and `${APP_URL}/downloads/SKILL.md`. A change of `APP_URL` therefore shows up as a new version, which is fine.
- Change check: compare a sorted path → sha256 map of the new files with the current version's files.
- An admin's edit to a guide in the app is replaced by the repo version at the next start (as a new version; history kept). Documented in the Admin guide.
- No `docs/` folder → warn, write no keys (a later deploy with docs still seeds).
- Concurrency: single replica (same as the other jobs).

### New users see the User guide
`ensureUser`, inside its create transaction, adds a viewer share (`project`, `builtin`) on `docs.user_project` when `docs.seeded` exists and the project still exists. It's the only place users are created, so all paths (CLI, SSO, password invite, groups, domains) get it. Users who exist at first run get it from the seed. An admin may remove a `builtin` share like a direct one; nothing re-adds it.

### System user
Email `docs@artifactgate.invalid`, name "ArtifactGate", no identity, no password, not instance admin. Shown in user lists like anyone else (it owns the docs). Ordinary users see the entity as guests (Library → Shared with me).

### Links that leave the sandbox
Markdown rendering gives absolute `http(s)` links `target="_blank" rel="noopener noreferrer"`, so they open in a new tab (the iframe can't open downloads or app pages itself). Relative links are unchanged.

### Downloads (`src/app/downloads/[file]/route.ts`)
- Allowlist `ag.mjs` → `cli/ag.mjs`, `SKILL.md` → `skills/artifactgate/SKILL.md`, read from the app folder (like the Mermaid bundle).
- Requires a signed-in session (same check pages use; signed-out → sign-in redirect). API tokens are not accepted. Unknown file → 404. `content-disposition: attachment`, `nosniff`, private cache.
- `docs/user/agents.md` points users to these (and to `ag` usage once installed).

### Docs to update
README links, `docs/user/agents.md` download instructions, CLAUDE.md (paths `docs/user/cli.md` etc., the seeding rules, "Docker image must include `docs/`, `cli/`, `skills/`, mermaid"), `docs/admin/deployment.md` (the built-in project and how to delete it), memory note.

## Left to the builder
- Exact wording of the split pages and the entity-admin section.
- How the session check is reused in the downloads route (follow the audit export route).
- How the seeding job reads files (`process.cwd()` like `src/content/vendor.ts`).
