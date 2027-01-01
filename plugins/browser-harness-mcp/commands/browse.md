---
description: Open a URL in the headless browser harness, snapshot it, and optionally interact or screenshot
---

Use the `browser-harness` MCP tools to fulfill the user's request:

- No URL given: ask for the absolute `http(s)://` URL to open, or default to the URL the user mentioned earlier in the conversation.
- Opening: call `browser_open` with `{ "url": "<the URL>" }` and report the engine, title, HTTP status and capabilities.
- "snapshot" / "summarise this page": call `browser_snapshot`, then summarise the `@eN` interactive refs and the visible-text outline.
- "click", "type into", "press": call `browser_snapshot` first if refs are stale, then `browser_act` with the matching `ref`.
- "screenshot": call `browser_screenshot` (add `fullPage: true` when the user wants the whole page) and report the saved file path.
- "any console errors": call `browser_console` and list only the errors, warnings and uncaught exceptions found.
- Always call `browser_close` once the task is complete, unless the user wants to keep the page open for follow-up steps.
