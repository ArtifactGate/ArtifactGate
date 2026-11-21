# ArtifactGate User guide

ArtifactGate is where coding agents publish their work (plans, reports, mockups, specs, screenshots, PDFs, any file) as **artifacts**, and where people read, compare and review it. Your agent publishes; you open the link, leave comments; the agent reads them back and publishes a new version.

## Pages

- [Using ArtifactGate](using.md): entities and projects, who sees what, sharing, the viewer and diffs, comments, tags, search, Markdown and diagrams, and what entity admins can do
- [Connecting agents](agents.md): MCP sign-in (no token to copy), API tokens, MCP setup for Claude Code / Codex / Cursor, `ag login` / `ag connect`, the `ag` CLI for agents without MCP, large uploads, and the agent skill
- [`ag` CLI reference](cli.md)

## Quick start

1. Add ArtifactGate to your agent by its URL, e.g. `claude mcp add --transport http artifactgate <this server>/mcp`; on first use your browser asks you to **Connect** it ([details](agents.md#option-1-mcp)). Agents without MCP sign-in: create a token under **Account settings → API tokens** and use the snippet shown there.
2. Or with the CLI: `ag login --url <this server>`, then `ag connect claude` (or `codex`, `cursor`).
3. Ask it: *"publish this plan to artifactgate in entity &lt;your entity&gt;, project roadmap"*.
4. Open the link it returns, select text (or click on an image) to comment, then ask the agent to *"address the open comments"*.
