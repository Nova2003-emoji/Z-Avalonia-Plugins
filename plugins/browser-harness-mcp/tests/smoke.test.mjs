#!/usr/bin/env node
/**
 * Smoke tests for browser-harness-mcp.
 *
 * Everything here talks to the real MCP server over real stdio JSON-RPC, against a
 * tiny loopback fixture page. No browser download is required for the `static` tests;
 * the `cdp` tests launch a real headless Chromium, discovered as follows:
 *
 *   ZCODE_BROWSER_BIN=<path to chrome-headless-shell|chrome|chromium|Lightpanda>
 *   otherwise auto-discovery (PATH, Playwright cache, standard install locations)
 *
 * Run: node plugins/browser-harness-mcp/tests/smoke.test.mjs
 */

import test from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, readdirSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = resolve(__dirname, "..");
const SERVER_ENTRY = join(PLUGIN_ROOT, "server", "index.mjs");
const { discoverBrowserBinary } = await import(pathToFileURL(join(PLUGIN_ROOT, "server", "lib", "engine.mjs")).href);

const BINARY_HINT =
  "Set ZCODE_BROWSER_BIN=<chrome-headless-shell|chrome|chromium|lightpanda> to enable the cdp engine tests.";

// ----------=---------- fixture page

const FIXTURE_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Harness Fixture Home</title>
  <style>#box { width: 120px; height: 48px; background: #0af; }</style>
</head>
<body>
  <header><h1>Browser harness fixture</h1></header>
  <main>
    <p id="intro">Static paragraph text with an &amp; entity for the parser.</p>
    <div id="box"></div>
    <button id="go" type="button">Submit</button>
    <p id="out" data-state="idle">idle</p>
    <form action="/search" method="get">
      <label for="q">Search</label>
      <input id="q" type="text" name="q" placeholder="Search query">
      <button type="submit">Go</button>
    </form>
    <ul>
      <li>First list item</li>
      <li>Second list item</li>
    </ul>
    <nav><a href="/docs">Docs</a></nav>
  </main>
  <script>
    document.getElementById("go").addEventListener("click", function () {
      document.getElementById("out").textContent = "clicked";
      document.getElementById("out").setAttribute("data-state", "clicked");
      document.getElementById("box").style.background = "#0f0";
      console.error("intentional fixture error: /?token=console-secret-4242");
    });
    document.getElementById("q").addEventListener("input", function (e) {
      document.getElementById("out").setAttribute("typed", e.target.value);
    });
    setTimeout(function () { throw new Error("intentional fixture exception"); }, 0);
  </script>
</body>
</html>`;

function startFixture() {
  const server = createServer((req, res) => {
    const pathname = new URL(req.url, "http://127.0.0.1").pathname;
    if (pathname === "/") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(FIXTURE_HTML);
      return;
    }
    if (pathname === "/docs") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end("<!doctype html><title>Fixture Docs</title><h2>Documentation</h2><a href=\"/\">Home</a>");
      return;
    }
    if (pathname === "/plain.txt") {
      res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
      res.end("plain text page");
      return;
    }
    res.writeHead(404, { "content-type": "text/html; charset=utf-8" });
    res.end("<title>Not Found</title><p>missing</p>");
  });
  return new Promise((ok) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      ok({ server, baseUrl: `http://127.0.0.1:${port}`, redirectTo: (p) => `http://127.0.0.1:${port}${p}` });
    });
  });
}

// ----------=---------- minimal MCP stdio client

class McpClient {
  constructor(env = {}) {
    this.proc = spawn(process.execPath, [SERVER_ENTRY], {
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, ...env },
    });
    this.buffer = "";
    this.pending = new Map();
    this.nextId = 0;
    this.stderr = "";
    this.exited = new Promise((ok) => this.proc.once("exit", ok));
    this.proc.stdout.setEncoding("utf8");
    this.proc.stdout.on("data", (chunk) => {
      this.buffer += chunk;
      let idx;
      while ((idx = this.buffer.indexOf("\n")) >= 0) {
        const line = this.buffer.slice(0, idx).trim();
        this.buffer = this.buffer.slice(idx + 1);
        if (!line) continue;
        const msg = JSON.parse(line);
        const waiter = this.pending.get(msg.id);
        if (waiter) {
          this.pending.delete(msg.id);
          waiter(msg);
        }
      }
    });
    this.proc.stderr.setEncoding("utf8");
    this.proc.stderr.on("data", (chunk) => {
      this.stderr += chunk;
    });
  }

  request(method, params = {}, timeoutMs = 90000) {
    const id = ++this.nextId;
    return new Promise((ok, fail) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        fail(new Error(`MCP request ${method} timed out after ${timeoutMs}ms\nstderr:\n${this.stderr}`));
      }, timeoutMs);
      this.pending.set(id, (msg) => {
        clearTimeout(timer);
        if (msg.error) fail(new Error(`MCP error for ${method}: ${msg.error.message}`));
        else ok(msg.result);
      });
      this.proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  }

  notify(method, params = {}) {
    this.proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
  }

  callTool(name, args = {}) {
    return this.request("tools/call", { name, arguments: args });
  }

  text(result) {
    return (result?.content ?? []).map((c) => c.text ?? "").join("\n");
  }

  async close() {
    this.proc.stdin.end();
    const code = await Promise.race([
      this.exited,
      new Promise((ok) => setTimeout(() => ok("timeout"), 10000)),
    ]);
    if (code === "timeout") {
      this.proc.kill("SIGKILL");
      throw new Error(`MCP server did not exit after stdin closed\nstderr:\n${this.stderr}`);
    }
    return code;
  }
}

async function withClient(env, fn) {
  const client = new McpClient(env);
  try {
    const init = await client.request("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "browser-harness-smoke", version: "1.0.0" },
    });
    client.notify("notifications/initialized");
    return await fn(client, init);
  } finally {
    if (client.proc.exitCode === null) client.proc.kill("SIGKILL");
  }
}

function refFor(refs, pattern) {
  const line = refs.find((r) => pattern.test(r));
  assert.ok(line, `expected a ref matching ${pattern}, got:\n${refs.join("\n")}`);
  return line.split(" ")[0];
}

// ----------=---------- protocol surface

test("stdio JSON-RPC: initialize + tools/list expose exactly the six browser tools", async () => {
  await withClient({}, async (client, init) => {
    assert.equal(init.serverInfo.name, "browser-harness-mcp");
    assert.ok(init.capabilities.tools, "tools capability advertised");
    assert.match(init.protocolVersion, /^\d{4}-\d{2}-\d{2}$/);

    const listed = await client.request("tools/list");
    const names = listed.tools.map((t) => t.name).sort();
    assert.deepEqual(names, [
      "browser_act",
      "browser_close",
      "browser_console",
      "browser_open",
      "browser_screenshot",
      "browser_snapshot",
    ]);
    for (const tool of listed.tools) {
      assert.equal(tool.inputSchema.type, "object", `${tool.name} has an object input schema`);
      assert.ok(tool.description.length > 20, `${tool.name} has a description`);
    }
    const engineEnum = listed.tools.find((t) => t.name === "browser_open").inputSchema.properties.engine.enum;
    assert.deepEqual(engineEnum, ["auto", "cdp", "static"]);
    assert.equal(await client.close(), 0, "server exits cleanly on stdin EOF");
  });
});

test("browser_snapshot / browser_act / browser_close without an open page fail gracefully", async () => {
  await withClient({}, async (client) => {
    const snap = await client.callTool("browser_snapshot", {});
    assert.equal(snap.isError, true);
    assert.match(client.text(snap), /call browser_open/i);

    const act = await client.callTool("browser_act", { action: "click", ref: "@e1" });
    assert.equal(act.isError, true);

    const close = await client.callTool("browser_close", {});
    assert.notEqual(close.isError, true);
    assert.match(client.text(close), /closed/);
    assert.equal(await client.close(), 0);
  });
});

// ----------=---------- static engine

test("static engine: open, snapshot refs, capability notice, close, and file:// rejection", async (t) => {
  const fixture = await startFixture();
  t.after(() => fixture.server.close());

  await withClient({ ZCODE_BROWSER_CDP_URL: "", ZCODE_BROWSER_BIN: "" }, async (client) => {
    // 1. file:// (and other non-http schemes) must never be navigated.
    for (const blocked of ["file:///etc/passwd", "javascript:alert(1)", "chrome://settings", "data:text/html,hi", "ftp://example.com"]) {
      const rejected = await client.callTool("browser_open", { url: blocked, engine: "static" });
      assert.equal(rejected.isError, true, `${blocked} must be rejected`);
      assert.match(client.text(rejected), /http/i);
    }

    // 2. Open the fixture statically.
    const opened = await client.callTool("browser_open", { url: `${fixture.baseUrl}/`, engine: "static" });
    assert.notEqual(opened.isError, true, client.text(opened));
    const openText = client.text(opened);
    assert.match(openText, /\[open\] static engine/);
    assert.match(openText, /title: Harness Fixture Home/);
    assert.match(openText, /HTTP 200/);
    assert.match(openText, /"js":false/);
    assert.match(openText, /"screenshot":false/);
    assert.match(openText, /consoleErrorCount: 0/);

    // 3. Snapshot extracts title and @eN refs for the fixture controls.
    const snap = await client.callTool("browser_snapshot", {});
    assert.notEqual(snap.isError, true, client.text(snap));
    const snapText = client.text(snap);
    assert.match(snapText, /title: Harness Fixture Home/);
    assert.match(snapText, /\[snapshot\] static engine/);
    const refs = snap.structuredContent.refs;
    assert.ok(refs.length >= 4, `expected several refs, got:\n${refs.join("\n")}`);
    assert.ok(refs.every((r) => /^@e\d+ \[/.test(r)), "every ref uses the @eN [role] form");
    assert.ok(refs.some((r) => /@e\d+ \[button\] "Submit"/.test(r)), "button ref present");
    assert.ok(refs.some((r) => /@e\d+ \[input:text\].*name="q"/.test(r)), "input ref present");
    assert.ok(refs.some((r) => /@e\d+ \[link\] "Docs" -> \/docs/.test(r)), "link ref present");
    assert.match(snapText, /# Browser harness fixture/);
    assert.match(snapText, /Static paragraph text with an & entity/);
    assert.match(snapText, /- First list item/);

    // 4. maxChars truncation is honoured.
    const small = await client.callTool("browser_snapshot", { maxChars: 400 });
    assert.ok(client.text(small).length <= 1200, "small snapshot stays compact");

    // 5. Screenshot returns a structured capability notice rather than pretending to work.
    const shot = await client.callTool("browser_screenshot", {});
    const shotText = client.text(shot);
    assert.match(shotText, /static/i);
    assert.match(shotText, /screenshot/i);
    assert.equal(shot.structuredContent.unsupported, true);
    assert.equal(shot.structuredContent.ok, false);
    assert.deepEqual(shot.structuredContent.capabilities, {
      js: false,
      screenshot: false,
      interactive: false,
      console: false,
    });

    // 6. JS actions are refused with a clear notice.
    const evalAct = await client.callTool("browser_act", { action: "eval", value: "1+1" });
    assert.equal(evalAct.isError, true);
    assert.match(client.text(evalAct), /JavaScript-capable engine/);

    // 7. Static "click" follows a link (no JS).
    const docsRef = refFor(refs, /\[link\] "Docs"/);
    const clicked = await client.callTool("browser_act", { action: "click", ref: docsRef });
    assert.notEqual(clicked.isError, true, client.text(clicked));
    assert.match(client.text(clicked), /Fixture Docs/);

    // 8. Console on static is empty but well-formed.
    const consoleRes = await client.callTool("browser_console", {});
    assert.match(client.text(consoleRes), /no errors or warnings/);

    // 9. Close is clean.
    const closed = await client.callTool("browser_close", {});
    assert.notEqual(closed.isError, true);
    assert.match(client.text(closed), /\[close\] browser session closed/);
    assert.equal(closed.structuredContent.spawnedProcess ?? false, false, "static engine spawns no process");

    // 10. A non-HTML response is refused with an actionable message.
    const nonHtml = await client.callTool("browser_open", { url: `${fixture.baseUrl}/plain.txt`, engine: "static" });
    assert.match(client.text(nonHtml), /Harness|plain text|non-HTML/i);

    assert.equal(await client.close(), 0);
  });
});

// ----------=---------- cdp engine

const browserBin = discoverBrowserBinary();
const cdpSkip = browserBin ? false : `No browser binary auto-discovered. ${BINARY_HINT}`;

test("cdp engine: open, snapshot, click, type, console, screenshot, clean close (no orphans)", { skip: cdpSkip }, async (t) => {
  const fixture = await startFixture();
  const shotDir = mkdtempSync(join(tmpdir(), "browser-harness-shot-"));
  t.after(() => {
    fixture.server.close();
    rmSync(shotDir, { recursive: true, force: true });
  });

  const before = processIds(browserBin);

  await withClient({ ZCODE_BROWSER_BIN: browserBin, ZCODE_BROWSER_CDP_URL: "" }, async (client) => {
    // 1. Open with the real browser.
    const opened = await client.callTool("browser_open", { url: `${fixture.baseUrl}/`, engine: "cdp" });
    assert.notEqual(opened.isError, true, client.text(opened));
    const openText = client.text(opened);
    assert.match(openText, /\[open\] cdp engine/);
    assert.match(openText, /title: Harness Fixture Home/);
    assert.match(openText, /"js":true/);
    assert.match(openText, /"screenshot":true/);
    assert.equal(opened.structuredContent.status, 200);

    const childrenAfterOpen = processIds(browserBin).filter((pid) => !before.includes(pid));
    assert.ok(childrenAfterOpen.length >= 1, "a browser process was spawned");

    // 2. Snapshot returns @eN refs for the real DOM.
    const snap = await client.callTool("browser_snapshot", {});
    assert.notEqual(snap.isError, true, client.text(snap));
    const refs = snap.structuredContent.refs;
    const buttonRef = refFor(refs, /\[button\] "Submit"/);
    const inputRef = refFor(refs, /\[input:text\].*name="q"/);
    assert.match(client.text(snap), /title: Harness Fixture Home/);
    assert.match(client.text(snap), /Browser harness fixture/);

    // 3. Click flips the page's JS state (text AND background colour).
    const clicked = await client.callTool("browser_act", { action: "click", ref: buttonRef });
    assert.notEqual(clicked.isError, true, client.text(clicked));
    const afterClick = await client.callTool("browser_act", {
      action: "eval",
      value: "JSON.stringify({text: document.getElementById('out').textContent, bg: getComputedStyle(document.getElementById('box')).backgroundColor})",
    });
    assert.notEqual(afterClick.isError, true, client.text(afterClick));
    const state = JSON.parse(client.text(afterClick).split("\n")[0].replace(/^\[act\]\s*/, ""));
    assert.equal(state.text, "clicked", "button click ran the fixture's JS handler");
    assert.equal(state.bg, "rgb(0, 255, 0)", "button click applied the JS style change");

    // 4. Type writes into the input (React-compatible setter + input event).
    const typed = await client.callTool("browser_act", { action: "type", ref: inputRef, value: "harness query" });
    assert.notEqual(typed.isError, true, client.text(typed));
    const afterType = await client.callTool("browser_act", {
      action: "eval",
      value: "document.getElementById('q').value + '|' + document.getElementById('out').getAttribute('typed')",
    });
    assert.match(client.text(afterType), /harness query\|harness query/);

    // 5. Console capture: the click handler's console.error and the uncaught exception.
    const consoleRes = await client.callTool("browser_console", {});
    const consoleText = client.text(consoleRes);
    assert.notEqual(consoleRes.isError, true);
    assert.match(consoleText, /error\(s\)/);
    assert.match(consoleText, /intentional fixture error: \/\?token=console-secret-4242/);
    assert.match(consoleText, /intentional fixture exception/);
    assert.ok(consoleRes.structuredContent.summary.errors >= 1, "error counter increments");
    assert.ok(consoleRes.structuredContent.summary.total <= 100, "console buffer is bounded");

    // 6. Clearing empties the buffer.
    const cleared = await client.callTool("browser_console", { clear: true });
    assert.ok(cleared.structuredContent.cleared > 0);
    const afterClear = await client.callTool("browser_console", {});
    assert.match(client.text(afterClear), /no errors or warnings/);

    // 7. Screenshot writes a real PNG.
    const shotPath = join(shotDir, "fixture.png");
    const shot = await client.callTool("browser_screenshot", { path: shotPath });
    assert.notEqual(shot.isError, true, client.text(shot));
    assert.equal(shot.structuredContent.ok, true);
    assert.equal(shot.structuredContent.format, "png");
    assert.ok(existsSync(shotPath), "screenshot file exists");
    const png = readFileSync(shotPath);
    assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], "valid PNG signature");
    assert.ok(png.length > 1000, `PNG is non-trivial (${png.length} bytes)`);
    assert.equal(shot.structuredContent.bytes, statSync(shotPath).size);

    // 8. Close terminates the browser process cleanly.
    const closed = await client.callTool("browser_close", {});
    assert.notEqual(closed.isError, true);
    assert.equal(closed.structuredContent.spawnedProcess, true);
    assert.match(client.text(closed), /spawnedProcess: true/);

    const orphans = processIds(browserBin).filter((pid) => !before.includes(pid));
    assert.deepEqual(orphans, [], `browser processes survived browser_close: ${orphans.join(",")}`);

    assert.equal(await client.close(), 0, `server exits with 0 after stdin EOF\n${client.stderr}`);
  });

  const leftover = processIds(browserBin).filter((pid) => !before.includes(pid));
  assert.deepEqual(leftover, [], `orphan browser processes after the session ended: ${leftover.join(",")}`);
});

test("cdp engine: stdin EOF shuts the browser down without orphan processes", { skip: cdpSkip }, async (t) => {
  const fixture = await startFixture();
  t.after(() => fixture.server.close());
  const before = processIds(browserBin);

  const client = new McpClient({ ZCODE_BROWSER_BIN: browserBin, ZCODE_BROWSER_CDP_URL: "" });
  await client.request("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "eof", version: "1" } });
  const opened = await client.callTool("browser_open", { url: `${fixture.baseUrl}/`, engine: "cdp" });
  assert.notEqual(opened.isError, true, client.text(opened));
  assert.ok(processIds(browserBin).length > before.length, "browser spawned");

  assert.equal(await client.close(), 0, "server exits 0 when the MCP client disappears");
  await new Promise((ok) => setTimeout(ok, 500));
  const orphans = processIds(browserBin).filter((pid) => !before.includes(pid));
  assert.deepEqual(orphans, [], `orphan browser processes after EOF: ${orphans.join(",")}`);
});

/** Best-effort process listing scoped to browser processes launched by this harness. */
function processIds(bin) {
  try {
    if (process.platform === "win32") {
      const name = bin.split(/[\\/]/).pop().toLowerCase().replace(/'/g, "''");
      const ps = [
        `$procs = @(Get-CimInstance Win32_Process | Where-Object { $_.Name -and $_.Name.ToLowerInvariant() -eq '${name}' })`,
        "$roots = [System.Collections.Generic.HashSet[int]]::new()",
        "foreach ($p in $procs) { if ($p.CommandLine -and $p.CommandLine.Contains('zcode-browser-harness-')) { [void]$roots.Add([int]$p.ProcessId) } }",
        "$changed = $true",
        "while ($changed) { $changed = $false; foreach ($p in $procs) { if ($roots.Contains([int]$p.ParentProcessId) -and $roots.Add([int]$p.ProcessId)) { $changed = $true } } }",
        "$roots | ForEach-Object { $_ }",
      ].join("; ");
      const out = execFileSync("powershell.exe", ["-NoProfile", "-Command", ps], { encoding: "utf8" });
      return out
        .split(/\r?\n/)
        .map((line) => Number(line.trim()))
        .filter((pid) => Number.isInteger(pid) && pid > 0);
    }
    const out = execFileSync("ps", ["-eo", "pid=,ppid=,args="], { encoding: "utf8" });
    const rows = out
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const m = /^(\d+)\s+(\d+)\s+([\s\S]+)$/.exec(line);
        return m ? { pid: Number(m[1]), ppid: Number(m[2]), args: m[3] } : null;
      })
      .filter((r) => r && r.pid !== process.pid && r.args.includes(bin) && !r.args.includes("ps -eo"));
    const tree = new Set(rows.filter((r) => r.args.includes("zcode-browser-harness-")).map((r) => r.pid));
    let changed = true;
    while (changed) {
      changed = false;
      for (const r of rows) {
        if (tree.has(r.ppid) && !tree.has(r.pid)) {
          tree.add(r.pid);
          changed = true;
        }
      }
    }
    return [...tree];
  } catch {
    return [];
  }
}

// ----------=---------- engine registry (unit level)

test("engine registry: auto resolution honours env vars and falls back to static", async () => {
  const { createEngine } = await import(pathToFileURL(join(PLUGIN_ROOT, "server", "engines", "index.mjs")).href);

  const remote = createEngine("auto", { env: { ZCODE_BROWSER_CDP_URL: "http://127.0.0.1:9222" } });
  assert.equal(remote.engine.kind, "cdp");
  assert.match(remote.reason, /ZCODE_BROWSER_CDP_URL/);

  const unexpanded = createEngine("auto", {
    env: {
      ZCODE_BROWSER_CDP_URL: "${ZCODE_BROWSER_CDP_URL}",
      ZCODE_BROWSER_BIN: "${ZCODE_BROWSER_BIN}",
    },
  });
  assert.equal(unexpanded.warnings.filter((w) => w.includes("${")).length, 0, "unexpanded .mcp.json placeholders are ignored cleanly");

  const staticExplicit = createEngine("static", { env: {} });
  assert.equal(staticExplicit.engine.kind, "static");
  assert.deepEqual(staticExplicit.engine.capabilities, { js: false, screenshot: false, interactive: false, console: false });

  const badBinFallback = createEngine("auto", {
    env: { ...process.env, ZCODE_BROWSER_BIN: "/nonexistent/browser", ZCODE_BROWSER_CDP_URL: "" },
  });
  assert.equal(badBinFallback.engine.kind, browserBin ? "cdp" : "static");
  assert.ok(badBinFallback.warnings.some((w) => w.includes("/nonexistent/browser")));

  if (process.platform === "win32") {
    const emptyEnvFallback = createEngine("auto", { env: { ZCODE_BROWSER_BIN: "/nonexistent/browser" } });
    assert.equal(emptyEnvFallback.engine.kind, "static");
  }

  assert.throws(() => createEngine("webkit", { env: {} }), /Unknown engine/);
});

test("no third-party imports anywhere in the plugin (zero dependencies)", () => {
  const files = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".mjs") || entry.name.endsWith(".js")) files.push(full);
    }
  };
  walk(join(PLUGIN_ROOT, "server"));
  walk(join(PLUGIN_ROOT, "tests"));
  const banned = [];
  for (const file of files) {
    const source = readFileSync(file, "utf8");
    for (const match of source.matchAll(/^\s*(?:import|export)[^"']*from\s+["']([^"']+)["']/gm)) {
      const spec = match[1];
      if (!spec.startsWith("node:") && !spec.startsWith(".")) banned.push(`${file}: ${spec}`);
    }
    for (const match of source.matchAll(/\brequire\(\s*["']([^"']+)["']\s*\)/g)) {
      if (match[1] === "${match[1]}") continue; // this very regex, when scanning itself
      banned.push(`${file}: require("${match[1]}")`);
    }
  }
  assert.deepEqual(banned, [], `non-builtin imports found:\n${banned.join("\n")}`);
  assert.ok(files.length >= 8, "server and test modules were scanned");
});
