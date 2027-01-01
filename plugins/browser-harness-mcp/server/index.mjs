#!/usr/bin/env node
/**
 * browser-harness-mcp — zero-dependency stdio MCP server.
 *
 * Swappable-engine headless browser for AI coding agents:
 *   cdp    -> Chromium / Edge / Chrome / chrome-headless-shell / Lightpanda / remote CDP
 *   static -> pure HTTP fetch + HTML parsing (no JavaScript)
 *
 * Transport: newline-delimited JSON-RPC 2.0 (the framing used across this marketplace).
 * `Content-Length: N\r\n\r\n{json}` framing from older MCP/LSP clients is also accepted.
 * No third-party packages, no telemetry, no Electron/Webview.
 */

import { createInterface } from "node:readline";
import { BrowserSession } from "./session.mjs";
import { TOOLS, createToolHandlers } from "./tools.mjs";

const SERVER_NAME = "browser-harness-mcp";
const SERVER_VERSION = "0.1.0";
const PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];

const session = new BrowserSession();
const handlers = createToolHandlers(session);

let shuttingDown = false;

function send(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

function rpcResult(id, result) {
  send({ jsonrpc: "2.0", id, result });
}

function rpcError(id, code, message, data) {
  send({ jsonrpc: "2.0", id, error: { code, message, ...(data ? { data } : {}) } });
}

async function dispatch(req) {
  const { id, method, params } = req;
  const isNotification = id === undefined || id === null;

  if (method === "initialize") {
    const requested = params?.protocolVersion;
    rpcResult(id, {
      protocolVersion: PROTOCOL_VERSIONS.includes(requested) ? requested : PROTOCOL_VERSIONS[0],
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
      instructions:
        "Zero-dependency headless browser harness. Workflow: browser_open -> browser_snapshot (+ browser_console) -> " +
        "browser_act on @eN refs -> browser_screenshot only when text is not enough. " +
        "Engines: cdp (real browser: JS, clicks, screenshots) or static (HTTP-only, no JS). " +
        "Override discovery with ZCODE_BROWSER_CDP_URL or ZCODE_BROWSER_BIN. Always call browser_close when done.",
    });
    return;
  }

  if (isNotification) {
    // notifications/initialized, notifications/cancelled, etc.: nothing to answer.
    return;
  }

  if (method === "ping") {
    rpcResult(id, {});
    return;
  }

  if (method === "tools/list") {
    rpcResult(id, { tools: [...TOOLS].sort((a, b) => a.name.localeCompare(b.name)) });
    return;
  }

  if (method === "tools/call") {
    const name = params?.name;
    const args = params?.arguments ?? {};
    const tool = handlers[name];
    if (!tool) {
      rpcError(id, -32602, `Unknown tool: ${name}`);
      return;
    }
    try {
      const result = await tool(args);
      rpcResult(id, result);
    } catch (err) {
      rpcResult(id, {
        content: [{ type: "text", text: `ERROR: ${err?.message ?? String(err)}` }],
        isError: true,
      });
    }
    return;
  }

  if (method === "resources/list") {
    rpcResult(id, { resources: [] });
    return;
  }
  if (method === "prompts/list") {
    rpcResult(id, { prompts: [] });
    return;
  }

  rpcError(id, -32601, `Method not found: ${method}`);
}

function handleLine(line) {
  const trimmed = line.trim();
  if (!trimmed) return;
  let req;
  try {
    req = JSON.parse(trimmed);
  } catch {
    rpcError(null, -32700, "Parse error");
    return;
  }
  if (Array.isArray(req)) {
    for (const single of req) dispatch(single).catch(() => {});
    return;
  }
  dispatch(req).catch((err) => {
    if (req && req.id !== undefined) rpcError(req.id, -32603, err?.message ?? String(err));
  });
}

// ---------------------------------------------------------------- transport

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
let bufferedLength = 0;
let bufferedHeader = "";

rl.on("line", (line) => {
  if (bufferedLength > 0) {
    // We are inside a Content-Length framed payload.
    const chunk = `${line}\n`;
    bufferedHeader += chunk;
    bufferedLength -= Buffer.byteLength(chunk);
    if (bufferedLength <= 0) {
      const payload = bufferedHeader.trim();
      bufferedHeader = "";
      bufferedLength = 0;
      handleLine(payload);
    }
    return;
  }
  const headerMatch = /^content-length:\s*(\d+)$/i.exec(line.trim());
  if (headerMatch) {
    bufferedLength = Number(headerMatch[1]);
    bufferedHeader = "";
    return;
  }
  handleLine(line);
});

rl.on("close", () => {
  // stdin EOF: client is gone, release the browser immediately.
  shutdown("stdin closed");
});

// ---------------------------------------------------------------- lifecycle

async function shutdown(reason) {
  if (shuttingDown) return;
  shuttingDown = true;
  try {
    session.killSync(reason);
  } catch {
    /* never throw while exiting */
  }
  process.exit(0);
}

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(signal, () => {
    void shutdown(`signal ${signal}`);
  });
}
process.on("exit", () => {
  try {
    session.killSync("process-exit");
  } catch {
    /* ignore */
  }
});
process.on("uncaughtException", (err) => {
  process.stderr.write(`[browser-harness-mcp] uncaught exception: ${err?.stack ?? err}\n`);
  void shutdown("uncaughtException");
});
process.on("unhandledRejection", (err) => {
  process.stderr.write(`[browser-harness-mcp] unhandled rejection: ${err?.stack ?? err}\n`);
});

// Keep stderr clean for MCP clients, but surface fatal startup problems.
process.stdout.on("error", () => {
  void shutdown("stdout closed");
});

if (process.argv.includes("--version")) {
  process.stdout.write(`${SERVER_NAME} ${SERVER_VERSION}\n`);
  process.exit(0);
}
