# Google Workspace groups and linked domains

Lets entity admins and project/artifact owners give access to a Google group, and instance admins link a Workspace domain to an entity. Uses the Admin SDK **Directory API** (free on every Workspace and Cloud Identity edition).

## Setup

One time, needs a Workspace super admin:

1. Google Cloud console → enable the **Admin SDK API** in a project.
2. Create a service account; add a **JSON key**.
3. Admin console → Security → Access and data control → API controls → **Domain-wide delegation** → add the service account's client ID with scope `https://www.googleapis.com/auth/admin.directory.group.readonly`.
4. Set `GOOGLE_SERVICE_ACCOUNT_JSON` (or `GOOGLE_SERVICE_ACCOUNT_JSON_FILE`) to the key and `GOOGLE_ADMIN_SUBJECT` to an admin account the service account acts as (it needs to be able to read groups). Optional `GROUP_SYNC_INTERVAL` (minutes, default 15).
5. Restart. **Admin → Sign-in providers** shows the status.

## How it behaves

- Only people who sign in **with Google** get group or domain access, matched on their Google account. Password and other-provider accounts never do.
- A new group starts at the lowest role (entity **member**, project/artifact **viewer**); whoever manages it raises the role on the same page. Groups never make anyone an owner.
- Access is checked at each Google sign-in (nested groups included) and every sync. Someone who leaves the group loses that access at the next sync; access given directly or by invite is never touched.
- If Google can't be reached or refuses, nothing is removed: the group shows the error and keeps its last-known members.
- A member who came from a group or domain can't be removed by hand (they would come back); remove them from the group instead. Changing their role by hand makes the membership direct.

## Linked domains

Instance admins link a domain on the entity's settings page. Google Workspace users of that domain join the entity as members when they sign in. Personal Google accounts never qualify, even with a matching address. Unlinking removes members who joined through the domain; members added directly stay.

## Limits

- Group members outside your domain are only recognised as direct members of the granted group (not via nested groups).
- The sync runs inside the app: run a single replica.
- `pnpm admin group-sync` runs a sync by hand.
