# Pages sidebar — design (approved 2026-11-20)

Replaces the viewer's **Pages** dropdown (multi-file artifacts) with a left side navigation. Mockup approved: https://claude.ai/artifact/3coFGreRruLMXRDkc1CNNx

## Why
A multi-file artifact (e.g. the built-in User guide) reads like a small docs site; a dropdown hides the structure and costs two clicks per page.

## Behaviour
- Only when a version has more than one `.md`/`.html` page (same list as today: `listPages`, entry first as "Start").
- **Open**: left sidebar (~14rem) between the toolbar and the frame. Header row "Pages · N" with a hide button on its right. Current page highlighted (`aria-current="page"`). Pages inside folders are grouped under a folder heading (full folder path), labelled by file name without extension, indented.
- **Closed**: a floating rounded button "Pages · <current label>" at the top-left of the artifact area brings it back. No Pages button in the toolbar any more.
- Default: open on wide screens (≥ 768 px), closed on narrow ones; the reader's choice is remembered in the browser (`localStorage`, best effort).
- Narrow screens: the open sidebar lies over the artifact with a dimmed backdrop; picking a page closes it.
- Unchanged: page tracking via `ag:page` (own frame, listed files only), opening a page sets the frame `src` (`pageUrl`), reset to Start on version switch (`key` = version id), Present fullscreens only the frame, Comments panel stays on the right.

## Approaches
- (a) Restyle the dropdown as a wider popover — still hidden by default. (b) Sidebar inside `ViewerBody`'s flex row, one client component owning open state + floating button. **Chosen: (b)** (approved mockup).

## Left to the builder
Exact widths/z-index, icon choice (lucide `PanelLeft*`), storage key name.
