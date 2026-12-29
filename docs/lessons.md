# Workflow lessons

- 2026-11-17: Owner found plaintext API token still visible after navigating away and back. Cause: Next 16 `cacheComponents` keeps pages in hidden `<Activity>` with state. Rule: any one-time secret in client state must be cleared on hide/unmount; test secrets with Back + in-app link, not just the create flow.
- 2026-11-20: User answered "1" to a two-option question where I'd recommended the second; I took the first and was corrected (wanted Native). Rule: on a bare number/ambiguous answer that contradicts my recommendation, confirm in one line before acting.

## 2026-11-23 — Too wordy
- User: replies/backlog text too long. Keep answers + written items short: one line per point, no restating context, no file-by-file lists unless asked.
