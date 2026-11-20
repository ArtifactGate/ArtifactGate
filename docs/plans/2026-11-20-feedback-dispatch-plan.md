# Agent Feedback Dispatch Queue — Milestone 1 Plan

**Date:** 2026-11-20 · **Tracks:** [roadmap.md](../roadmap.md), [backlog.md](../backlog.md) §2.1

## Goal

Let reviewers queue one open comment thread or all open threads on an artifact for coding agents (`Send to agent` / `Send open to agent`), while agents inspect their queue (`list_dispatches` / `ag inbox`), atomically claim work with timed leases (`claim_dispatch` / `ag claim`), and mark feedback completed (`complete_dispatch` / `ag done`).

## Architecture

1. **Migration (`0010_feedback_dispatches`)**:
   - Portable `feedback_dispatches` table (`text`/`integer` only) linked to `entities`, `artifacts`, `versions`, and nullable `comments` (null = batch all open threads on the artifact), plus leases (`claimed_by_user`, `claimed_by_token`, `lease_expires_at`), `status` (`queued | claimed | done | canceled`), `summary`, and `resolved_version`.
   - Indexed on `(status, entity_id, created_at)` and `(artifact_id, status, created_at)`.
2. **Domain (`src/domain/dispatch.ts`) & Audit (`src/domain/audit-log.ts`)**:
   - `enqueueDispatch`: Requires `commenter+`; serializes duplicate-check inside a transaction holding a row lock on `artifacts` (safe on SQLite and Postgres `READ COMMITTED`); rejects resolved threads, empty open queues, and duplicate pending items (`Conflict`).
   - `cancelDispatch`: Allowed for creator (`commenter+`) or `editor+` while `queued` or `claimed`.
   - `listDispatches` & `pendingDispatchesForArtifact`: Authorizes via `listArtifacts` / `requireRole` (no existence leaks, honors token entity/project narrowing); expired `claimed` leases surface as `queued`.
   - `claimDispatch`: Atomic `UPDATE ... WHERE status = 'queued' OR (status = 'claimed' AND lease_expires_at <= now)` with 10-minute default lease (`60–3600s` configurable), supporting explicit `dispatchId` or FIFO queue pop + hydrated thread list.
   - `completeDispatch`: Verifies optional `resolvedVersion` exists on the artifact and prevents other non-owner agents from stealing active leases.
   - Records `dispatch.queued`, `dispatch.claimed`, `dispatch.completed`, and `dispatch.canceled` under `AUDIT_GROUPS.comments`.
3. **MCP, CLI & Viewer UI**:
   - MCP tools `list_dispatches`, `claim_dispatch`, `complete_dispatch`; `get_artifact.pending_dispatches` and `list_comments` `dispatch_id`/`dispatch_status` nudges.
   - `ag inbox`, `ag claim`, and `ag done` in `cli/ag.mjs`.
   - Non-blocking inline disclosure forms and status/cancel badges in `src/web/comments.tsx` wired to `enqueueDispatchForm` / `cancelDispatchForm`.
