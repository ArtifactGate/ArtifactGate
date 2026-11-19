# Links between artifacts in a project — Design

**Date:** 2026-11-19 · **Status:** approved

## Intent
An artifact should be able to link to a sibling artifact in the same project (`[Q4 plan](q4-plan.md)`), and clicking it should open that artifact in the viewer. Today the click loads a missing file inside the sandboxed frame (404).

## Approaches
- **Picked: bridge hand-off.** The content bridge (`src/content/annotate.ts`) knows the version's file list. A plain click on a relative link that is not one of those files is cancelled and posted to the viewer (`ag:open`, path relative to the version root). The viewer asks the server to resolve it; the server matches the last path segment (minus `.md`/`.markdown`/`.html`/`.htm` and trailing `/`, lowercased) against artifact slugs in the same project through `listArtifacts` (visibility rules, NotFound for hidden = missing), and the viewer navigates to `artifactPath`. Works for HTML and Markdown, survives moves and new versions.
- Rejected: server-side rewrite of Markdown links to app URLs with `target=_blank` (new tab per click, Markdown only).

## Rules
- Same project only; artifacts without a project resolve nothing.
- Message contents are untrusted: string, ≤ 512 chars, accepted only from our own frame (`event.source`).
- Not handled: `#anchor` in the target (lands at top), modified clicks (new tab → 404 as today), links with a `target`.
- Agents: link siblings by slug (`<slug>.md` or `<slug>`); slug is in the URL returned on publish. Skill + User guide say so.

## Review fixes (2026-11-19)
- Folder links (`about/`) count as own files (their `index.html`); the content route now keeps the trailing slash, so folder URLs serve their index (they 404ed before).
- Artifact JS can post `ag:open` without a click: the viewer allows one lookup at a time plus a 1 s cooldown, and the error text is fixed (never echoes the href). Accepted: an artifact can still send its viewer to a visible sibling in the same project.
- `frameWindow()` picks the visible frame: cached hidden viewer pages keep their iframes with the same id.
