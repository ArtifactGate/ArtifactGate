# Share dialog — design (approved 2026-11-20)

Mockup approved: https://claude.ai/artifact/83rrQGBxoyqFrSYGb2bVfc

## Why
Share opens a separate page, which loses the reader's place in the artifact; Copy link is a second toolbar button. A Google-Drive-style dialog keeps the reader in place and puts sharing and the link in one spot.

## Behaviour
- **Share** (artifact and project pages) opens a dialog over the page. Everyone with access sees the button (option A): owners get the managing dialog, others a read-only one. The toolbar **Copy link** button and the project page's **People** button go away.
- Owner dialog: title `Share “<name>”`, the existing scope note (project members also have access); **add people** row (email + role + Share; unknown email → invite link shown as today); **People with access** rows (avatar initials, name, email, `external` / `via group` / `via domain` badges) with a role dropdown that saves on change and ends with **Remove access** (confirm first); your own row and group/domain rows are not editable here; **Pending invites** with Revoke; **Google groups** (only when configured): role dropdown saving on change, Remove in the dropdown (confirm), "+ Add a Google group" inline form. Footer: **Copy link** (→ "Link copied") left, **Done** right.
- Read-only dialog: note "Only owners can change who has access…", the people list with roles, same footer.
- Copy link copies the artifact URL (with `?v=N` when a specific version is open) / project URL.
- Opening `/…/share` directly or refreshing keeps the full share page (old links keep working); the full page stays the place for group sync errors.

## Approaches
- (a) Next intercepting route `@modal/(.)share` + parallel slot in an artifact/project layout: data loads only when opened, full page untouched. (b) Load share data on every artifact view and render a client dialog: extra queries for every reader. **Chosen: (a).**

## Builder's calls
Dialog width ~560 px, avatar colours, closing = `router.back()`, a catch-all `@modal` route so other navigations close it.
