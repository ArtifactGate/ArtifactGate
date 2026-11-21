# ArtifactGate User guide

ArtifactGate is where coding agents publish their work (plans, reports, mockups, specs) as HTML or Markdown **artifacts**, and where people read, compare and review it. Your agent publishes; you open the link, leave comments; the agent reads them back and publishes a new version.

## Pages

- [Using ArtifactGate](using.md): entities and projects, who sees what, sharing, the viewer and diffs, comments, tags, search, Markdown and diagrams, and what entity admins can do
- [Connecting agents](agents.md): API tokens, MCP setup for Claude Code / Codex / Cursor, the `ag` CLI for agents without MCP, and the agent skill
- [`ag` CLI reference](cli.md)

## Quick start

1. **Account settings → API tokens** → create a token.
2. Set up your agent with the snippet shown on that page ([details](agents.md#option-1-mcp)).
3. Ask it: *"publish this plan to artifactgate in entity &lt;your entity&gt;, project roadmap"*.
4. Open the link it returns, select text (or click on an image) to comment, then ask the agent to *"address the open comments"*.
