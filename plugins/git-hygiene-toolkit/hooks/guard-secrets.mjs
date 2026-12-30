#!/usr/bin/env node
/**
 * PreToolUse safety guard for git-hygiene-toolkit.
 * Reads Claude/ZCode hook JSON from stdin and blocks clearly destructive
 * force-pushes to main/master or literal private keys in shell commands.
 * Exits 0 to allow; exits 2 with a stderr explanation to block.
 */

import { readFileSync } from "node:fs";

let raw = "";
try {
  raw = readFileSync(0, "utf8");
} catch {
  process.exit(0);
}

if (!raw.trim()) {
  process.exit(0);
}

let payload;
try {
  payload = JSON.parse(raw);
} catch {
  process.exit(0);
}

const command =
  typeof payload?.tool_input?.command === "string"
    ? payload.tool_input.command
    : typeof payload?.input?.command === "string"
      ? payload.input.command
      : "";

if (!command) {
  process.exit(0);
}

const BLOCK_RULES = [
  {
    reason: "Blocked force-push to protected branch (main/master/public-release). Confirm with the user before rewriting shared history.",
    pattern: /\bgit\s+push\b[^\n]*(?:--force\b|--force-with-lease\b|(?<!\S)-[a-zA-Z]*f[a-zA-Z]*\b)[^\n]*\b(?:main|master|public-release)\b/i,
  },
  {
    reason: "Blocked force-push to protected branch (main/master/public-release). Confirm with the user before rewriting shared history.",
    pattern: /\bgit\s+push\b[^\n]*\b(?:main|master|public-release)\b[^\n]*(?:--force\b|--force-with-lease\b|(?<!\S)-[a-zA-Z]*f[a-zA-Z]*\b)/i,
  },
  {
    reason: "Blocked shell command containing a literal PEM private key header.",
    pattern: /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/,
  },
];

for (const rule of BLOCK_RULES) {
  if (rule.pattern.test(command)) {
    process.stderr.write(`[git-hygiene-toolkit] ${rule.reason}\n`);
    process.exit(2);
  }
}

process.exit(0);
