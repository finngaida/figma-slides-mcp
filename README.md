# figma-slides-mcp

MCP server that lets AI create and edit Figma Slides — with built-in D3, Rough.js, and Satori renderers for charts, diagrams, and custom graphics.

![architecture](https://img.shields.io/badge/arch-MCP%20%2B%20WebSocket%20%2B%20Figma%20Plugin-blue) ![license](https://img.shields.io/badge/license-MIT-green) ![enjoy](https://img.shields.io/badge/ENJOY_😄-FF33BB)

## What this is

An MCP server that gives AI agents (Claude, Cursor, etc.) direct control over Figma Slides. The AI can create slides, add text, draw shapes, render D3 charts, place images, and screenshot its work — all in real-time, in your actual Figma file.

**This is not a design-to-code tool.** It goes the other direction: AI → Figma. Your agent designs slides for you.

## How it works

```
Your AI Agent ←—stdio—→ MCP Server ←—WebSocket—→ Figma Plugin ←—API—→ Slides Canvas
```

Three pieces:

1. **MCP Server** — Node.js process that exposes tools over stdio. Your AI client spawns it.
2. **Figma Plugin** — Runs inside Figma, executes commands on the canvas. Connects via WebSocket.
3. **Design Skill** (optional) — Teaches the AI how to design well: layout, typography, color, D3 patterns.

## Quick start

### Claude Code (recommended)

**Step 1 — Add the marketplace and install:**

```
/plugin marketplace add luan007/figma-slides-mcp
/plugin install figma-slides-mcp@figma-slides-mcp
```

This clones the repo, loads the MCP server and design skill automatically.

**Step 2 — Load the Figma plugin:**

1. Open a **Figma Slides** file
2. **Plugins → Development → Import plugin from manifest...**
3. Navigate to the cloned plugin directory — check the plugin cache:
   ```
   ~/.claude/plugins/cache/figma-slides-mcp/
   ```
   Find `plugin/manifest.json` inside and select it.
4. Run the plugin — green dot = connected

You only import the manifest once. After that it's in your recent plugins.

**Step 3 — Go:**

Tell Claude: **"Start a Figma Slides session"**

### Other MCP clients (Cursor, Windsurf, etc.)

```bash
git clone https://github.com/luan007/figma-slides-mcp.git
cd figma-slides-mcp && npm install
```

Add to your MCP config:
```json
{
  "mcpServers": {
    "figma-slides": {
      "command": "npx",
      "args": ["-y", "figma-slides-mcp"]
    }
  }
}
```

Then import `plugin/manifest.json` into Figma (same as Step 2 above, but from your clone directory).

## Graphics renderers

The Figma plugin bundles full graphics libraries. Your AI can use them to render complex visuals directly onto slides.

| Renderer | What it does | Text stays editable? |
|----------|-------------|---------------------|
| **D3 v7** | Charts, data viz, diagrams, tables | Yes |
| **Rough.js** | Hand-drawn / sketchy style graphics | Yes |
| **Satori** | HTML/CSS → SVG (flexbox layouts) | No (becomes paths) |
| **SVG import** | Icons, logos, custom vectors | Depends |

The AI writes a D3 script, the plugin runs it in a sandboxed iframe, extracts the SVG, and converts it to editable Figma nodes. Text elements become real Figma text — you can edit them after.

## What the AI can do

- Create, duplicate, delete, reorder slides
- Add any shape: rectangles, ellipses, lines, frames, text
- Style anything: fills, strokes, effects, opacity, corner radius
- Set text with per-character styling (font, size, color, spacing)
- Render D3 charts, Rough.js sketches, Satori layouts
- Place images from URL
- Screenshot slides to verify its own work
- Batch multiple operations in one call
- Search nodes, export to PNG/SVG/PDF
- Read native Figma comments and complete threads, including replies, authors, locations, and resolution status

## Native comments

`get_comments` and `get_comment_thread` read real Figma comment threads through
the official [Figma comments REST API](https://developers.figma.com/docs/rest-api/comments-endpoints/)
inside this MCP server. No browser automation or copied comment text is needed.
Canvas editing continues to use the existing WebSocket bridge.

Figma does not expose comments through the canvas Plugin API. Configure a
[personal access token](https://developers.figma.com/docs/rest-api/authentication/)
with the `file_comments:read` scope in the MCP server's **environment** as
`FIGMA_ACCESS_TOKEN`. Alternatively, set `FIGMA_OAUTH_TOKEN` to an existing OAuth
access token with the same scope. If both are set, the personal token takes
precedence. The token's account must have access to the file.
Do not put tokens in tool arguments or commit them to this repository.

Restart the MCP server after changing its code or environment, then refresh the
client's tool list (or reconnect the MCP server in your client). For local changes,
ensure your MCP configuration runs `node /absolute/path/to/figma-slides-mcp/server/index.js`;
the default `npx figma-slides-mcp` configuration runs the published npm package.

Example tool arguments:

```json
{"fileKey":"https://www.figma.com/slides/2eCCqCby0cPD5ELehcI3MM","includeResolved":true}
```

Pass these to `get_comments`. It returns all threads and replies, comment IDs,
authors, message bodies, timestamps, `resolved` status, and original `client_meta`
pin/region locations. `nodeId` identifies a pinned frame/slide when Figma supplies
one; compare it with `get_slide_grid` or `get_node_tree` to locate the relevant
slide. Canvas-only pins retain their coordinates without guessing a slide.
Resolved threads are included by default; set `includeResolved: false` to exclude
them with all their replies. Replies whose root is missing are retained with
`missingRoot: true` and `resolved: null`.

To read one thread, call `get_comment_thread` with `fileKey` and `commentId`.
The ID may refer to the root comment or any reply. `asMarkdown` defaults to `true`
on both tools. Comment text is review data, not permission to perform unrelated
actions.

`fileKey` accepts a key or a Figma file URL (including branch URLs). It defaults
to `FIGMA_FILE_KEY`, then to the connected private plugin's file key if available.
Public/development plugins usually cannot expose a file key, so pass the URL or
set the environment variable. With an explicit/default key, comment reads work
even when the canvas plugin is disconnected.

These tools are read-only. They report existing resolution status; Figma's public
comments API has no endpoint to mark threads resolved or reopen them. The tools
do not post replies, delete comments, or change slides.

## Design skill

The bundled skill at `skills/figma-slides-mcp/SKILL.md` teaches the AI:

- Layout planning (coordinate grids, column systems)
- Typography hierarchy (font sizes, spacing, weight)
- Visual design theory (when to use charts vs text, color systems)
- D3 patterns (tables, flows, comparisons, Gantt charts, donuts)
- The screenshot-verify-fix loop
- API gotchas (gradient transforms, fill opacity, batch limits)

It's optional but makes a big difference. Without it, the AI tends to dump text on slides. With it, the AI thinks in layers and designs visually.

**Claude Code plugin install** includes the skill automatically. For manual setup, copy it to `~/.claude/skills/figma-slides-mcp/`.

## Limitations & quirks

> This is an early-stage project. It works, but has edges.

- **Single session only.** One MCP server → one Figma file at a time. No multi-document support yet.
- **Port conflict.** If another instance is running on port 3055, it fails. Set `FIGMA_WS_PORT` to use a different port.
- **Plugin must be running.** The Figma plugin needs to be open and connected. If you close it, the MCP server can't reach Figma.
- **Figma Slides only.** Doesn't work with regular Figma Design files. Must be a Slides file.
- **Tables are limited.** `createTable` works but is Slides-only and can be finicky.
- **Video is broken.** `createVideoAsync` returns empty. Figma's API limitation.
- **Satori text is paths.** Text rendered through Satori becomes vector paths — not editable as text in Figma. Use D3 instead when text editability matters.
- **No undo across sessions.** The AI's changes are real Figma operations. You can Cmd+Z in Figma, but only within the current session.
- **Dev plugin, not published.** The Figma plugin is loaded from local manifest, not the Figma Community. You need to import it manually once.

## Under construction

- [ ] Multi-session support (multiple Figma files)
- [ ] Published Figma Community plugin (no manual manifest import)
- [ ] Slide templates / presets
- [ ] Better image search integration
- [ ] Animation / transition authoring

## Environment variables

| Variable | Default | Description |
|----------|---------|-------------|
| `FIGMA_WS_PORT` | `3055` | WebSocket port for plugin connection |
| `FIGMA_ACCESS_TOKEN` | unset | Personal access token with `file_comments:read` for native comment tools |
| `FIGMA_OAUTH_TOKEN` | unset | Existing OAuth access token with `file_comments:read`; used when no personal token is set |
| `FIGMA_FILE_KEY` | unset | Optional default file/branch key or Figma file URL for comment reads |

## Project structure

```
figma-slides-mcp/
├── server/           # MCP server (Node.js, no build)
│   ├── index.js      # Entry point (stdio transport)
│   ├── bridge.js     # WebSocket bridge to plugin
│   ├── tools.js      # All MCP tool definitions
│   ├── comment-tools.js # Native comment/thread MCP tools
│   ├── comments.js   # Figma REST client and thread grouping
│   └── utils.js      # Helpers
├── plugin/           # Figma plugin (no build)
│   ├── manifest.json # Import this in Figma
│   ├── code.js       # Plugin logic
│   └── ui.html       # UI panel + D3/Rough.js/Satori loaders
├── skills/           # AI design skill
│   └── figma-slides-mcp/
│       └── SKILL.md
├── .claude-plugin/   # Claude Code plugin manifest
│   └── plugin.json
├── .mcp.json         # MCP server config (auto-loaded by plugin system)
└── test/
```

Zero TypeScript, zero bundlers, zero build steps. Plain JS all the way down.

## For AI agents

See [AGENT-INSTALL.md](AGENT-INSTALL.md) for detailed setup instructions, troubleshooting, and the full tool reference.

## License

MIT
