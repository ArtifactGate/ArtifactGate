# Artifact Gate — UI & UX Design Guidelines

**Artifact Gate** is a generic viewer and host for HTML and Markdown artifacts. Because the service renders user- and machine-generated content of wildly varying styles, the core UI/UX philosophy is **"The Invisible Frame"**—providing powerful inspection, responsive testing, and reading tools within an ultra-clean, neutral shell that never competes with the artifact itself.

---

## 1. Design Philosophy & UX Principles

1. **Content Supremacy (The Invisible Frame):** Application chrome must be compact, monochromatic, and strictly separated from the viewport. The user's eye should immediately land on the rendered artifact.
2. **Adaptive Reading vs. Full-Bleed Canvas:**
   * **Markdown** is treated as *reading material*—rendered inside a well-proportioned, typographically refined document container.
   * **HTML** is treated as an *application or canvas*—rendered edge-to-edge (`100%` width and height of the viewport stage) with responsive breakpoint controls.
3. **Instant Context & Inspection:** Users should immediately know *what* they are looking at (`HTML` vs `Markdown`), when it expires, and be able to toggle between **Rendered View** and **Raw Source** in a single click.
4. **Zero-Chrome Embeddability:** Every view must gracefully collapse its UI chrome when embedded or viewed on small screens.

---

## 2. Color System & Theming

The Gate Shell uses a neutral **Zinc** palette with a single **Indigo** accent (the colours of `public/logo.svg`), so it never clashes with colorful HTML payloads. Both Light and Dark modes are supported. The live values are the shadcn tokens in `src/app/globals.css`.

### 2.1. Gate Shell Tokens

| Token | Light Mode | Dark Mode | Usage |
| :--- | :--- | :--- | :--- |
| `--bg-canvas` | `#FAFAFA` (Zinc 50) | `#09090B` (Zinc 950) | Page background, backdrop behind responsive viewport frames |
| `--bg-surface` | `#FFFFFF` (White) | `#18181B` (Zinc 900) | Top utility bar, cards, drawers, modals, MD paper |
| `--bg-subtle` | `#F4F4F5` (Zinc 100) | `#27272A` (Zinc 800) | Segmented controls, hover states, code blocks |
| `--border-hairline`| `#E4E4E7` (Zinc 200) | `rgba(255,255,255,0.10)` | `1px` dividers between shell and viewport |
| `--text-primary` | `#09090B` (Zinc 950) | `#FAFAFA` (Zinc 50) | Artifact titles, primary headings, active icons |
| `--text-secondary` | `#71717A` (Zinc 500) | `#A1A1AA` (Zinc 400) | Metadata labels, inactive tabs, secondary text |
| `--accent-primary` | `#4F46E5` (Indigo 600) | `#818CF8` (Indigo 400) | Primary buttons, focus rings, active state indicators, links |

Indigo is one shade darker in light mode and one lighter in dark mode so text on it (white in light, near-black in dark) keeps a `4.5:1` contrast. The logo's own indigo is `#6366F1` (Indigo 500).

### 2.2. Semantic Format Badges

Format badges provide immediate visual scent in the header and artifact lists:

Solid pills (`border-radius: 9999px`), extra-bold uppercase label in near-black `#09090B`, identical in light and dark mode:

* **HTML Artifact Badge:** background `#FB923C` (Orange 400), label `HTML`.
* **Markdown Artifact Badge:** background `#38BDF8` (Sky 400), label `MD` followed by a down arrow (`ArrowDown`, the Markdown mark).
* **Size:** `18px` tall, `10px` text, `padding: 0 8px` in lists; may scale up in the top bar.
* **TTL / Expiring Soon Warning:**
  * Text & Icon: `#D97706` (Amber 600)

---

## 3. Typography

### 3.1. Font Stack

* **UI Shell & Headings (`--font-sans` / `--font-heading`):** Self-hosted `Geist` (`var(--font-geist-sans)`), fallback `ui-sans-serif`, `system-ui`, `sans-serif`.
* **Code, Slugs, Source View & Timestamps (`--font-mono`):** Self-hosted `Geist Mono` (`var(--font-geist-mono)`), fallback `ui-monospace`, `SFMono-Regular`, `Menlo`, `monospace`, paired with `tabular-nums` on timestamps, counts, and version numbers.

### 3.2. UI Shell Type & Control Scale

All shell pages and viewer chrome share a strict 4-tier hierarchy:

* **Page / AuthCard Title (`h1`):** `20px` (`text-xl`), `font-weight: 600`, `tracking-tight`.
* **Section / Card Title & Viewer Artifact Title:** `14px` (`text-sm`), `font-weight: 600` (truncated with ellipsis in the viewer bar).
* **Body, Primary Table Cells & Controls (`Input`, `Textarea`, `SelectTrigger`, `Button`):** `14px` (`text-sm`). Standard control height is `32px` (`h-8`); compact viewer toolbar and table-row action controls use `28px` (`h-7`). On touch screens (`pointer-coarse`) controls grow to `36px` (`32px` for `xs` buttons and filter chips) and text fields use `16px` text, so iOS doesn't zoom in on focus. Controls seated on the same horizontal row always share identical height and font size.
* **Table Headers, Breadcrumbs, Secondary Sublines, Hints, Badges & Inline Code:** `12px` (`text-xs`), `text-muted-foreground` where secondary. (`10px` is reserved exclusively for the solid `HTML`/`MD` `KindBadge` pill in §2.2.)

### 3.3. Markdown Document Type Scale

Designed for optimal long-form readability:

* **Base Body:** `16px` (`1rem`), `line-height: 1.65`, max line width `70ch` (`768px` container).
* **H1:** `30px` (`1.875rem`), `font-weight: 700`, `line-height: 1.25`, bottom border `1px solid var(--border-hairline)`, `padding-bottom: 0.5rem`.
* **H2:** `24px` (`1.5rem`), `font-weight: 600`, `line-height: 1.3`, `margin-top: 2rem`.
* **H3:** `18px` (`1.125rem`), `font-weight: 600`, `line-height: 1.4`.
* **Inline Code:** `0.875em`, background `var(--bg-subtle)`, `padding: 0.2em 0.4em`, `border-radius: 4px`.

---

## 4. Layout & Spatial Architecture

The primary viewer screen occupies `100vw` by `100vh` with zero page-level scroll on the outer shell (scrolling happens strictly inside the viewport).

```
┌──────────────────────────────────────────────────────────────────────────┐
│ [Logo]  quarterly-report.md [MD]     ( Rendered | Code )   [Copy] [⬇] [☼]│ ◄── 48px Top Utility Bar
├──────────────────────────────────────────────────────────────────────────┤
│                                                                          │
│                 ┌──────────────────────────────────────┐                 │
│                 │                                      │                 │
│                 │   Artifact Viewport Stage            │                 │
│                 │   - Document Card (for Markdown)     │                 │
│                 │   - Full-bleed or Resizable (HTML)   │                 │
│                 │                                      │                 │
│                 └──────────────────────────────────────┘                 │
│                                                                          │
└──────────────────────────────────────────────────────────────────────────┘
```

### 4.1. Top Utility Bar (`height: 48px`)

Divided into three balanced zones with `padding: 0 16px` and a `1px` bottom border:

1. **Left Zone (Identity & Context):**
   * **Brand Mark:** Minimalist icon (`24x24px`), links to home/dashboard.
   * **Artifact Title:** Editable or static filename/title. Hovering reveals full title and byte size (`24.5 KB`).
   * **Format Badge:** `HTML` or `MD` pill.
   * **TTL Indicator:** Subtle clock icon with remaining time (e.g., `6d left`) if ephemeral.
2. **Center Zone (View & Viewport Controls):**
   * **Mode Segmented Control:** `Preview` (Eye icon), `Source` (Code brackets icon) and `Split` (Columns icon: preview and source side by side).
   * **Responsive Sizer (HTML Preview Only):** Quick-toggle icons for Desktop (`100%`), Tablet (`768px`), and Mobile (`375px`). When Tablet or Mobile is active, the HTML viewport centers itself on `--bg-canvas` with a subtle drop shadow and pixel dimension label.
3. **Right Zone (Actions):**
   * **Copy Button:** Split button or dropdown—primary click copies the **Share URL**; secondary option copies **Raw Content**.
   * **Download Button:** Downloads raw `.html` or `.md` file.
   * **Share Button:** Opens the sharing page (people, roles, invite links). Rendered in the accent color as the bar's primary action.
   * **Print:** Prints the artifact alone (no Gate Shell).
   * **Present:** Shows the artifact fullscreen without the Gate Shell (`Esc` exits).
   * **Theme Toggle:** Switches shell and Markdown theme between Light, Dark, and System.

### 4.2. Minimal / Zen Mode (`?minimal=1`)

When accessed with `?minimal=1` or inside an `<iframe>` smaller than `600px` wide:
* The `48px` Top Utility Bar is hidden.
* A translucent floating action pill (`bottom-right`, `12px` offset) appears on hover, offering only **Toggle Source** and **Open in Artifact Gate**.

### 4.3. Application Pages: Card Grids & Tables

* **Container:** Centered `max-w-5xl` column (`src/web/page.tsx`) with `gap-6` vertical rhythm.
* **Peer Card Grids (`SectionGrid`):** Two-column grids (`md:grid-cols-2`) use CSS `grid-rows-subgrid` across `[CardHeader, card-body]` so peer cards on the same level share identical outer height, horizontally aligned header borders, and bottom-pinned footers.
* **Phones (below `sm`):** Table rows stack (first cell on its own line, the rest wrap below, header visually hidden; `data-label` names a value that is unclear alone), so no table scrolls sideways. A `Section` with a wide header action sets `stackAction`. Floating viewer buttons and "Show toolbar" show icons only, and the open toolbar wraps.
* **Standardized Tables (`Table`):** Full-width `table-fixed` (`sm:min-w-[40rem]`), `h-10` headers (`text-xs font-medium text-muted-foreground`), and `px-(--card-spacing) py-3` cells aligned with card titles. Peer tables fix trailing column widths identically (`Library`: `auto / w-56 / w-32 / w-36`; `People & Access`: `auto / w-60 / w-28`; `Project Artifacts`: `auto / w-28 / w-36`; `API Tokens`: `auto / w-32 / w-44 / w-36 / w-36 / w-28`).

---

## 5. Artifact Rendering Specifications

### 5.1. Markdown Rendering Experience

* **Container:** Centered paper layout (`max-width: 840px`, `padding: 48px 32px` on desktop, `24px 16px` on mobile).
* **Table of Contents (Optional Auto-Rail):** If a Markdown artifact contains 3+ headings (`H2`/`H3`) and viewport width exceeds `1280px`, display a sticky, low-contrast Table of Contents on the right rail (`width: 220px`).
* **Rich Block Enhancements:**
  * **Code Blocks:** Include a top header bar showing the language label on the left and a one-click `Copy` button on the right (switches to a green checkmark `#10B981` for `1.5s` on click).
  * **Tables:** Horizontally scrollable wrapper (`overflow-x: auto`) with alternating row striping (`--bg-subtle`) and sticky headers.
  * **Mermaid Diagrams:** Rendered inside a pan-and-zoom capable card with a light/dark background switch if diagrams have hardcoded colors.
  * **Callouts / Alerts:** Support GitHub-style alerts (`[!NOTE]`, `[!WARNING]`, `[!TIP]`) with colored left borders (`4px`) and semantic icons.

### 5.2. HTML Rendering Experience

* **Default Background:** Because many HTML fragments omit a `<body>` background color and assume white, the HTML viewport defaults to `#FFFFFF` even when the Gate Shell is in Dark Mode (users can toggle "Checkerboard / Dark Canvas" in the toolbar if inspecting transparent components).
* **Loading State:** Display a subtle `2px` indeterminate progress bar along the bottom edge of the Top Utility Bar while external assets/scripts inside the HTML artifact finish loading.

### 5.3. Raw Source View (`Source` Tab)

When the user switches from `Preview` to `Source`:
* Render the raw HTML or Markdown payload in a read-only code viewer.
* Include line numbers in a muted left gutter (`48px` wide, `user-select: none`).
* Support **Word Wrap** toggle and `Cmd/Ctrl + F` search highlighting.

---

## 6. Core User Flows & Empty/Error States

### 6.1. Manual Creation / Upload Dropzone (Home View)

If Artifact Gate provides a web UI for manual ingestion:
* **Drag-and-Drop Zone:** Dashed border (`2px dashed var(--border-hairline)`), highlights in `--accent-primary` on drag-over. Accepts `.html`, `.htm`, `.md`, `.markdown` files.
* **Paste Scratchpad:** Instant editor with auto-detection (detects `<!DOCTYPE html>` or `<div` tags vs. `# Heading` syntax and switches the format badge automatically).

### 6.2. State Designs

* **404 / Expired Artifact State:**
  * Centered card (`max-width: 420px`) with a muted clock/archive illustration.
  * Clear distinction between **"Artifact Not Found"** (`404`) and **"Artifact Expired"** (`410 Gone`—shows when it expired and its original title if non-sensitive).
* **Large Payload Warning (`> 2MB` Source View):**
  * When switching to `Source` on a massive single-file HTML bundle, display a non-blocking banner: *"Large file (4.2 MB). Syntax highlighting disabled for performance."*

---

## 7. Iconography

All icons come from **Lucide** (`lucide-react`, the shadcn/ui default already installed). No other icon set, no hand-drawn SVG icons; the only custom SVG is the brand mark (`public/logo.svg`).

### 7.1. Sizing & Style

* **Shell controls:** `16px` (`size={16}`), `strokeWidth={1.5}`. Icon-only buttons get `padding: 6px` (`p-1.5`), `border-radius: 4px`, and an `aria-label` (icons never carry meaning alone).
* **Inline with text** (buttons, menus, badges): `14px`, same stroke, `gap: 6px` to the label.
* **Kind markers in lists:** the format badge (§2.2) before an artifact title and a muted `Folder` before a project, `gap: 8px`, with an `aria-label` ("HTML artifact", "Markdown artifact", "Project"). No separate "Kind" column.
* **States:** inactive `--text-secondary`; hover `--text-primary` on `--bg-subtle`; active (selected mode) `--accent-primary` on `--bg-subtle`.

### 7.2. Icon Map

| Purpose | Lucide icon |
| :--- | :--- |
| Preview mode | `Eye` |
| Source mode | `Code` |
| Split mode (preview + source) | `Columns` |
| Copy (share link / raw content) | `Copy` (switches to `Check` for `1.5s` after copying) |
| Download raw file | `Download` |
| Share | `Share2` |
| Print / Present (fullscreen) | `Printer` / `Maximize` |
| Responsive sizer | `Monitor` / `Tablet` / `Smartphone` |
| TTL / expiring | `Clock` |
| Theme toggle | `Sun` / `Moon` / `MonitorCog` (System) |
| Comments | `MessageSquare` |
| Agent feedback dispatch (send / queued / claimed) | `Send` / `Clock` / `Bot` |
| Diff between versions | `GitCompare` |
| Tags | `Tag` |
| Search / Omni-Search | `Search` |
| Manage / settings | `Settings` |
| Callouts: `[!NOTE]` / `[!TIP]` / `[!WARNING]` | `Info` / `Lightbulb` / `TriangleAlert` |
| Project in lists | `Folder` (muted) |
| HTML / Markdown artifact (before titles, replaces a "Kind" column) | Format badge pill (§2.2), not an icon; MD uses `ArrowDown` inside the pill |

---

## 8. Accessibility & Keyboard Shortcuts

* **Keyboard Navigation:**
  * `⌘K` / `Ctrl+K` — Open global Omni-Search (`src/web/omni-search.tsx`) anchored below the topbar Search button across accessible titles and artifact content, prioritizing title matches first (`↑↓` to select, `Enter` to open, `Esc` to close).
  * `c` — Copy artifact share link (shows toast notification).
  * `s` — Toggle between **Preview** and **Source** view.
  * `f` — Toggle fullscreen / Minimal Mode (`Esc` to exit).
  * `1` / `2` / `3` — Switch HTML viewport width (Desktop / Tablet / Mobile).
* **Contrast & Focus:** All shell interactive controls must maintain a minimum `4.5:1` contrast ratio and display a clear `2px` focus ring (`outline: 2px solid var(--accent-primary); outline-offset: 2px`) on keyboard navigation.