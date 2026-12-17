# Viewer watermark + re-showable public links (2026-12-17)

## 1. Watermark (who took the screenshot)

Goal: every artifact page a signed-in user views carries a faint, tiled, diagonal watermark naming that viewer, so a
screenshot or photo identifies its source. A deterrent, not DRM: it can be cropped or edited out, and nothing stops a
viewer from copying text. The docs must say so.

Decision (2026-12-17): per entity, off by default.

- [x] Setting: `entities.watermark` (integer 0/1, default 0), entity admins toggle it in entity settings through
      `updateEntitySettings` (audited as `entity.updated`). Migration `0024_watermark_public_link_url`.
- [x] `ViewerData.watermark`: `null` when off, else `{ text: "<name> · <email> · <YYYY-MM-DD HH:mm UTC>" }`, built
      server-side from the session actor (never from input).
- [x] `src/web/watermark.tsx`: absolutely positioned layer over the frame, `pointer-events: none`, `aria-hidden`,
      repeated SVG text as a CSS background (low opacity, works in light/dark), `user-select: none`. Timestamp
      refreshes every minute.
- [x] Present (fullscreen): fullscreen a wrapper `div` around iframe + watermark instead of the iframe alone, so the
      watermark stays in presentation mode. Print (`ag:print` inside the cross-origin frame) can't carry our overlay:
      when watermark is on, the bridge gets the text in the `ag:print` message and adds a print-only watermark.
- [x] Also on: diff page and the PDF/file viewer (same wrapper). Public `/pub/<token>` pages: no person exists, so no
      watermark (the page must never show people).
- [x] Tests: domain toggle (admin only, audit), ViewerData carries/omits it, e2e: watermark visible when on.
- [x] Docs: `docs/admin/` entity settings, `docs/user/` short note.

### Hardening (2026-12-17, follow-up)
- [x] Both layers styled only by inline `!important` and self-repairing (MutationObserver + 1 s check).
- [x] Second layer inside HTML/Markdown pages from the content host (`markScript`, served for signed-in viewers when
      the entity watermarks; half a tile offset; prints with the page — replaces the print-only `ag:print` copy).
- [x] e2e: delete / hide / restyle both layers in the browser → they come back.

## 2. Public link stays visible

Today the `agp_` token is stored as sha256 only and shown once. Owners want to copy it again later.

- [x] Store the token encrypted as well: `public_links.token_enc` (migration in the same `0024`), AES-256-GCM via
      `encryptSecret(appSecret, token, 'public-link')` (own HKDF purpose). Lookup keeps using `token_hash`.
Decision (2026-12-17): owners **and editors** see and copy the saved link; create/replace/remove stay owner-only.

- [x] `publicLinkState` (editor+) returns `link.url` (decrypted) and `canManage` (owner). The share dialog shows the
      URL with Copy to editors+, plus New link / Turn off for owners.
- [x] Links created before this change have no `token_enc`: the dialog says "Created before links were kept — replace it
      to get a copyable link".
- [x] Rotating `APP_SECRET` makes stored tokens undecryptable → treat like old links (no URL shown; the link itself
      keeps working via the hash).
- [x] Tests: URL returned to owners and editors, never to commenters/viewers; old row without `token_enc`; replace changes the URL.
- [x] Update the comment in `src/domain/public-links.ts` and CLAUDE.md ("shown once" → stored encrypted, owners see it).

Trade-off: a database + APP_SECRET leak now reveals live public links (today only the DB leak is harmless). Public
links are already "anyone with the link"; owners can remove them at any time.

## Verification
`pnpm typecheck && pnpm lint && pnpm test && pnpm test:pg && pnpm test:mysql`, `pnpm build && pnpm e2e`.
