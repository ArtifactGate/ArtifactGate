# Share dialog Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Share opens a Google-Drive-style dialog (intercepted route) with Copy link inside; visible to everyone with access.
**Spec:** `docs/specs/2026-11-20-share-dialog-design.md`

## Global Constraints
- No new dependency; reuse `shareForm`, `removeShareForm`, `revokeInviteForm`, `createGroupGrantForm`, `setGroupGrantRoleForm`, `deleteGroupGrantForm` (authorization stays in the domain).
- Routes keep `requireUser` before any slug lookup; non-members get the 404 page.
- `/share` direct loads unchanged (full page).

## Review Focus
1. Soft navigation away while the dialog is open (diff, other artifact, project link) must close it (catch-all slot).
2. Dialog data refresh after an action (revalidatePath) — the list updates without closing.
3. Read-only for non-owners: no form posts rendered; domain still refuses if forced.
4. Group/domain-sourced rows and your own row are not editable in the dialog.
5. Copy link with `?v=N` open copies the versioned URL; clipboard failure shows the existing toast.

### Task 1: shared loader + row rules
**Files:** `src/web/share-data.ts` (new), `src/web/share-page.tsx` (use it), `tests/share-data.test.ts`
**Produces:** `loadShare(ctx, actor, { type, id }) → { title, backPath, scopeNote: {projectName, projectPath} | null, members, pending, canManage, groups: GroupGrant[] | null }`; pure `memberEditable(m: {userId, source}, meId, canManage): boolean` (false for self, `group:*`, `domain`, or !canManage); `initials(name: string): string`.
- [ ] Tests: `memberEditable` cases; `initials('Dana Lee')==='DL'`, `initials('dev')==='D'`, `initials('  ')==='?'`; `loadShare` as owner → canManage true, pending listed; as viewer → canManage false, pending [] ; stranger → NotFound. RED → implement → GREEN. Commit.

### Task 2: dialog UI + intercepted routes
**Files:** `src/web/share-dialog.tsx` (server body `ShareDialogBody`), `src/web/share-dialog-client.tsx` (client: `ShareDialogFrame` (Dialog, router.back on close), `AutoRoleSelect` (submits on change; `remove` → confirm → removeShareForm), `CopyLinkButton`), `src/app/e/[entity]/a/[artifact]/layout.tsx` + `@modal/default.tsx` + `@modal/(.)share/page.tsx` + `@modal/[...rest]/page.tsx`; same four for `p/[project]`; artifact page (Share for all, drop CopyButton, pass `?v`), project page (Share for all).
- [ ] typecheck, lint, `pnpm test` green; `pnpm build` ok.
- [ ] Live check (Chrome, dev, hard reload): owner adds/changes/removes, invite link, revoke; non-owner read-only + copy; ?v copy; Escape/Done/backdrop close; navigate to Diff closes; refresh on /share shows full page; project page same.
- [ ] Commit; docs (`docs/user/using.md` sharing section, CLAUDE.md UI/sharing note, roadmap). Commit.
