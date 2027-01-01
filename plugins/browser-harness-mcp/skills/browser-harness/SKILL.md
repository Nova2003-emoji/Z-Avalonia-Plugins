---
name: browser-harness
description: Drive a headless browser through the browser-harness MCP tools (browser_open, browser_snapshot, browser_act, browser_console, browser_screenshot, browser_close) to inspect, interact with, debug, or screenshot web pages.
---

# Browser Harness Workflow

Use the `browser-harness` MCP tools when the user asks you to look at a live web page, reproduce a UI behaviour, capture a screenshot, or read console errors — anything that plain HTTP fetching cannot answer.

## Core loop

1. `browser_open` with an absolute `http://` / `https://` URL. Leave `engine` as `auto` unless the user asked otherwise.
2. `browser_snapshot` and read the `@eN` refs. Refs are stable only for the current snapshot — call it again after any navigation.
3. `browser_act` with `action: "click" | "type" | "press" | "eval" | "reload"` using a ref from the latest snapshot.
4. `browser_console` after interactions to surface errors and uncaught exceptions (pass `clear: true` to reset).
5. `browser_close` when finished, and always before opening a different site you no longer need.

## Engine choice

- `cdp` launches a real Chromium/Edge/chrome-headless-shell/Lightpanda over the DevTools protocol: JS runs, clicks and typing work, screenshots work. Set `ZCODE_BROWSER_BIN` to pick the binary or `ZCODE_BROWSER_CDP_URL` to attach to a browser that is already running.
- `static` performs a single HTTP fetch with no browser process at all. It returns refs and readable text, can follow links, and rejects non-HTML responses.
- `auto` tries `cdp` and degrades to `static` when no browser is available.

## Rules

- Only `http`/`https` URLs are navigable; `file://`, `javascript:`, `data:` and `chrome://` are refused on purpose.
- Prefer `browser_snapshot` over `browser_act` with `eval` for reading page state — snapshots are far more token-efficient.
- If a tool reports the `static` engine cannot perform an action, re-open the page with `engine: "cdp"` rather than working around it.
- Never paste secrets from page console output into replies; redact tokens first.
