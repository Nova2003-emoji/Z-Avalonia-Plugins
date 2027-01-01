#!/usr/bin/env node
/**
 * Zero-dependency validator & root-manifest sync tool for Z-Avalonia-Plugins.
 *
 * Usage:
 *   node scripts/validate-marketplace.mjs          # validate everything + live smoke tests
 *   node scripts/validate-marketplace.mjs --sync   # copy .claude-plugin/marketplace.json -> marketplace.json
 */

import { existsSync, readFileSync, readdirSync, statSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { tmpdir } from "node:os";

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, "..");
const canonicalPath = join(repoRoot, ".claude-plugin", "marketplace.json");
const rootMirrorPath = join(repoRoot, "marketplace.json");

const args = new Set(process.argv.slice(2));
if (args.has("--sync")) {
  const canonicalRaw = readFileSync(canonicalPath, "utf8");
  writeFileSync(rootMirrorPath, canonicalRaw, "utf8");
  console.log("[sync] Copied .claude-plugin/marketplace.json -> marketplace.json");
}

const errors = [];
const warnings = [];

function fail(msg) {
  errors.push(msg);
}

function warn(msg) {
  warnings.push(msg);
}

function readJson(filePath, label) {
  if (!existsSync(filePath)) {
    fail(`Missing ${label}: ${relative(repoRoot, filePath)}`);
    return null;
  }
  try {
    return JSON.parse(readFileSync(filePath, "utf8"));
  } catch (err) {
    fail(`Invalid JSON in ${label} (${relative(repoRoot, filePath)}): ${err.message}`);
    return null;
  }
}

function parseFrontmatter(markdown) {
  const match = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) return null;
  const fields = {};
  for (const line of match[1].split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (kv) {
      fields[kv[1].trim()] = kv[2].trim();
    }
  }
  return fields;
}

function walkFiles(dir) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === ".git" || entry.name === "node_modules") continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full));
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

// 1. Validate canonical & mirror marketplace.json
const canonicalRaw = existsSync(canonicalPath) ? readFileSync(canonicalPath, "utf8") : null;
const mirrorRaw = existsSync(rootMirrorPath) ? readFileSync(rootMirrorPath, "utf8") : null;

if (!canonicalRaw) {
  fail("Missing .claude-plugin/marketplace.json");
}
if (!mirrorRaw) {
  fail("Missing root marketplace.json mirror (run: node scripts/validate-marketplace.mjs --sync)");
} else if (canonicalRaw && canonicalRaw !== mirrorRaw) {
  fail("Root marketplace.json differs from .claude-plugin/marketplace.json (run: node scripts/validate-marketplace.mjs --sync)");
}

const catalog = readJson(canonicalPath, "canonical marketplace.json");
const ALLOWED_COMPONENTS = new Set(["skill", "command", "agent", "hook", "mcp"]);
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const KEBAB_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

if (catalog) {
  if (typeof catalog.name !== "string" || !KEBAB_RE.test(catalog.name)) {
    fail(`marketplace.name must be kebab-case, got: ${JSON.stringify(catalog.name)}`);
  }
  if (catalog.metadata?.pluginRoot) {
    fail("Do not set metadata.pluginRoot when plugin sources already start with ./plugins/ (avoids double-prefixing).");
  }
  if (!Array.isArray(catalog.plugins) || catalog.plugins.length === 0) {
    fail("marketplace.plugins must be a non-empty array");
  } else {
    const seenNames = new Set();
    for (const entry of catalog.plugins) {
      if (!entry || typeof entry !== "object") {
        fail("Plugin entry must be an object");
        continue;
      }
      const name = entry.name;
      if (typeof name !== "string" || !KEBAB_RE.test(name)) {
        fail(`Invalid plugin name: ${JSON.stringify(name)}`);
        continue;
      }
      if (seenNames.has(name)) {
        fail(`Duplicate plugin name in marketplace.json: ${name}`);
      }
      seenNames.add(name);

      if (typeof entry.version !== "string" || !SEMVER_RE.test(entry.version)) {
        fail(`${name}: invalid semver version ${JSON.stringify(entry.version)}`);
      }
      if (typeof entry.description !== "string" || entry.description.trim().length < 10) {
        fail(`${name}: description is required and should be descriptive`);
      }
      if (typeof entry.source !== "string" || !entry.source.startsWith("./plugins/")) {
        fail(`${name}: source must start with "./plugins/", got ${JSON.stringify(entry.source)}`);
        continue;
      }

      const pluginDir = resolve(repoRoot, entry.source);
      if (!pluginDir.startsWith(join(repoRoot, "plugins") + sep)) {
        fail(`${name}: source escapes plugins/ directory`);
        continue;
      }
      if (!existsSync(pluginDir) || !statSync(pluginDir).isDirectory()) {
        fail(`${name}: plugin directory not found at ${entry.source}`);
        continue;
      }

      // Check plugin manifest
      const manifestPath = join(pluginDir, ".zcode-plugin", "plugin.json");
      const manifest = readJson(manifestPath, `${name} plugin.json`);
      if (manifest) {
        if (manifest.name !== name) {
          fail(`${name}: plugin.json name (${manifest.name}) does not match marketplace entry (${name})`);
        }
        if (manifest.version !== entry.version) {
          fail(`${name}: plugin.json version (${manifest.version}) does not match marketplace entry (${entry.version})`);
        }
        if (typeof manifest.description !== "string" || manifest.description.trim().length < 5) {
          fail(`${name}: plugin.json description is missing`);
        }

        // Validate declared component directories / files
        const actualComponents = new Set();

        if (manifest.skills) {
          const skillsDir = join(pluginDir, manifest.skills);
          if (!existsSync(skillsDir)) {
            fail(`${name}: declared skills dir missing: ${manifest.skills}`);
          } else {
            const skillFiles = walkFiles(skillsDir).filter((f) => f.endsWith("SKILL.md"));
            if (skillFiles.length === 0) {
              fail(`${name}: skills dir contains no SKILL.md`);
            }
            for (const sf of skillFiles) {
              const fm = parseFrontmatter(readFileSync(sf, "utf8"));
              if (!fm || !fm.name || !fm.description) {
                fail(`${name}: ${relative(repoRoot, sf)} must have YAML frontmatter with name and description`);
              }
            }
            actualComponents.add("skill");
          }
        }

        if (manifest.commands) {
          const cmdsDir = join(pluginDir, manifest.commands);
          if (!existsSync(cmdsDir)) {
            fail(`${name}: declared commands dir missing: ${manifest.commands}`);
          } else {
            const cmdFiles = walkFiles(cmdsDir).filter((f) => f.endsWith(".md"));
            if (cmdFiles.length === 0) {
              fail(`${name}: commands dir contains no .md files`);
            }
            for (const cf of cmdFiles) {
              const fm = parseFrontmatter(readFileSync(cf, "utf8"));
              if (!fm || !fm.description) {
                fail(`${name}: ${relative(repoRoot, cf)} must have YAML frontmatter with description`);
              }
            }
            actualComponents.add("command");
          }
        }

        if (manifest.agents) {
          const agentsDir = join(pluginDir, manifest.agents);
          if (!existsSync(agentsDir)) {
            fail(`${name}: declared agents dir missing: ${manifest.agents}`);
          } else {
            const agentFiles = walkFiles(agentsDir).filter((f) => f.endsWith(".md"));
            if (agentFiles.length === 0) {
              fail(`${name}: agents dir contains no .md files`);
            }
            for (const af of agentFiles) {
              const fm = parseFrontmatter(readFileSync(af, "utf8"));
              if (!fm || !fm.name || !fm.description) {
                fail(`${name}: ${relative(repoRoot, af)} must have YAML frontmatter with name and description`);
              }
            }
            actualComponents.add("agent");
          }
        }

        if (manifest.hooks) {
          const hooksPath = join(pluginDir, manifest.hooks, "hooks.json");
          const hooksJson = readJson(hooksPath, `${name} hooks.json`);
          if (hooksJson && (!hooksJson.hooks || typeof hooksJson.hooks !== "object")) {
            fail(`${name}: hooks/hooks.json must contain a "hooks" object`);
          }
          actualComponents.add("hook");
        }

        const mcpPath = join(pluginDir, ".mcp.json");
        if (existsSync(mcpPath) || manifest.mcpServers) {
          if (existsSync(mcpPath)) {
            const mcpJson = readJson(mcpPath, `${name} .mcp.json`);
            if (mcpJson && (!mcpJson.mcpServers || typeof mcpJson.mcpServers !== "object")) {
              fail(`${name}: .mcp.json must contain an "mcpServers" object`);
            }
          }
          actualComponents.add("mcp");
        }

        // Cross-check componentTypes in catalog
        if (!Array.isArray(entry.componentTypes) || entry.componentTypes.length === 0) {
          fail(`${name}: marketplace entry must declare componentTypes`);
        } else {
          for (const ct of entry.componentTypes) {
            if (!ALLOWED_COMPONENTS.has(ct)) {
              fail(`${name}: disallowed componentType "${ct}" (no webview/ui plugins allowed here)`);
            }
          }
          for (const ac of actualComponents) {
            if (!entry.componentTypes.includes(ac)) {
              fail(`${name}: plugin provides "${ac}" but marketplace componentTypes omits it`);
            }
          }
        }
      }
    }
  }
}

// 2. Privacy & hygiene check across all repository text files
const FORBIDDEN_PATTERNS = [
  { label: "local Linux home path", re: /\/home\/[a-zA-Z0-9._-]+\// },
  { label: "local Windows user path", re: /C:\\Users\\[a-zA-Z0-9._-]+\\/i },
  { label: "private key header", re: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
];

for (const file of walkFiles(repoRoot)) {
  const rel = relative(repoRoot, file);
  // Skip validator self-regex patterns
  if (rel === "scripts/validate-marketplace.mjs" || rel === "plugins/git-hygiene-toolkit/hooks/guard-secrets.mjs") {
    continue;
  }
  const content = readFileSync(file, "utf8");
  for (const { label, re } of FORBIDDEN_PATTERNS) {
    if (re.test(content)) {
      fail(`Privacy/hygiene violation (${label}) in ${rel}`);
    }
  }
}

// 3. Live smoke test: workspace-notes-mcp stdio MCP server
const mcpScript = join(repoRoot, "plugins", "workspace-notes-mcp", "server", "index.mjs");
if (existsSync(mcpScript)) {
  const scratch = mkdtempSync(join(tmpdir(), "z-avalonia-notes-mcp-"));
  try {
    const requests = [
      { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "validator", version: "1.0.0" } } },
      { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
      { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "notes_add", arguments: { text: "Verify NativeAOT before release", tag: "release" } } },
      { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "notes_list", arguments: {} } },
    ];
    const stdinPayload = requests.map((r) => JSON.stringify(r)).join("\n") + "\n";
    const proc = spawnSync(process.execPath, [mcpScript], {
      input: stdinPayload,
      encoding: "utf8",
      env: { ...process.env, ZCODE_NOTES_PROJECT_DIR: scratch },
      timeout: 10000,
    });
    if (proc.status !== 0) {
      fail(`workspace-notes-mcp exited with code ${proc.status}: ${proc.stderr}`);
    } else {
      const responses = proc.stdout
        .trim()
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => JSON.parse(line));
      if (responses.length !== 4) {
        fail(`workspace-notes-mcp expected 4 JSON-RPC responses, got ${responses.length}`);
      } else {
        const toolNames = (responses[1]?.result?.tools ?? []).map((t) => t.name);
        for (const reqTool of ["notes_list", "notes_add", "notes_toggle", "notes_remove"]) {
          if (!toolNames.includes(reqTool)) {
            fail(`workspace-notes-mcp missing tool: ${reqTool}`);
          }
        }
        const listText = responses[3]?.result?.content?.[0]?.text ?? "";
        if (!listText.includes("Verify NativeAOT before release")) {
          fail(`workspace-notes-mcp notes_list did not return added note: ${listText}`);
        }
      }
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

// 3b. Live smoke test: browser-harness-mcp stdio MCP server (static engine, zero browser needed)
const browserMcpScript = join(repoRoot, "plugins", "browser-harness-mcp", "server", "index.mjs");
if (existsSync(browserMcpScript)) {
  const fixtureServer = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end('<!doctype html><title>Validator Page</title><h1>Hello</h1><button type="button">Run</button>');
  });
  await new Promise((ok) => fixtureServer.listen(0, "127.0.0.1", ok));
  const { port } = fixtureServer.address();
  const proc = spawn(process.execPath, [browserMcpScript], {
    stdio: ["pipe", "pipe", "pipe"],
    env: {
      ...process.env,
      ZCODE_BROWSER_BIN: "${ZCODE_BROWSER_BIN}",
      ZCODE_BROWSER_CDP_URL: "${ZCODE_BROWSER_CDP_URL}",
    },
  });
  try {
    let buf = "";
    let stderr = "";
    const pending = new Map();
    proc.stdout.setEncoding("utf8");
    proc.stdout.on("data", (chunk) => {
      buf += chunk;
      let idx;
      while ((idx = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line) continue;
        const msg = JSON.parse(line);
        const resolvePending = pending.get(msg.id);
        if (resolvePending) {
          pending.delete(msg.id);
          resolvePending(msg);
        }
      }
    });
    proc.stderr.setEncoding("utf8");
    proc.stderr.on("data", (c) => { stderr += c; });

    const sendRpc = (id, method, params = {}) =>
      new Promise((ok, bad) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          bad(new Error(`browser-harness-mcp ${method} timed out: ${stderr}`));
        }, 10000);
        pending.set(id, (msg) => {
          clearTimeout(timer);
          ok(msg);
        });
        proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      });

    await sendRpc(1, "initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "validator", version: "1.0.0" },
    });
    const listResp = await sendRpc(2, "tools/list", {});
    const toolNames = (listResp?.result?.tools ?? []).map((t) => t.name);
    for (const reqTool of ["browser_open", "browser_snapshot", "browser_console", "browser_act", "browser_screenshot", "browser_close"]) {
      if (!toolNames.includes(reqTool)) {
        fail(`browser-harness-mcp missing tool: ${reqTool}`);
      }
    }
    const openResp = await sendRpc(3, "tools/call", {
      name: "browser_open",
      arguments: { url: `http://127.0.0.1:${port}/`, engine: "static" },
    });
    const openText = openResp?.result?.content?.[0]?.text ?? "";
    if (openResp?.result?.isError || !openText.includes("Validator Page")) {
      fail(`browser-harness-mcp static open failed: ${openText}`);
    }
    const snapResp = await sendRpc(4, "tools/call", { name: "browser_snapshot", arguments: {} });
    const snapText = snapResp?.result?.content?.[0]?.text ?? "";
    if (snapResp?.result?.isError || !/@e\d+ \[button\] "Run"/.test(snapText)) {
      fail(`browser-harness-mcp static snapshot missing expected ref: ${snapText}`);
    }
    await sendRpc(5, "tools/call", { name: "browser_close", arguments: {} });

    const exitCode = await new Promise((ok) => {
      const t = setTimeout(() => ok("timeout"), 5000);
      proc.once("exit", (code) => {
        clearTimeout(t);
        ok(code);
      });
      proc.stdin.end();
    });
    if (exitCode !== 0) {
      fail(`browser-harness-mcp did not exit 0 on stdin EOF (got ${exitCode}): ${stderr}`);
    }
  } catch (err) {
    fail(`browser-harness-mcp smoke check error: ${err?.message ?? err}`);
  } finally {
    if (proc.exitCode === null) proc.kill("SIGKILL");
    fixtureServer.close();
  }
}

// 4. Live smoke test: git-hygiene-toolkit PreToolUse hook
const hookScript = join(repoRoot, "plugins", "git-hygiene-toolkit", "hooks", "guard-secrets.mjs");
if (existsSync(hookScript)) {
  const safeRes = spawnSync(process.execPath, [hookScript], {
    input: JSON.stringify({ tool_name: "Bash", tool_input: { command: "git status -sb" } }),
    encoding: "utf8",
    timeout: 5000,
  });
  if (safeRes.status !== 0) {
    fail(`guard-secrets.mjs blocked a safe git status command (exit ${safeRes.status})`);
  }

  const blockRes = spawnSync(process.execPath, [hookScript], {
    input: JSON.stringify({ tool_name: "Bash", tool_input: { command: "git push --force origin main" } }),
    encoding: "utf8",
    timeout: 5000,
  });
  if (blockRes.status === 0) {
    fail("guard-secrets.mjs failed to block 'git push --force origin main'");
  }

  const blockShortFlagRes = spawnSync(process.execPath, [hookScript], {
    input: JSON.stringify({ tool_name: "Bash", tool_input: { command: "git push -uf origin main" } }),
    encoding: "utf8",
    timeout: 5000,
  });
  if (blockShortFlagRes.status === 0) {
    fail("guard-secrets.mjs failed to block 'git push -uf origin main'");
  }
}

if (warnings.length > 0) {
  for (const w of warnings) console.warn(`[warn] ${w}`);
}

if (errors.length > 0) {
  for (const e of errors) console.error(`[FAIL] ${e}`);
  process.exit(1);
}

console.log(`[PASS] Validated ${catalog?.plugins?.length ?? 0} plugins, manifests, privacy hygiene, MCP server, and PreToolUse hook.`);
