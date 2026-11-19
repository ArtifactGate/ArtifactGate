# Artifact links — plan (design: docs/specs/2026-11-19-artifact-links-design.md)
- [ ] Domain `resolveArtifactLink(ctx, actor, { artifactId, href }): Promise<string>` in `src/domain/links.ts` → app path or NotFound. Tests: `.md`/bare/`./x/`/`dir/x.html` forms, other project, loose source, no access, deleted sibling, self.
- [ ] `parseOpenMessage(data): string | null` in `src/web/selection.ts`. Tests: valid, wrong type, non-string, too long, empty.
- [ ] Bridge: `annotatorScript({ appOrigin, file, files })` click hand-off; serve.ts passes the version's file paths. Tests: files embedded + escaped; serve response contains them.
- [ ] Viewer: `resolveLinkAction(artifactId, href)` inline server action → `{ url } | { error }`; `ViewerBody` gets `openLink` prop, listens for `ag:open`, `router.push` or toast.
- [ ] Docs (User guide using.md + agents tip, SKILL.md, CLAUDE.md). Live check. Full suite, typecheck, lint, build.
