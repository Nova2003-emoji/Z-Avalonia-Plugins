# browser-harness-mcp

Zero-dependency local **stdio MCP server** that gives an AI coding agent a real, headless browser — token-efficient page snapshots, clicks, typing, console capture and screenshots — with **no `npm install`**, no telemetry, and no Electron/Webview layer.

It is the "see the page, act on the page" counterpart to plain `fetch`: instead of dumping raw HTML into the context window, it returns a compact semantic snapshot with stable `@eN` refs that the model can click and type into.

---

## Engines

| Engine | Process | JS | Clicks / typing | Screenshots | Console | Use when |
| --- | --- | --- | --- | --- | --- | --- |
| `cdp` | headless Chromium / Edge / Chrome / chrome-headless-shell / Lightpanda, or a remote DevTools endpoint | ✅ | ✅ | ✅ | ✅ | You need real rendering, JS execution or evidence |
| `static` | none — a single HTTP fetch | ❌ | links only | ❌ | ❌ | Fast, cheap text reading of static pages |
| `auto` (default) | — | — | — | — | — | Try `cdp`, fall back to `static` when no browser exists |

Browser discovery order (for `cdp`):

1. `ZCODE_BROWSER_BIN` → an executable path.
2. `ZCODE_BROWSER_CDP_URL` → `http(s)://…:9222` or a `ws://…/devtools/browser/…` endpoint of a browser already running.
3. Auto-discovery: `PATH`, the Playwright browser cache, and standard install locations on Windows / Linux / macOS.

The server only speaks the small, common CDP subset (`Page`, `Runtime`, `Log`, optional `Network`, `Target`), so it works against full Chrome **and** partial implementations such as Lightpanda. Element refs, clicking and typing are plain JS evaluated through the injected page runtime.

---

## Tools

| Tool | Purpose |
| --- | --- |
| `browser_open` | Navigate to an absolute `http(s)` URL; returns engine, title, HTTP status and capabilities |
| `browser_snapshot` | Semantic snapshot: `@eN` interactive refs + compact visible-text outline (`maxChars`, default 8000) |
| `browser_act` | `click` · `type` · `press` · `eval` · `reload` against a ref from the latest snapshot |
| `browser_console` | Bounded ring buffer (100) of console errors/warnings and uncaught exceptions; `clear: true` resets it |
| `browser_screenshot` | PNG through `Page.captureScreenshot`; returns the saved path and byte size |
| `browser_close` | Terminate the spawned browser, delete the temp profile, release everything |

---

## Safety

- Only `http://` and `https://` are navigable. `file://`, `javascript:`, `data:`, `chrome://` and friends are refused.
- Every navigation is timeout-bounded and responses are size-capped.
- The browser is launched detached **per session** with a throw-away profile directory that is deleted on close and on process exit — no orphaned browser processes.
- Unsupported actions return an explicit, engine-aware capability notice instead of fake success.

---

## Usage

```jsonc
// .mcp.json (or the bundled one, installed automatically by the plugin)
{
  "mcpServers": {
    "browser-harness": {
      "command": "node",
      "args": ["${ZCODE_PLUGIN_ROOT}/server/index.mjs"]
    }
  }
}
```

Typical agent loop:

```text
browser_open  { "url": "https://example.com" }
browser_snapshot {}
browser_act   { "action": "click", "ref": "@e3" }
browser_console { "clear": true }
browser_close {}
```

---

## Development

```bash
# Full smoke suite: real stdio JSON-RPC against a loopback fixture page
node plugins/browser-harness-mcp/tests/smoke.test.mjs

# Point the cdp tests at a specific browser if auto-discovery fails
ZCODE_BROWSER_BIN=/path/to/chrome-headless-shell node plugins/browser-harness-mcp/tests/smoke.test.mjs
```

The `static` tests always run; the `cdp` tests skip automatically when no browser binary can be discovered. Run `node scripts/validate-marketplace.mjs` from the repository root to validate the plugin manifest, skill/command frontmatter and privacy rules.
