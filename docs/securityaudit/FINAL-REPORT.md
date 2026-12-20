# ArtifactGate Security Audit — Final Report (early conclusion)

Date: 2026-12-19 (WIB)
Target: `/home/marvello/projects/artifactgate`, commit `42c84e5`, 305 files, working tree clean
Resolution: **2026-12-20 — closed, see §9 and §10**: 4 of 6 findings fixed (incl. a new medium from u026), 2 invalid/by design; 0 of 18 leads exploitable; u024/u026 reviewed; dependencies clean
Status: **CONCLUDED EARLY** — 29 of 31 units reviewed. u024 and u026 exhausted harness retries
(timeout twice each); manual retry stopped by operator decision. Phases 2-6 (second
pass, cross-unit rounds, dependency check, lenses) not executed.

Only this report is kept in the repo (2026-12-20); the run files below stayed local.
Deliverables in this folder: `FINAL-REPORT.md` (this file), `FINDINGS.md` (merged findings +
leads + open items from all 29 replies), `findings.json` (machine-readable merge), `results/`
(per-unit replies), `plan/` (packets), `skill/` (pinned skill copy), logs, `results/raw/`.

## 1. Method

Audit driven by the `security-audit` skill (pinned copy in `skill/`). Plan: 6 phases, ~86
reviewer agents. Phase 1 (unit review): repo split into 31 units (31 packets, each = review rules
plus `=== REVIEW DATA ===` file payload). Each unit reviewed by an independent agent via opencode
CLI (`delegate/run-agents.cjs --harness opencode`), 3 parallel, JSON replies (`findings`, `leads`,
`open`, `notes`).

Reviewer model: `magnitude/hf:magnitudedev/Qwen4-35B-A3B-GGUF/NVFP4/Qwen4-35B-A3B-NVFP4-00001-of-00002.gguf`
(Magnitude tower, `http://192.168.50.2:10100/inference/v1`, context 65536). Source-only review: no
target code executed. Network checks allowed. No `THREAT-MODEL.md` in repo; reviewers assumed:
unauthenticated remote attacker, any authenticated tenant user, operator deploying with example
values.

Security-relevant deps (`node_modules` absent): `bcryptjs@3.0.3`, `jose@6.2.18`,
`openid-client@6.9.1`, `dompurify@3.5.1`. History: 10 security-fix commits, 21 stated invariants.

## 2. Progress

| Phase | State |
|---|---|
| 1. Unit review (31 units) | 29 of 31 saved. u024, u026 unreviewed (retries stopped by operator) |
| 2. Second unit pass | skipped by operator decision |
| 3. Cross-unit round 1 | skipped by operator decision |
| 4. Dependency check (OSV + source) | skipped by operator decision |
| 5. Cross-unit round 2 + lenses | skipped by operator decision |
| 6. Final report | this document |

Replies: `results/uNNN.txt`; raw streams `results/raw/`; log `run-units.log`.
Note: 7 replies were not strict JSON (prose-wrapped); rescued by brace-matching extraction.
u004, u017, u020 reviewed clean (0 findings, 0 leads, 0 open).

## 3. Findings so far — 5 confirmed, all severity low

1. **[low] `cli/ag.mjs:194`** — API token exposed on the command line via argv during keychain write
   and Claude MCP registration (u002). Visible to other processes via `ps`/procfs.
2. **[low] `src/app/auth/login/[idp]/route.ts:13`** — per-IP rate limit on login start and CLI
   exchange is silently skipped when no client IP is available (u006). Brute-force window when
   `X-Forwarded-For`/socket IP is absent.
3. **[low] `src/auth/oauth-http.ts:18`** — chunked POST bodies are fully buffered before the 16 KB
   size check (u012). Memory-exhaustion vector on the OAuth HTTP surface.
4. **[low] `src/auth/google-access.ts:59`** — admission fails open to stale cached Google-group
   membership when the directory check times out (u012). Availability/revocation-lag issue.
5. **[low] `src/domain/artifacts.ts:59`** — `decodeSent` caps upload bytes but not the number of
   files per version (u021). Many-tiny-files amplification.

## 4. Open leads (feed cross-unit rounds)

Auth/actions surface (most likely to become findings):

- `src/web/actions/content.ts:140` — does `setTagsForm` re-check editor server-side? UI hides
  TagEditor for non-editors; siblings call `requireRole`, tags path unverified (u008).
- `src/web/actions/content.ts:104,80` — do `restoreArtifactForm`/`restoreFolderForm` re-check access
  to client-supplied artifact/folder IDs from hidden fields? (u006)
- `src/web/actions/account.ts:82,74` + `src/auth/oauth.ts:129` — does `oauthDecision` re-validate
  `q_*` params, enforce `redirect_uri` against the registered client, bind state/PKCE? Does
  `createTokenForm` check `limit` belongs to caller? (u010)
- `src/web/auth-actions.ts:67,85,97,118` — rate limits + generic failure on password login, 2FA
  pending-challenge binding, forgot-password enumeration, invite-token server validation? (u009)
- `src/web/actions/sharing.ts:72,142` — does `setMemberRoleForm` enforce entity-admin server-side
  and protect last admin/self-demotion? Does `linkDomainForm` enforce instance admin server-side?
  (u009)
- `src/auth/oauth.ts:165` + `src/auth/cli-login.ts:64` — does `approveAuthorization` intersect the
  granted scope with the client-requested scope, or take the caller's scope? CLI approval mints the
  chosen scope defaulting to `write` with no requested-scope binding in the challenge? (u031)
- `src/domain/entities.ts:23` — open entity creation: any signed-in user can create an entity and
  issue a role-`admin` invite to an arbitrary email; intended, and does creation enforce anything?
  (u031)
- `src/domain/two-factor.ts:1` — do password/2FA server actions rate-limit or lock out failed
  checks at the domain layer, or can they be brute-forced? (u031)
- `src/web/actions/account.ts:122,46` — do `revokeTokenForm`/`rotateTokenForm` verify the token
  belongs to the caller (or caller is admin)? (u030)
- `src/web/actions/content.ts:26` — does `resolveArtifactLink` reject `javascript:`, `data:`, or
  external hrefs before `router.push` in comments.tsx:140-146? (u029)

Content/serve surface:

- `src/app/content/[versionId]/[token]/[[...path]]/route.ts` — does the route set
  `x-frame-options`/CSP itself? `src/proxy.ts:33` claims content host sets its own framing/CSP but
  the rewrite at `src/proxy.ts:15-21` sets none (u001).
- `src/content/serve.ts:152` (open) — PDF branch is the only response served without CSP sandbox;
  if embedded PDF JavaScript runs, what is the impact? (u016)
- `src/web/selection.ts:30,40` — `parseOpenMessage` href segments may be `..`; artifact frame is
  sandboxed with opaque origin (`e.origin === "null"`), so consumer must check `e.source` against
  the iframe's `contentWindow` (u016).

Infra/config surface:

- `src/config.ts:220` → `src/ops/rate-limit.ts:93,102` — can a remote client send spoofed
  `X-Forwarded-For` to choose its rate-limit key when ingress does not sanitize? (u003)
- `src/auth/client-ip.ts:5` — when `CLIENT_IP_HEADER` is set, `clientIp` trusts that header from
  any source; `src/auth/password-login.ts:24` keys the brute-force throttle on it — spoofable
  header would bypass the login lockout. (u013)
- `src/domain/uploads.ts:190` — does every commit path enforce `uploads.user_id = actor.userId`?
  (u021)
- `src/mcp/http.ts:94` — is `readCapped` applied to every MCP POST body incl.
  `publish_artifact`/`update_artifact`? (u021)
- `src/domain/invites.ts:159` (open) — `acceptInvitesForEmail` matches pending invites by email
  address and grants the inviter's shares to the accepting user; admission semantics unverified.
  (u023)

## 5. Candidates reviewed and dropped (deciding evidence in unit notes)

u001: placeholder APP_SECRET guarded (`src/config.ts:86,88`); dev-compose creds not shipped; Azurite
key is documented emulator key; mysql healthcheck password duplicates container env;
`skipTrailingSlashRedirect` compensated by canonical redirect (`src/proxy.ts:28-32`); body-cap
formula consistent + fails closed; app host sets `frame-ancestors 'none'`.

u003: `latest` tag operator-set; plaintext secret.values operator config; same-Service ingress is
documented design with origin separation in code; TLS default on; pod hardened (runAsNonRoot, drop
ALL caps, readOnlyRootFilesystem, seccomp, no SA token); PVC keep intentional; existingSecret skip
documented.

u008: slug lookups followed by `requireRole` viewer checks; share routes 404 without existence
oracle; member visibility is explicit design; title leak fails closed; `returnTo` via
`safeReturnTo`; breadcrumbs cut to permitted levels.

## 6. Harness problems hit and fixed

1. Orphaned agents from shell process-group kill → `setsid nohup` relaunch, kill by PID.
2. Output cap 8192 too small (reasoning model ate budget; measured `reason:"length"`,
   `output:8192`) → raised to 16384 (backup `opencode.json.bak-20261218-unitcap`).
3. Per-unit timeout 2400s too small (units run 10-113 min) → raised to 7200s.
4. Tower `EHOSTUNREACH` outage ~20:2x → verified healthy, run restarted; saved replies preserved.
5. Non-strict-JSON replies (7 of 23) → brace-matching extraction rescue; prompt may need stricter
   JSON-only instruction in later phases.
6. Corrupted packet identifiers in u008 (`folderIdBySlug`, `getCtx()`, `f.entity_slug`) → reviewer
   treated repo as source of truth; check other packets in second pass.

## 7. Not done (skipped by operator decision, 2026-12-19)

1. Units u024 and u026 never reviewed — coverage gap, contents unknown.
2. No cross-unit verification: the 5 findings are single-reviewer claims; leads in §4 are
   unverified questions, not confirmed issues.
3. No dependency vulnerability check (OSV / source review) for `bcryptjs`, `jose`,
   `openid-client`, `dompurify`.
4. No second unit pass; corrupted packet identifiers (u008) not re-checked elsewhere.

If the audit is resumed later: relaunch `run-agents.cjs` with `--only u024 --only u026`
(skips saved replies), then phases 2-6 from `UNIT-REVIEW.md`/`DELEGATION.md`.

## 8. Run state

All agents stopped (orchestrator + children killed by PID, 2026-12-19 ~13:35 WIB). No processes
running. Log: `run-units.log`, `run-units-retry.log`.
## 9. Resolution (2026-12-20)

Each finding and lead was re-checked against the code at `ad59b1d` (plus the fixes below).
Fixes are in the working tree; full SQLite suite green (940 passed, 16 skipped), typecheck and
lint clean on the changed files.

### Findings

| # | Verdict | Evidence / change |
|---|---|---|
| 1 `cli/ag.mjs:194` token on argv | **Fixed (2026-12-20, §10)** | macOS keychain write goes through `security -i` on stdin (token format checked first, then read back because `-i` exit codes aren't reliable); `ag connect claude` pipes the JSON to `claude mcp add-json … -`. Linux `secret-tool` already used stdin. `ag.mjs` 2026-12-20. |
| 2 `auth/login/[idp]/route.ts:13` per-IP limit skipped without IP | **Invalid — by design** | CLAUDE.md: "Client IP only via `CLIENT_IP_HEADER`; unset → per-IP keys are skipped, never a shared bucket" (a shared bucket would let one client lock everyone out). Neither endpoint is a credential guess: login start only creates an attempt row bound to a cookie; the CLI exchange needs a 2-minute single-use code that is burned before the PKCE verifier is checked (`src/auth/cli-login.ts`), so there is nothing to brute-force. Password sign-in, the real guessable surface, is throttled per email regardless of IP (`src/auth/password-login.ts`). |
| 3 `auth/oauth-http.ts:18` chunked body buffered before cap | **Fixed** | `readCapped` (stream reader that stops at the limit) moved from `src/mcp/http.ts` to `src/lib/read-capped.ts` and now used by `readBody` in `src/auth/oauth-http.ts` and by `POST /api/cli/token` (`src/app/api/cli/token/route.ts`, same pattern: 4 KB). The old `text.length` check also counted UTF-16 units, not bytes. Test: `tests/oauth.test.ts` "a chunked body (no content-length) is cut off at 16 KB". No other `req.text()/json()/formData()` reads remain in `src/`. |
| 4 `auth/google-access.ts:59` fail-open to cached group membership | **Invalid — by design** | CLAUDE.md (Google groups): "Sign-in checks run … under a 5 s deadline, falling back to the cache" and "A failed resolution changes nothing … never revoke on error". The cache is the last *successful* Directory answer, so revocation lag = time until the next successful sync or sign-in check; failing closed would lock every group-admitted user out during a Google outage. |
| 5 `domain/artifacts.ts:59` no per-version file count | **Fixed** | `MAX_FILES` (10 000, previously only in staged uploads) moved to `src/domain/artifacts.ts`: checked in `decodeSent` (inline publish/update, before decoding) and in `checkShape` (the merged file list, so repeated partial updates can't grow a version past it). `src/domain/uploads.ts` imports the same constant. Test: `tests/artifacts.test.ts` "refuses more than MAX_FILES files". |

### Leads (§4) — none exploitable

| Lead | Verdict | Evidence |
|---|---|---|
| `setTagsForm` editor check | Not an issue | `run` → `requireUser` (`src/web/actions/shared.ts`); `setTags` starts with `requireRole(…, 'editor')` (`src/domain/tags.ts`) |
| `restoreArtifactForm`/`restoreFolderForm` IDs | Not an issue | `requireRole(…, 'owner', { includeDeleted: true })` in `restoreArtifact` / `restoreFolder`; missing and hidden both `NotFound` |
| `oauthDecision` re-validation, `createTokenForm` limit | Not an issue | Re-runs `parseAuthorizeRequest` server-side: client lookup, `redirectMatches`, S256 PKCE, `state` cap; code row binds `redirect_uri` + challenge. `createApiToken` refuses entities outside `listEntities(actor)` and checks projects via `getProject` |
| Password login / 2FA / forgot / invite | Not an issue | Per-email + per-IP throttle before lookup, `verifyDummy`; 2FA challenge hashed, httpOnly cookie, 5 tries claimed before check, bound to user; forgot-password same answer + un-awaited mail; invite token hashed, expiry/accepted re-read in transaction |
| `setMemberRoleForm`, `linkDomainForm` | Not an issue | Entity/instance admin required, token actors refused, `assertNotLastAdmin` under row lock; `linkDomain` → `requireInstanceAdmin` |
| OAuth / CLI scope binding | Not exploitable; **hardened (§10)** | Was: the user's pick on the consent page won. Now capped at the requested scope. Found on the way: `ag login --scope read` never sent the scope, so the token followed the page default (write) |
| Open entity creation | **Invalid premise** | `createEntity` refuses anyone but SYSTEM or a signed-in instance admin (`src/domain/entities.ts:27`); `docs/user/using.md` says the same |
| 2FA brute force | Not an issue | Code lives in `src/auth/two-factor.ts`: DB `failed_count` → `locked_until`, counted after the transaction; 5 tries per challenge |
| `revokeTokenForm`/`rotateTokenForm` ownership | Not an issue | `canManageToken` in both (`src/auth/tokens.ts`); others get `NotFound` |
| `resolveArtifactLink` → `router.push` | Not an issue | Output is always `artifactPath(entitySlug, siblingSlug)` from DB slugs; href only selects a slug matching `^[a-z0-9][a-z0-9-]*$` |
| Content route CSP / framing | Not an issue | `src/content/serve.ts` sets `sandbox`, `frame-ancestors <app>`, `base-uri 'none'`, `form-action 'none'`, nosniff, no-referrer on every branch |
| Unsandboxed PDF | Not an issue (documented exception) | Only `kind === 'file'` PDFs; still `frame-ancestors <app>` + nosniff; per-version cookieless origin. PDFs inside sites get the sandbox CSP |
| `parseOpenMessage` `..` / `e.source` | Not an issue | Only the last segment is used (sibling slug); consumer checks `e.source !== frameWindow()` (`src/web/comments.tsx`) |
| Spoofed `X-Forwarded-For` | Not spoofable | Unset header → null; `x-forwarded-for` takes the last hop (the one our proxy appends); docs warn never to name a client-set header. Caveat: behind two proxies the last hop is the inner proxy → one shared bucket (operator config, not a bypass) |
| Upload commit ownership | Not an issue | Every path goes through `loadOwn` (`user_id !== actor.userId` → `NotFound`); `claimUpload` re-authorizes the target |
| `readCapped` on every MCP POST | Not an issue | All `/mcp` POST bodies read via `readCapped` after the bearer check |
| `acceptInvitesForEmail` by email | Not an issue | Called only after `emailVerified` (admission) or a mailed link (reset/verify) |
| Other server actions (lookup before auth) | None found | Traced invites, dispatch, comments, grants, tags, service accounts, IdPs, entity settings: authorize first or uniform `NotFound` |

## 10. Follow-up (2026-12-20): remaining items closed

### Fixes

- **Finding 1 (token on argv)** — see the §9 table. Tests: `tests/cli-login.test.ts` "macOS keychain: the token
  goes to `security -i` on stdin…" (incl. a write that silently fails → error) and the `connect claude` test
  (JSON on stdin, `-` on argv). Not run on a real Mac: the stdin command format follows `security(1)`
  interactive mode; the read-back turns any mismatch into a clear `keychain write failed` instead of a silent loss.
- **Scope cap** — `approveAuthorization` stores `read` whenever the client asked for read; `ag login` sends `scope`
  in the `/cli/login` link (`CliLoginParams.scope`, missing = write for older `ag`), the page offers only
  "Read only" then, and `approveCliLogin({ requested })` caps it. Tests in `tests/oauth.test.ts` (read request,
  write picked → read token) and `tests/cli-login.test.ts` (`ag login --scope read` with write picked → read).

### u024 (src/domain/slug, tags, uploads, users, views; src/google/directory) — no findings

Checked and dropped: tag-name oracles (same `Forbidden` for hidden/missing), `listTags` scoped by
`resolveEntity` + token narrowing, `mergeTags` same-entity rule, idempotency keys unique per
`(user_id, idem_key)`, dedupe only against the target's own versions with real sizes, PUT size/hash
checks, `loadOwn` ownership + re-authorize at claim, claim/commit compare-and-set, read tokens refused on
every upload step, `ensureUser` never promotes an existing account, inactive users' tokens refused,
`likeContains` escaping, `viewStats` editor+, Directory client: fixed hosts, 5 MiB cap, 30 s timeout,
encoded path segments, bounded group recursion. Minor hardening, **fixed**: `MAX_OPEN_PER_USER` (20)
was count-then-insert, so a concurrent burst could exceed it; `beginUpload` now re-counts after its
insert and deletes its own row when over (over-refuses a burst, never over-allows; test "a concurrent
burst of begins never ends with more than 20 open uploads" fails on the old code).

### u026 (src/mcp/*, src/ops/*) — 1 finding, fixed

6. **[medium] `src/mcp/http.ts` — no concurrency cap on large `/mcp` bodies.** Any token, read-only included,
   could send many ~34 MB bodies at once (all held in memory, copied several times while parsed) and
   exhaust the process's memory before any tool checked scope. **Fixed:** read tokens get a 1 MiB body cap;
   a body that grows past 1 MiB must take one of `MAX_BIG_POSTS_PER_USER` (4) per-process slots of its user
   (`readCapped`'s new `past` hook in `src/lib/read-capped.ts`), else 429. Small calls never take a slot,
   so parallel agents aren't throttled (the existing "many concurrent valid calls" test still passes).
   Test: `tests/mcp.test.ts` "a read token gets a 1 MiB body cap; one user has at most
   MAX_BIG_POSTS_PER_USER big bodies in flight". Staged-upload PUTs (`src/mcp/upload-http.ts`) take the
   same slots (`bigBodySlot`, shared with `/mcp`); test in `tests/uploads.test.ts`.

Checked and dropped: read tokens blocked from writes in the domain layer (access/uploads/comments/
dispatch), entity/project narrowing in access/projects/artifacts, git-export authorizes first and maps
forbidden to 404, bearer check before any body read on `/mcp`, uploads and export, rate-limit keys from
the trusted header / token id only, `runOnce` lease release only by its holder, telemetry
`TOKEN_SEGMENT` covers every secret-bearing route and query strings are stripped, `/readyz` returns two
booleans, skills resources are a fixed list (no path input).

### Dependency check

`pnpm audit` (prod and all): no known vulnerabilities. OSV (`api.osv.dev`) for the installed
`bcryptjs@3.0.3`, `jose@6.2.18`, `openid-client@6.9.1`, `dompurify@3.5.1`,
`@modelcontextprotocol/sdk@1.32.2`, `next@16.5.1`: no advisories.

### Verification (2026-12-20)

`pnpm test` (SQLite) 945 passed; `pnpm test:pg` 950 passed; `pnpm test:mysql` (MariaDB 11.8) 950 passed
(one earlier run hit a one-off failure in `tests/folders.test.ts`, which passed 3 of 3 alone and on the
full re-run: the known MySQL suite flake); `pnpm typecheck`, `pnpm lint` (repo-wide: `docs/securityaudit/**`
is now in eslint's ignores and `.dockerignore`); `pnpm build`; `pnpm e2e` 15 passed.

### Not done

- No full second unit pass over the 29 units the first run covered. Every finding and lead from those
  units was re-checked by hand in §9; unflagged code in them was not looked at again.
- u024/u026 were reviewed by one reviewer each (Claude subagents, reading current code), not the
  original harness.
