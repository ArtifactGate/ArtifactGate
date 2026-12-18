# Using ArtifactGate

## How things are organised

- **Entity**: an organisation or team (`/e/<entity>`). Only instance admins create entities.
- **Project**: a group of artifacts inside an entity (`/e/<entity>/p/<project>`). Any entity member can create one and becomes its owner.
- **Folder**: inside a project, to sort its artifacts (`/e/<entity>/f/<folder>`). Folders go two levels deep: a folder can hold subfolders, a subfolder can't. Editors of a project (or of a folder) create them with **New folder** / **New subfolder** and own the folders they create. See [Folders](#folders).
- **Artifact**: one HTML or Markdown document, possibly with extra files, or a single **file** of any type (image, PDF, audio, video, data, archive) (`/e/<entity>/a/<artifact>`). It lives in a project (at its root or in a folder) or directly in the entity. Every publish adds an immutable **version**.

Artifact and folder links don't include the project or the folders above, so moving an artifact never breaks its link.

Project owners use **Manage** on the project page to **rename** it (its link stays the same) or **archive** it. An archived project leaves the entity list (tick **archived** there to see it), and takes no new artifacts or versions until it's unarchived; everything in it stays readable, downloadable and commentable.

## Who sees what

| Who | Sees |
|---|---|
| Instance admin | Everything; manages entities, users, sign-in providers, audit log. |
| Entity admin | Everything in their entity (acts as owner); manages members, tags, linked domains, entity activity log. |
| Entity member | Only projects and artifacts shared with them; can create projects and artifacts. |
| External collaborator | Only what's shared with them, under **Library → Shared with me**. Can't create anything in that entity. |

Roles on a project, folder or artifact: **viewer** (read), **commenter** (+ comment), **editor** (+ publish versions, tags), **owner** (+ share, delete). Something you can't see looks exactly like something that doesn't exist.

## Folders

A folder is shared like a project: **Share** on the folder page. A role on a folder reaches its subfolders and every artifact in them; people with access to the project already have access to all its folders. Someone's role on an artifact is the highest of their roles on its project, its folders and the artifact itself. Sharing a folder never takes access away from anyone.

People shared on a folder (but not on its project) see only that folder: it shows on the entity page next to the projects, and the project, the folders above it and their other content stay hidden from them. They see the folder's subfolders and artifacts, and can publish into it if they're editors.

**Moving** an artifact (**Manage → Move to** in the viewer, or an agent's `move_artifact`) changes who can see it: the people of the place it lands in get access, the people of the place it leaves lose theirs (its own sharing stays). So a move needs owner on the artifact and on the folder or project it leaves, and editor on where it lands. The list only offers places you may move it to.

**Manage** on the folder page renames it (editors; the link stays) or deletes it (owners). Deleting a folder deletes its subfolders and artifacts with it; for 30 days its owners can restore everything at once from **Recently deleted** on the entity page. An artifact deleted with its folder comes back with the folder, not on its own. An archived project takes no new folders.

## Sharing

On a project, folder or artifact, **Share** opens a sharing dialog over the page. Everyone with access can open it to see who has access and **Copy link**; owners also add people by email, change a role from the dropdown next to each person (it saves right away; **Remove access** is at the bottom of that dropdown), and revoke pending invites. Someone without an account gets an invite (link shown to copy; also emailed if mail is set up). If your instance admin has connected Google Workspace, you can also give a Google group access there. Opening the `/share` address directly (or reloading while the dialog is open) shows the same as a full page, which also shows group sync errors.

An artifact inside a project can also be shared on its own: owners of the artifact or the project use **Share** on the artifact. Someone's role on it is the higher of their project role and their artifact role. People who only have the artifact share see just that artifact — the project, its name and its other artifacts stay hidden from them; for them it appears under **Library → Shared with me** like an artifact with no project. Moving an artifact keeps its own sharing; taking it out of a project needs owner on that project.

**Public links** (only if an entity admin allows them in the entity's settings): an artifact's owner can create one under **Public link** in its Share dialog. Anyone with that link sees the artifact's title and its latest version, without signing in — no comments, no older versions, no names of the entity, project or people. The link stays in the Share dialog with a **Copy** button for the artifact's owners and editors (only owners create, replace or turn it off; links made before this was added can't be shown again, so create a new one to get a copyable link). **New link** replaces it, and the old one stops working. **Turn off** stops it at once, and so does deleting the artifact or the entity admin turning public links off (which deletes every public link in the entity). Public pages are never indexed by search engines.

## Files

A file artifact is one file of any type. The viewer shows it the way your browser can:

- **Images, audio, video**: shown in the viewer (dark backdrop for images and video, a player for sound).
- **PDF**: your browser's own PDF viewer.
- **Text** (`.txt`, `.csv`, `.json`, `.yaml`, `.xml`): shown as plain text. `.html`, `.md` and `.svg` files show as pages.
- **Anything else** (archives, binaries, office documents): a card with the file's name, type and size and a **Download** button.

New versions can replace the file, even with another type. Diffs of non-text files show the size and a short hash; comments work on the whole file. Agents publish files with `kind: "file"`; `ag publish report.pdf …` does it for any single file that isn't a page.

## Markdown artifacts

An artifact can hold several pages: publish a folder of `.md` (or `.html`) files with an `index.md` (or `index.html`) as the start page. The viewer then shows them in a **Pages** sidebar on the left (Start first, files in folders grouped under the folder name), labelled with each page's first heading (`#` in Markdown, `<h1>` in HTML; the file name if it has none), and keeps track as you follow links between them. The address follows the open page (`?page=guide/install.md`), so a copied link opens that page. Hide it with the button next to “Pages”; a floating **Pages** button at the top-left brings it back, and your browser remembers the choice. On a phone it opens over the page.

Markdown renders GitHub-style (headings, lists, tables, code). Raw HTML in Markdown is shown as text. A fenced block marked `mermaid` becomes a diagram:

````md
```mermaid
graph TD
  A[Draft] --> B{Review}
  B -->|approved| C[Done]
```
````

Mermaid is served by ArtifactGate itself (no outside requests) and follows the OS light/dark setting. Diffs and search see the diagram's source text.

## Linking artifacts

Artifacts in the same project can link to each other by their short name (the last part of the artifact's link, e.g. `q4-plan` in `/e/acme/a/q4-plan`):

```md
Read the [Q4 plan](q4-plan.md) first.
```

`q4-plan`, `q4-plan.md` and `q4-plan.html` all work, in Markdown and HTML artifacts. Clicking opens that artifact in the viewer (Back returns). Links to an artifact's own files work as usual. File names are stored in lower case (`Img/Logo.PNG` becomes `img/logo.png`, and a single-file artifact's download name too), so links work whatever their case, and two files whose names differ only in case can't be sent together. Only artifacts in the same project are found; a link to anything else shows "No artifact … in this project". A `#section` part is ignored, and Cmd/Ctrl-click (new tab) doesn't work for these links.

## Viewer

- Artifacts render in a sandboxed frame from a separate domain. **Comments** and **Present** (fullscreen) float at the artifact's top-right corner. The toolbar is one line: where the artifact lives, its title and (on very wide screens) its tags on the left; the version switcher, **Diff**, **Activity**, **Views**, **Tags**, **Print**, **Share** and **Manage** on the right (below very wide screens, Diff, Activity, Views and Print show as icons; hover for the name). Hover the title for the version's note. The toolbar starts collapsed (title and **Show toolbar**); the arrow at its right end hides it again, and your choice is remembered in this browser. An open toolbar tucks away while you scroll down in the artifact and comes back at the top.
- A page can load its own data files with a relative `fetch('data.json')` (any non-HTML file of the artifact), so a daily report can keep its numbers in one file and update only that file (`ag update <id> data.json --partial`).
- **Agents at work**: when an agent (anything signed in with an API token, e.g. Claude Code through MCP or `ag`) reads, comments on or publishes the artifact, its avatar appears at the frame's bottom-right for 15 minutes. Click it to see which agent (the token's name), for whom, and what it was doing. It updates with the page's live refresh.
- **Views** (editors and owners): how often the artifact was opened in the last 30 days — totals, a bar per day, who opened it (with the version they last saw), and public-link visits (counted together; visitors aren't identified). A view is one opening of the artifact; pages clicked inside it don't add more. No IP addresses are kept, and counts are deleted after the audit retention period (`AUDIT_RETENTION_DAYS`).
- Saving a version as files: a file the browser can't show has its own **Download** card; for the rest, `ag get` (one version) or `ag export` (the whole history as a git repository).
- **Make current** (editors, on an older version) publishes that version's content as a new latest version, "Restored from vN". Nothing is deleted.
- **Activity** lists what happened to the artifact, newest first: versions published or restored (with a robot mark when an agent published through a token), comments, replies and resolved threads. Everyone who can view the artifact sees it.
- **Diff** compares any two versions. Files moved without changes show as renamed; images and other binary files show their size and a short hash. Side by side is the default; the diff is formatted first (HTML/CSS/JS/JSON) so changes show clearly. `?view=unified` and `?raw=1` switch.
- **Delete** moves an artifact to the entity page's deleted list for 30 days, where it can be restored. Artifacts can be moved in and out of projects.

## Comments

Anyone with commenter access or above can comment in the viewer's Comments panel. Select text inside the artifact to pin a comment to it; clicking a pinned quote highlights it again. On an image artifact, click to drop a point or drag to mark a region instead: open threads show as numbered pins on the image, and clicking a thread's pin label highlights it. Threads carry forward to later versions (marked "on v1") and say when the quoted text no longer exists. Bodies are Markdown (no raw HTML or images). Threads can be resolved and reopened; **Resolve all** (in the panel, with two or more open threads) closes every open thread at once.

An unsent comment or reply is kept in your browser: reload the page (or come back within two weeks) and it's still there; it's cleared once posted or when you sign out. While the page is open, new comments from others appear by themselves within about 20 seconds (not while you're typing). A new version isn't swapped in under you: a **vN is available · Show** button appears instead. After 30 minutes without using the page it stops checking until you're back.

Use **Send to agent** on an open thread (or **Send open to agent** above the list) to add feedback—with an optional note—to the agent dispatch queue. Pending items show a **Queued for agent** or **Claimed by agent** badge and can be canceled before completion. Agents pick them up from the queue ([Connecting agents](agents.md#review-loop)).

## Tags

Projects and artifacts can carry tags. Tags belong to an entity, and matching ignores case. Editors set tags on the project page or in the viewer; entity members can create new tags by typing them, outside collaborators can only reuse existing ones. Entity admins rename, merge and delete tags in **Entity settings**.

The entity page filters by tags (all or any), searches titles and artifact content (title matches first), sorts, and can include artifacts inside matching projects. **Show open comments** keeps only items with unresolved comment threads (a project counts its artifacts), and **Sort → latest comment** puts the most recently discussed first; rows show the open-thread count. Filters live in the URL, so a view can be shared.

## Search

Press `⌘K` (or `Ctrl+K`), or click **Search…** in the top bar, to search every entity, project and artifact you can see, by title and content. Title matches rank ahead of content matches. Agents use the `search` tool ([Connecting agents](agents.md#tools)).

## Library

**Library** lists what you created and what's been shared with you from other entities.

## If you're an entity admin

Entity admins act as owner on everything in their entity. **Entity settings** (`/e/<entity>/settings`) has:

- **Members:** add people by email (invite if they have no account), change roles (member / admin), remove them. Members who came from a Google group or a linked domain are managed there, not by hand.
- **General:** allow or block sharing with people outside the entity, and allow public links (off by default; turning it off deletes every public link in the entity).
- **Watermark** (off by default): artifact pages, diffs, presentations and printouts in this entity show a faint, repeated watermark with the viewer's name, email and the current time (UTC), so a screenshot or photo shows who took it. It is drawn twice (over the artifact and inside the page itself) and redraws itself if someone deletes or hides it with the browser's developer tools, so removing it takes real effort. It still discourages leaks rather than stopping them: a determined person can defeat it, crop it out or photograph the screen, and text can still be copied. The Views page shows who opened an artifact and when. Public links carry no watermark (nobody is signed in).
- **Google groups** (when your instance admin has connected Google Workspace): make everyone in a group a member.
- **Linked domains:** shown here; only instance admins add them.
- **Service accounts:** accounts for CI, bots and shared agents that act only through API tokens, so nothing breaks when a person leaves. Create one, share projects with its address (shown with a copy button) like with a person, then create tokens for it, optionally limited to one project. Rotate a token to get a new secret with the same settings (the old one stops at once); deactivating the account revokes all its tokens. Service accounts can't sign in and can't be made admins.
- **Tags:** rename, merge and delete tags.
- **Activity:** your entity's audit log (below).

## Audit log

Every change (sign-ins, tokens, sharing, invites, publishing, comments, tags, admin actions) is recorded. Instance admins read it under **Admin → Audit log**; entity admins see their entity's events under **Entity settings → Activity**. Filter by date, person (including their API tokens), action group and entity, and export the filtered view as CSV (max 50 000 rows; the export is itself logged).

## Theme

The app follows your system's light or dark setting. To pick one yourself: account menu (top right) → **Theme** → System, Light or Dark. The choice is remembered in this browser. Artifacts in the viewer keep their own look (they follow the system setting).

## Two-factor sign-in

If you sign in with a password, you can ask for a code from your phone as well: **Account settings → Password → Set up two-factor**. Enter your password, scan the QR code with an authenticator app (Aegis, 2FAS, Google Authenticator, 1Password, …), then enter your password and the 6-digit code. Other browsers signed in to your account are signed out. Ten wrong codes in a row pause codes for 15 minutes. You get 10 **recovery codes** once: keep them somewhere safe; each works once instead of a code if you lose your phone (new ones: **Get new recovery codes**). Lost both? Ask an instance admin to remove two-factor. Signing in with Google or another provider isn't affected: that provider's own two-step settings apply.
