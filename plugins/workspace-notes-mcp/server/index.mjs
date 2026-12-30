#!/usr/bin/env node
/**
 * Zero-dependency stdio MCP server for per-project notes & TODO checklists.
 * Persists strictly to <projectDir>/.zcode-notes.json (never outside project root).
 */

import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { randomBytes } from "node:crypto";

const SERVER_NAME = "workspace-notes-mcp";
const SERVER_VERSION = "0.1.0";
const MAX_NOTES = 200;
const MAX_TEXT_LENGTH = 500;

function resolveProjectDir() {
  const fromEnv = process.env.ZCODE_NOTES_PROJECT_DIR;
  if (fromEnv && !fromEnv.includes("${") && existsSync(fromEnv)) {
    return resolve(fromEnv);
  }
  return resolve(process.cwd());
}

function notesFilePath() {
  return join(resolveProjectDir(), ".zcode-notes.json");
}

function loadNotes() {
  const filePath = notesFilePath();
  if (!existsSync(filePath)) {
    return [];
  }
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8"));
    return Array.isArray(parsed?.items) ? parsed.items : [];
  } catch {
    return [];
  }
}

function saveNotes(items) {
  const filePath = notesFilePath();
  const tmpPath = `${filePath}.${process.pid}.tmp`;
  const payload = JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), items }, null, 2) + "\n";
  writeFileSync(tmpPath, payload, "utf8");
  renameSync(tmpPath, filePath);
}

const TOOLS = [
  {
    name: "notes_list",
    description: "List scratchpad notes and TODO items stored in the current workspace's .zcode-notes.json.",
    inputSchema: {
      type: "object",
      properties: {
        status: {
          type: "string",
          enum: ["all", "open", "done"],
          description: "Filter by completion status (default: all).",
        },
        tag: {
          type: "string",
          description: "Optional tag filter.",
        },
      },
    },
  },
  {
    name: "notes_add",
    description: "Add a new note or TODO item to the current workspace's .zcode-notes.json.",
    inputSchema: {
      type: "object",
      required: ["text"],
      properties: {
        text: {
          type: "string",
          description: "Short note or TODO text (max 500 chars).",
        },
        tag: {
          type: "string",
          description: "Optional category tag (e.g. bug, release, followup).",
        },
      },
    },
  },
  {
    name: "notes_toggle",
    description: "Toggle or set the completion state of an existing workspace note by ID.",
    inputSchema: {
      type: "object",
      required: ["id"],
      properties: {
        id: { type: "string", description: "Note ID returned by notes_list or notes_add." },
        done: { type: "boolean", description: "Optional explicit completion state; omits to toggle." },
      },
    },
  },
  {
    name: "notes_remove",
    description: "Remove a note by ID from the current workspace's .zcode-notes.json.",
    inputSchema: {
      type: "object",
      required: ["id"],
      properties: {
        id: { type: "string", description: "Note ID to delete." },
      },
    },
  },
];

function textResult(text, isError = false) {
  return {
    content: [{ type: "text", text }],
    ...(isError ? { isError: true } : {}),
  };
}

function handleToolCall(name, args = {}) {
  if (name === "notes_list") {
    const status = typeof args.status === "string" ? args.status : "all";
    const tag = typeof args.tag === "string" ? args.tag.trim().toLowerCase() : "";
    let items = loadNotes();
    if (status === "open") items = items.filter((n) => !n.done);
    if (status === "done") items = items.filter((n) => Boolean(n.done));
    if (tag) items = items.filter((n) => (n.tag ?? "").toLowerCase() === tag);

    if (items.length === 0) {
      return textResult("No workspace notes match the current filter.");
    }
    const lines = items.map((n) => {
      const box = n.done ? "[x]" : "[ ]";
      const tagPart = n.tag ? ` (#${n.tag})` : "";
      return `${box} ${n.id}: ${n.text}${tagPart}`;
    });
    return textResult(lines.join("\n"));
  }

  if (name === "notes_add") {
    const rawText = typeof args.text === "string" ? args.text.trim() : "";
    if (!rawText) {
      return textResult("Parameter 'text' must be a non-empty string.", true);
    }
    const text = rawText.slice(0, MAX_TEXT_LENGTH);
    const tag = typeof args.tag === "string" ? args.tag.trim().slice(0, 32) : "";
    const items = loadNotes();
    if (items.length >= MAX_NOTES) {
      return textResult(`Workspace note limit (${MAX_NOTES}) reached. Remove old notes first.`, true);
    }
    const item = {
      id: randomBytes(4).toString("hex"),
      text,
      tag: tag || undefined,
      done: false,
      createdAt: new Date().toISOString(),
    };
    items.push(item);
    saveNotes(items);
    return textResult(`Added note ${item.id}: ${item.text}`);
  }

  if (name === "notes_toggle") {
    const id = typeof args.id === "string" ? args.id.trim() : "";
    const items = loadNotes();
    const target = items.find((n) => n.id === id);
    if (!target) {
      return textResult(`Note '${id}' not found.`, true);
    }
    target.done = typeof args.done === "boolean" ? args.done : !target.done;
    target.updatedAt = new Date().toISOString();
    saveNotes(items);
    return textResult(`Updated note ${target.id} -> ${target.done ? "done" : "open"}: ${target.text}`);
  }

  if (name === "notes_remove") {
    const id = typeof args.id === "string" ? args.id.trim() : "";
    const items = loadNotes();
    const next = items.filter((n) => n.id !== id);
    if (next.length === items.length) {
      return textResult(`Note '${id}' not found.`, true);
    }
    saveNotes(next);
    return textResult(`Removed note ${id}.`);
  }

  return textResult(`Unknown tool: ${name}`, true);
}

function send(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;

  let req;
  try {
    req = JSON.parse(trimmed);
  } catch {
    return;
  }

  // Notifications have no id and expect no response.
  if (req.id === undefined || req.id === null) {
    return;
  }

  try {
    if (req.method === "initialize") {
      send({
        jsonrpc: "2.0",
        id: req.id,
        result: {
          protocolVersion: "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
        },
      });
      return;
    }

    if (req.method === "ping") {
      send({ jsonrpc: "2.0", id: req.id, result: {} });
      return;
    }

    if (req.method === "tools/list") {
      send({ jsonrpc: "2.0", id: req.id, result: { tools: TOOLS } });
      return;
    }

    if (req.method === "tools/call") {
      const toolName = req.params?.name;
      const toolArgs = req.params?.arguments ?? {};
      send({
        jsonrpc: "2.0",
        id: req.id,
        result: handleToolCall(toolName, toolArgs),
      });
      return;
    }

    send({
      jsonrpc: "2.0",
      id: req.id,
      error: { code: -32601, message: `Method not found: ${req.method}` },
    });
  } catch (err) {
    send({
      jsonrpc: "2.0",
      id: req.id,
      error: { code: -32603, message: err instanceof Error ? err.message : String(err) },
    });
  }
});
