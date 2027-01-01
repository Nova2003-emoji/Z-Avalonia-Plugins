/**
 * MCP tool definitions & handlers for the browser harness.
 *
 * Output is optimised for LLM consumption: short JSON headers plus compact snapshot
 * text. Errors are returned as `isError` results with actionable, engine-aware hints.
 */

import { renderConsole } from "./lib/console-buffer.mjs";
import { GuardError, clampInt, truncate } from "./lib/guard.mjs";

export const TOOLS = [
  {
    name: "browser_open",
    description:
      "Open an http(s) URL in a headless browser and return engine capabilities, title and status. " +
      "engine=auto picks a local Chromium/Edge/Chrome/Lightpanda via CDP, or falls back to a zero-process static fetch. " +
      "Only http:// and https:// URLs are allowed.",
    inputSchema: {
      type: "object",
      required: ["url"],
      properties: {
        url: { type: "string", description: "Absolute http:// or https:// URL to open." },
        engine: {
          type: "string",
          enum: ["auto", "cdp", "static"],
          description: "Browser engine: auto (default), cdp (real browser via DevTools protocol), static (HTTP fetch, no JS).",
        },
        timeoutMs: { type: "number", description: "Navigation timeout in milliseconds (default 20000)." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "browser_snapshot",
    description:
      "Token-efficient semantic snapshot of the current page: title/URL/engine, interactive elements with stable @eN refs, and a compact visible-text outline.",
    inputSchema: {
      type: "object",
      properties: {
        maxChars: { type: "number", description: "Maximum characters of visible text to return (default 8000)." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "browser_console",
    description:
      "Return captured page console errors/warnings and uncaught exceptions (bounded ring buffer of 100 entries). Set clear=true to reset after reading.",
    inputSchema: {
      type: "object",
      properties: {
        clear: { type: "boolean", description: "Clear the buffer after returning its contents (default false)." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "browser_act",
    description:
      "Act on the page: click or type into an @eN ref from browser_snapshot, press a key, evaluate a JS expression, or reload. " +
      "Click/type/press/eval need the cdp engine (static mode can only follow links).",
    inputSchema: {
      type: "object",
      required: ["action"],
      properties: {
        action: { type: "string", enum: ["click", "type", "press", "eval", "reload"] },
        ref: { type: "string", description: "Element ref such as @e3 from the latest browser_snapshot." },
        value: {
          type: "string",
          description: "Text to type, key to press (e.g. Enter), or the JS expression for eval.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "browser_screenshot",
    description:
      "Capture a PNG screenshot via CDP Page.captureScreenshot. Returns the saved file path and byte size. " +
      "Unavailable on the static engine and on Lightpanda.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Destination file path (defaults to a temp file)." },
        fullPage: { type: "boolean", description: "Capture beyond the viewport (default false)." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "browser_close",
    description:
      "Close the browser session: terminate the spawned browser process, remove the temporary profile directory, and release resources.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
];

export class ToolError extends Error {
  constructor(message, extra = {}) {
    super(message);
    this.name = "ToolError";
    this.extra = extra;
  }
}

function ok(text, structured) {
  return {
    content: [{ type: "text", text }],
    ...(structured ? { structuredContent: structured } : {}),
  };
}

function fail(message, extra) {
  return {
    content: [{ type: "text", text: `ERROR: ${message}` }],
    isError: true,
    ...(extra ? { structuredContent: { ok: false, ...extra } } : {}),
  };
}

export function renderSnapshot(result) {
  const { engine, url, title, refs, refCount, omittedRefs, text, maxChars, readyState } = result;
  const body = truncate((text ?? []).join("\n"), clampInt(maxChars, 8000, 400, 60000));
  const header = [
    `[snapshot] ${engine} engine${readyState ? ` (${readyState})` : ""}`,
    `title: ${title || "(untitled)"}`,
    `url: ${url}`,
    `refs: ${refCount ?? refs.length}${omittedRefs ? ` (+${omittedRefs} omitted)` : ""}`,
  ].join("\n");
  const refBlock = refs.length > 0 ? refs.join("\n") : "(no interactive elements found)";
  return `${header}\n\n[interactive]\n${refBlock}\n\n[text]\n${body}`;
}

function capabilityNotice(engine) {
  return engine?.capabilities
    ? `capabilities=${JSON.stringify(engine.capabilities)}`
    : "capabilities=unknown";
}

/**
 * Create the tool dispatcher bound to a session.
 * @param {import("./session.mjs").BrowserSession} session
 */
export function createToolHandlers(session) {
  const engineFor = (requested) => {
    const info = session.ensureEngine(requested ?? "auto");
    session.touch();
    return { engine: session.engine, info };
  };

  return {
    async browser_open(args = {}) {
      let engine;
      try {
        engine = engineFor(args.engine).engine;
      } catch (err) {
        return fail(err instanceof GuardError ? err.message : `browser_open failed: ${err.message}`);
      }
      try {
        const opened = await engine.open(args.url, { timeoutMs: args.timeoutMs });
        session.touch();
        const header = {
          engine: opened.engine,
          capabilities: opened.capabilities,
          url: opened.url,
          title: opened.title,
          status: opened.status,
          consoleErrorCount: opened.consoleErrorCount ?? 0,
        };
        const text = [
          `[open] ${opened.engine} engine — HTTP ${opened.status || "n/a"}`,
          `title: ${opened.title || "(untitled)"}`,
          `url: ${opened.url}`,
          `capabilities: ${capabilityNotice(engine)}`,
          `consoleErrorCount: ${header.consoleErrorCount}`,
          ...(opened.browser ? [`browser: ${opened.browser}`] : []),
          ...(opened.readyState ? [`readyState: ${opened.readyState}`] : []),
          ...(opened.note ? [`note: ${opened.note}`] : []),
          ...(opened.bytes ? [`bytes: ${opened.bytes}${opened.contentType ? ` (${opened.contentType})` : ""}`] : []),
          ...(session.engineInfo?.warnings ?? []).map((w) => `warning: ${w}`),
          "next: call browser_snapshot for @eN refs, browser_console for errors.",
        ].join("\n");
        return ok(text, header);
      } catch (err) {
        const message = err instanceof GuardError ? err.message : err?.message ?? String(err);
        const hint =
          err instanceof GuardError
            ? "browser_open only accepts http:// and https:// URLs."
            : "Check the URL, network access, and whether a browser binary exists (set ZCODE_BROWSER_BIN or use engine=\"static\").";
        return fail(`${message} — ${hint}`, {
          engine: session.engine?.kind ?? null,
          requested: args.engine ?? "auto",
          reason: session.engineInfo?.reason ?? null,
        });
      }
    },

    async browser_snapshot(args = {}) {
      const engine = session.engine;
      if (!engine) {
        return fail(
          "No page is open. Call browser_open with a URL first.",
          { engine: null },
        );
      }
      try {
        const snap = await engine.snapshot(args);
        session.touch();
        const text = renderSnapshot(snap);
        return ok(text, {
          engine: snap.engine,
          url: snap.url,
          title: snap.title,
          refCount: snap.refCount,
          omittedRefs: snap.omittedRefs,
          refs: snap.refs,
        });
      } catch (err) {
        return fail(`browser_snapshot failed: ${err.message}`);
      }
    },

    async browser_console(args = {}) {
      const engine = session.engine;
      if (!engine) {
        return fail("No page is open. Call browser_open first.", { engine: null });
      }
      try {
        const res = await engine.console({ clear: args.clear === true });
        session.touch();
        const text = [
          renderConsole(engine.kind, res.entries ?? [], res.summary ?? {}),
          res.cleared ? `(buffer cleared, ${res.cleared} entr${res.cleared === 1 ? "y" : "ies"} dropped)` : "",
        ]
          .filter(Boolean)
          .join("\n");
        return ok(text, { engine: engine.kind, ...res });
      } catch (err) {
        return fail(`browser_console failed: ${err.message}`);
      }
    },

    async browser_act(args = {}) {
      const engine = session.engine;
      if (!engine) return fail("No page is open. Call browser_open first.", { engine: null });
      const action = typeof args.action === "string" ? args.action.toLowerCase() : "";
      if (!["click", "type", "press", "eval", "reload"].includes(action)) {
        return fail(`Unknown action "${args.action}". Use click | type | press | eval | reload.`);
      }
      try {
        const res = await engine.act({ action, ref: args.ref, value: args.value });
        session.touch();
        const lines = [`[act] ${res.detail ?? action}`];
        if (res.navigation?.url) {
          lines.push(`title: ${res.navigation.title || "(untitled)"}`);
          lines.push(`url: ${res.navigation.url}`);
          lines.push(`status: ${res.navigation.status}`, "note: refs changed — call browser_snapshot again.");
        } else if (res.snapshot) {
          if (res.snapshot.url) lines.push(`url: ${res.snapshot.url}`);
          if (res.snapshot.title) lines.push(`title: ${res.snapshot.title}`);
          if (res.snapshot.active) lines.push(`focus: ${res.snapshot.active}`);
          if (res.snapshot.inputs?.length) lines.push(`inputs: ${res.snapshot.inputs.join(" | ")}`);
          if (res.snapshot.text) lines.push(`text: ${res.snapshot.text}`);
          lines.push("note: call browser_snapshot to refresh @eN refs after interactive changes.");
        }
        return ok(lines.join("\n"), { ok: true, action, engine: engine.kind });
      } catch (err) {
        const message = err?.message ?? String(err);
        let hint = "";
        if (err?.name === "UnsupportedActionError") {
          hint = ` Unsupported on this engine: ${capabilityNotice(engine)}.`;
        } else if (/ref .*not found|not in the current/i.test(message)) {
          hint = ' Call browser_snapshot again and use a fresh "@eN" ref.';
        }
        return fail(`${message}${hint}`, { ok: false, action, engine: engine.kind, capabilities: engine.capabilities });
      }
    },

    async browser_screenshot(args = {}) {
      const engine = session.engine;
      if (!engine) return fail("No page is open. Call browser_open first.", { engine: null });
      try {
        const res = await engine.screenshot({ path: args.path, fullPage: args.fullPage === true });
        session.touch();
        if (res.unsupported) {
          const text = `UNSUPPORTED: ${res.message}`;
          return {
            content: [{ type: "text", text }],
            isError: false,
            structuredContent: {
              ok: false,
              unsupported: true,
              engine: res.engine,
              capabilities: res.capabilities,
              message: res.message,
            },
          };
        }
        return ok(
          `[screenshot] ${res.bytes} bytes (${res.format}) saved to ${res.path}` +
            (res.fullPage ? " [fullPage]" : "") +
            `\nengine: ${res.engine}`,
          { ok: true, path: res.path, bytes: res.bytes, format: res.format, engine: res.engine },
        );
      } catch (err) {
        const message = err?.message ?? String(err);
        return {
          content: [{ type: "text", text: `UNSUPPORTED: ${message}` }],
          isError: err?.name !== "UnsupportedActionError",
          structuredContent: {
            ok: false,
            unsupported: err?.name === "UnsupportedActionError",
            engine: engine.kind,
            capabilities: engine.capabilities,
            message,
          },
        };
      }
    },

    async browser_close() {
      try {
        const res = await session.close("browser_close tool");
        const text = [
          "[close] browser session closed",
          `engine: ${res.engine ?? "none"}`,
          `reason: ${res.reason}`,
          `spawnedProcess: ${res.spawnedProcess ?? false}`,
        ].join("\n");
        return ok(text, res);
      } catch (err) {
        return fail(`browser_close failed: ${err.message}`);
      }
    },
  };
}
