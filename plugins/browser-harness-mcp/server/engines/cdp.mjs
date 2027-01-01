/**
 * `cdp` engine — Chromium / Edge / chrome-headless-shell / Lightpanda / remote CDP.
 *
 * Deliberately uses only the minimal common CDP subset so the same code path works
 * against full Chrome, headless shell, and Lightpanda's partial implementation:
 *
 *   Page.enable, Page.navigate, Page.captureScreenshot,
 *   Runtime.enable, Runtime.evaluate, Log.enable,
 *   Network.enable (optional — only used to learn the main-frame HTTP status),
 *   Target.createTarget / Target.attachToTarget / Target.closeTarget
 *
 * Everything else (element refs, clicking, typing) is plain JS evaluated in the page
 * through `lib/page-runtime.mjs`, which keeps the wire protocol surface tiny.
 */

import { spawn, spawnSync } from "node:child_process";
import { createWriteStream, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { ConsoleBuffer } from "../lib/console-buffer.mjs";
import { UnsupportedActionError, cleanEnvValue, discoverBrowserBinary, isExecutable } from "../lib/engine.mjs";
import { GuardError, assertNavigableUrl, clampInt } from "../lib/guard.mjs";
import {
  PAGE_RUNTIME_SOURCE,
  PAGE_SCROLL_BOTTOM_SOURCE,
  PAGE_SCROLL_TOP_SOURCE,
} from "../lib/page-runtime.mjs";

const WS_ERROR = [
  "The cdp engine requires a WebSocket implementation.",
  "Node 22+ ships a global WebSocket; on Node 20 install Node 22+ or run with:",
  "node --experimental-websocket server/index.mjs",
  "Alternatively, set engine=\"static\" for HTTP-only browsing.",
].join(" ");

export const DEFAULT_LAUNCH_ARGS = [
  "--headless=new",
  "--remote-debugging-port=0",
  "--no-first-run",
  "--no-default-browser-check",
  "--disable-gpu",
  "--disable-extensions",
  "--disable-background-networking",
  "--disable-background-timer-throttling",
  "--disable-features=Translate,BackForwardCache,AcceptCHFrame",
  "--mute-audio",
  "--hide-scrollbars",
  "--window-size=1280,900",
];

const FULL_CAPABILITIES = Object.freeze({ js: true, screenshot: true, interactive: true, console: true });

/** Minimal RFC 6455 text-frame client over a TCP/TLS socket (Node 20 fallback). */
async function rawWebSocket(url) {
  const { makeTransport } = await import("../lib/ws-fallback.mjs");
  const transport = await makeTransport(url);
  return transport;
}

async function openWebSocket(url) {
  if (typeof globalThis.WebSocket === "function") {
    return new globalThis.WebSocket(url);
  }
  try {
    return await rawWebSocket(url);
  } catch (err) {
    throw new Error(`${WS_ERROR} (${err?.message ?? err})`);
  }
}

/** Tiny promise wrappers that work for both native and fallback WebSocket objects. */
function socketOpen(ws, timeoutMs) {
  return new Promise((res, rej) => {
    const timer = setTimeout(() => rej(new Error(`Timed out connecting to ${ws.url ?? "CDP socket"} after ${timeoutMs}ms`)), timeoutMs);
    const done = (err) => {
      clearTimeout(timer);
      ws.removeEventListener("open", onOpen);
      ws.removeEventListener("error", onError);
      if (err) rej(err);
      else res();
    };
    const onOpen = () => done(null);
    const onError = (e) => done(new Error(`CDP WebSocket error: ${e?.message ?? e?.error?.message ?? "connection failed"}`));
    ws.addEventListener("open", onOpen);
    ws.addEventListener("error", onError);
  });
}

function delay(ms) {
  return new Promise((r) => {
    const t = setTimeout(r, ms);
    if (typeof t.unref === "function") t.unref();
  });
}

/**
 * Chromium DevTools protocol client: id -> promise correlation, per-session callbacks
 * for console/exception events, and timeout-bounded commands.
 */
class CdpConnection {
  constructor(ws, wsUrl) {
    this.ws = ws;
    this.wsUrl = wsUrl;
    this.nextId = 0;
    this.pending = new Map();
    this.listeners = new Set();
    this.closed = false;
    ws.addEventListener("message", (ev) => this.#onMessage(ev.data));
    ws.addEventListener("close", () => this.#failAll(new Error("CDP socket closed")));
    ws.addEventListener("error", () => this.#failAll(new Error("CDP socket error")));
  }

  #onMessage(data) {
    let msg;
    try {
      msg = typeof data === "string" ? JSON.parse(data) : JSON.parse(new TextDecoder().decode(data));
    } catch {
      return;
    }
    if (msg.id !== undefined && this.pending.has(msg.id)) {
      const { resolve: ok, reject: bad, timer } = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      clearTimeout(timer);
      if (msg.error) {
        const err = new Error(`${msg.error.message ?? "CDP error"}${msg.error.code ? ` (code ${msg.error.code})` : ""}`);
        err.cdpCode = msg.error.code;
        bad(err);
      } else {
        ok(msg.result ?? {});
      }
      return;
    }
    if (msg.method) {
      for (const listener of this.listeners) {
        try {
          listener(msg);
        } catch {
          /* listeners must never break the socket reader */
        }
      }
    }
  }

  #failAll(err) {
    this.closed = true;
    for (const { reject, timer } of this.pending.values()) {
      clearTimeout(timer);
      reject(err);
    }
    this.pending.clear();
  }

  onEvent(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  send(method, params = {}, sessionId, timeoutMs = 15000) {
    if (this.closed) return Promise.reject(new Error("CDP connection is closed"));
    const id = ++this.nextId;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise((ok, bad) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        bad(new Error(`CDP command ${method} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      if (typeof timer.unref === "function") timer.unref();
      this.pending.set(id, { resolve: ok, reject: bad, timer });
      try {
        this.ws.send(JSON.stringify(payload));
      } catch (err) {
        this.pending.delete(id);
        clearTimeout(timer);
        bad(err);
      }
    });
  }

  async evaluate(expression, sessionId, { awaitPromise = true, timeoutMs = 15000 } = {}) {
    const res = await this.send(
      "Runtime.evaluate",
      { expression, returnByValue: true, awaitPromise, userGesture: true, includeCommandLineAPI: true },
      sessionId,
      timeoutMs,
    );
    if (res.exceptionDetails) {
      const detail = res.exceptionDetails.exception?.description ?? res.exceptionDetails.text ?? "evaluation failed";
      throw new Error(detail.split("\n")[0]);
    }
    return res.result?.value;
  }

  close() {
    this.closed = true;
    try {
      this.ws.close();
    } catch {
      /* ignore */
    }
  }
}

export class CdpEngine {
  name = "cdp";
  kind = "cdp";
  capabilities = FULL_CAPABILITIES;

  constructor(options = {}) {
    this.options = options;
    this.timeoutMs = options.timeoutMs ?? 20000;
    this.consoleBuffer = new ConsoleBuffer(100);
    this.child = null;
    this.profileDir = null;
    this.conn = null;
    this.sessionId = null;
    this.targetId = null;
    this.browserVersion = "";
    this.status = 0;
    this.currentUrl = "about:blank";
    this.currentTitle = "";
    this.remoteEndpoint = null;
    this.spawned = false;
    this.stderrTail = "";
    this.networkEnabled = false;
    this.mainFrameId = null;
    this.mainFrameRequestId = null;
    this.pendingStatus = null;
  }

  describe() {
    const where = this.spawned ? "local process" : "remote endpoint";
    const binary = this.options.bin ? ` (${this.options.bin})` : "";
    return `cdp engine — ${this.browserVersion || "unknown build"} via ${where}${binary}`;
  }

  // ---------------------------------------------------------------- lifecycle

  async start() {
    if (this.conn) return;
    const remote = cleanEnvValue(this.options.cdpUrl) ?? (this.options.useEnvRemote ? cleanEnvValue(process.env.ZCODE_BROWSER_CDP_URL) : undefined);
    const wsUrl = remote ? await resolveEndpoint(remote, this.timeoutMs) : await this.#launchAndDiscover();
    await this.#connect(wsUrl);
    await this.#createTarget();
  }

  async #launchAndDiscover() {
    const bin = this.options.bin ?? discoverBrowserBinary();
    if (!bin) {
      throw new Error(
        "No Chromium/Edge/Chrome/Lightpanda binary found. Set ZCODE_BROWSER_BIN to the executable, " +
          "or ZCODE_BROWSER_CDP_URL to an existing DevTools endpoint, or use engine=\"static\".",
      );
    }
    if (!isExecutable(bin)) {
      throw new Error(`Browser binary is not executable: ${bin}`);
    }
    this.options.bin = bin;
    this.profileDir = join(tmpdir(), `zcode-browser-harness-${process.pid}-${Date.now().toString(36)}`);
    mkdirSync(this.profileDir, { recursive: true });

    const args = [
      ...DEFAULT_LAUNCH_ARGS.map((a) => (a.startsWith("--remote-debugging-port=") ? `--remote-debugging-port=${this.options.debugPort ?? 0}` : a)),
      `--user-data-dir=${this.profileDir}`,
      ...(this.options.extraArgs ?? []),
      "about:blank",
    ];

    const child = spawn(bin, args, {
      stdio: ["ignore", "ignore", "pipe"],
      detached: process.platform !== "win32",
      windowsHide: true,
    });
    this.child = child;
    this.spawned = true;

    const wsPromise = new Promise((ok, bad) => {
      let buffer = "";
      const timer = setTimeout(
        () => bad(new Error(`Browser did not report a DevTools endpoint within ${this.timeoutMs}ms.\n${this.#stderrTail()}`)),
        this.timeoutMs,
      );
      if (typeof timer.unref === "function") timer.unref();
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk) => {
        buffer += chunk;
        this.stderrTail = (this.stderrTail + chunk).slice(-2000);
        const match = /DevTools listening on (ws:\/\/\S+)/.exec(buffer);
        if (match) {
          clearTimeout(timer);
          ok(match[1]);
        }
      });
      child.once("error", (err) => {
        clearTimeout(timer);
        bad(new Error(`Failed to launch ${bin}: ${err.message}`));
      });
      child.once("exit", (code, signal) => {
        clearTimeout(timer);
        bad(new Error(`Browser exited early (code ${code}, signal ${signal}).\n${this.#stderrTail()}`));
      });
    });

    try {
      return await wsPromise;
    } catch (err) {
      await this.#killChild();
      throw err;
    }
  }

  #stderrTail() {
    return this.stderrTail.trim().split(/\r?\n/).slice(-8).join("\n");
  }

  async #connect(wsUrl) {
    this.remoteEndpoint = wsUrl;
    const ws = await openWebSocket(wsUrl);
    await socketOpen(ws, this.timeoutMs);
    this.conn = new CdpConnection(ws, wsUrl);
    this.conn.onEvent((msg) => this.#onEvent(msg));
    try {
      const version = await this.conn.send("Browser.getVersion", {}, undefined, 5000);
      this.browserVersion = version.product ?? "";
    } catch {
      this.browserVersion = "unknown build";
    }
  }

  async #createTarget() {
    const created = await this.conn.send("Target.createTarget", { url: "about:blank" }, undefined, this.timeoutMs);
    this.targetId = created.targetId;
    const attached = await this.conn.send(
      "Target.attachToTarget",
      { targetId: this.targetId, flatten: true },
      undefined,
      this.timeoutMs,
    );
    this.sessionId = attached.sessionId;
    for (const domain of ["Page.enable", "Runtime.enable", "Log.enable"]) {
      try {
        await this.conn.send(domain, {}, this.sessionId, 5000);
      } catch (err) {
        if (domain === "Log.enable") continue; // optional on partial implementations
        throw new Error(`${domain} failed: ${err.message}`);
      }
    }
    // Network is optional: Lightpanda and other partial implementations may not expose it,
    // in which case the HTTP status simply falls back to "unknown" (0) instead of failing.
    try {
      await this.conn.send("Network.enable", {}, this.sessionId, 5000);
      this.networkEnabled = true;
    } catch {
      this.networkEnabled = false;
    }
  }

  #onEvent(msg) {
    const params = msg.params ?? {};
    const sid = msg.sessionId;
    const sameTarget = !sid || sid === this.sessionId;
    const where = (url) => (url ? String(url).replace(/^https?:\/\//, "").slice(0, 120) : "");

    if (msg.method === "Runtime.consoleAPICalled" && sameTarget) {
      const level = params.type === "warning" ? "warning" : params.type === "error" ? "error" : null;
      if (!level) return;
      const text = (params.args ?? []).map(formatRemoteObject).join(" ");
      this.consoleBuffer.push(level, "console", text, where(params.stackTrace?.callFrames?.[0]?.url));
      return;
    }
    if (msg.method === "Runtime.exceptionThrown" && sameTarget) {
      const d = params.exceptionDetails ?? {};
      const text = [d.exception?.description ?? d.text ?? "Uncaught exception", d.exception?.value]
        .filter((v) => v !== undefined && v !== null && v !== "")
        .map(String)
        .join(" | ");
      const frame = d.stackTrace?.callFrames?.[0];
      this.consoleBuffer.push("error", "exception", text, where(frame?.url));
      return;
    }
    if (msg.method === "Log.entryAdded" && sameTarget) {
      const entry = params.entry ?? {};
      const level = entry.level === "error" ? "error" : entry.level === "warning" ? "warning" : null;
      if (!level) return;
      this.consoleBuffer.push(level, entry.source ?? "log", entry.text ?? "", where(entry.url));
      return;
    }
    if (msg.method === "Page.frameNavigated" && sameTarget && !params.frame?.parentId) {
      this.currentUrl = params.frame?.url ?? this.currentUrl;
      if (params.frame?.id) this.mainFrameId = params.frame.id;
    }
    if (msg.method === "Network.responseReceived" && sameTarget) {
      this.#recordResponseStatus(params);
    }
    if (msg.method === "Target.detachedFromTarget" && params.sessionId === this.sessionId) {
      this.sessionId = null;
    }
  }

  /**
   * Remember the HTTP status of the main-frame document response.
   *
   * `responseReceived` fires for every subresource, so only document-type loads are
   * considered. `type`/`frameId` are missing on some partial implementations, so fall
   * back to "no type, or type === Document".
   */
  #recordResponseStatus(params) {
    const response = params.response ?? {};
    const type = params.type;
    if (type && type !== "Document") return;
    const frameId = params.frameId ?? response.frameId;
    if (frameId && this.mainFrameId && frameId !== this.mainFrameId) return;
    if (!frameId && this.mainFrameId && type !== "Document") return;
    const status = Number(response.status);
    if (!Number.isFinite(status) || status <= 0) return;
    this.mainFrameRequestId = params.requestId ?? null;
    this.pendingStatus = status;
    this.status = status;  }

  async #killChild() {
    const child = this.child;
    this.child = null;
    if (!child || child.exitCode !== null || child.signalCode !== null) {
      this.#removeProfile();
      return;
    }
    await new Promise((res) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        res();
      };
      child.once("exit", finish);
      try {
        if (process.platform === "win32") {
          spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }).on("error", () => {
            try {
              child.kill("SIGKILL");
            } catch {
              /* ignore */
            }
          });
        } else {
          process.kill(-child.pid, "SIGTERM");
        }
      } catch {
        try {
          child.kill("SIGTERM");
        } catch {
          /* already gone */
        }
      }
      const force = setTimeout(() => {
        try {
          if (process.platform === "win32") child.kill("SIGKILL");
          else process.kill(-child.pid, "SIGKILL");
        } catch {
          /* already gone */
        }
        setTimeout(finish, 250);
      }, 2000);
      if (typeof force.unref === "function") force.unref();
      child.once("exit", () => clearTimeout(force));
    });
    this.#removeProfile();
  }

  #removeProfile() {
    const dir = this.profileDir;
    if (!dir) return;
    this.profileDir = null;
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    } catch {
      // Windows sometimes keeps a handle open briefly; retry once after a beat.
      setTimeout(() => {
        try {
          rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
        } catch {
          /* give up silently — the temp profile lives under the OS temp dir */
        }
      }, 500).unref?.();
    }
  }

  // ---------------------------------------------------------------- commands

  #ensureReady() {
    if (!this.conn || !this.sessionId) {
      throw new Error("No browser page is attached. Call browser_open first.");
    }
  }

  async open(rawUrl, { timeoutMs } = {}) {
    const url = assertNavigableUrl(rawUrl);
    await this.start();
    this.#ensureReady();
    const waitMs = clampInt(timeoutMs ?? this.timeoutMs, this.timeoutMs, 1000, 60000);
    await this.#injectRuntime();
    this.consoleBuffer.clear(); // errors from the previous page are not this page's errors
    this.pendingStatus = null; // don't report the previous page's status
    this.mainFrameRequestId = null;

    const nav = await this.conn.send("Page.navigate", { url }, this.sessionId, waitMs);
    if (nav?.errorText) throw new Error(`Navigation failed: ${nav.errorText}`);

    let state = await this.#waitForLoad(waitMs);
    if (state.readyState !== "complete") {
      // Slow SPA / long-polling page: accept what we have but be explicit about it.
      state = { ...state, partial: true };
    }
    this.currentUrl = state.url || url;
    this.currentTitle = state.title || "";
    // Prefer the real main-frame HTTP status from the Network domain; fall back to 0
    // ("unknown") when the browser implementation does not report one.
    this.status =
      this.pendingStatus ?? (Number.isFinite(Number(state.status)) ? Number(state.status) : 0);

    return {
      engine: this.name,
      capabilities: this.capabilities,
      url: this.currentUrl,
      title: this.currentTitle,
      status: this.status,
      consoleErrorCount: this.consoleBuffer.errorCount(),
      browser: this.browserVersion,
      readyState: state.readyState,
      ...(state.partial ? { note: `Page still loading after ${waitMs}ms; snapshot may be incomplete.` } : {}),
    };
  }

  /** Evaluate the runtime injection; returns true when it initialised a brand-new document. */
  async #injectRuntime() {
    const result = await this.conn.evaluate(
      `(function(){var fresh = !window.__zcodeHarness; ${PAGE_RUNTIME_SOURCE}; return fresh})()`,
      this.sessionId,
      { awaitPromise: false, timeoutMs: 10000 },
    );
    return result === true;
  }

  async #waitForLoad(timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    let last = null;
    await delay(80); // let the first document swap settle so readyState is trustworthy
    while (Date.now() < deadline) {
      try {
        const state = await this.conn.evaluate(
          `(${PAGE_RUNTIME_SOURCE}); window.__zcodeHarness.state()`,
          this.sessionId,
          { awaitPromise: false, timeoutMs: 4000 },
        );
        last = state;
        if (state && state.readyState === "complete") return state;
      } catch {
        /* document may still be swapping — retry */
      }
      await delay(120);
    }
    return last ?? { url: this.currentUrl, title: this.currentTitle, readyState: "loading" };
  }

  async snapshot({ maxChars = 8000 } = {}) {
    this.#ensureReady();
    const fresh = await this.#injectRuntime();
    const snap = await this.conn.evaluate(
      `(${PAGE_RUNTIME_SOURCE}); window.__zcodeHarness.snapshot()`,
      this.sessionId,
      { awaitPromise: false, timeoutMs: this.timeoutMs },
    );
    if (!snap) throw new Error("Page returned an empty snapshot (the document may be navigating). Retry once.");
    if (snap.url) this.currentUrl = snap.url;
    if (snap.title) this.currentTitle = snap.title;
    return {
      engine: this.name,
      url: snap.url ?? this.currentUrl,
      title: snap.title ?? this.currentTitle,
      readyState: snap.readyState,
      documentChanged: fresh,
      refs: Array.isArray(snap.refs) ? snap.refs : [],
      refCount: snap.refCount ?? (snap.refs ?? []).length,
      omittedRefs: snap.omittedRefs ?? 0,
      text: Array.isArray(snap.text) ? snap.text : [],
      maxChars: clampInt(maxChars, 8000, 400, 60000),
    };
  }

  async console({ clear = false } = {}) {
    const entries = this.consoleBuffer.list("warning");
    const summary = this.consoleBuffer.summary();
    let cleared = 0;
    if (clear) cleared = this.consoleBuffer.clear();
    return { engine: this.name, summary, entries, cleared };
  }

  async act({ action, ref, value } = {}) {
    this.#ensureReady();
    await this.#injectRuntime();
    const call = async (fnCall) =>
      this.conn.evaluate(`(${PAGE_RUNTIME_SOURCE}); ${fnCall}`, this.sessionId, { awaitPromise: false, timeoutMs: this.timeoutMs });

    if (action === "eval") {
      if (typeof value !== "string" || value.trim() === "") {
        throw new Error('Action "eval" requires a non-empty "value" containing the JS expression.');
      }
      const result = await this.conn.evaluate(value, this.sessionId, { awaitPromise: true, timeoutMs: this.timeoutMs });
      return { ok: true, action: "eval", detail: formatValue(result), snapshot: await this.#refreshState() };
    }

    if (action === "reload") {
      await this.conn.send("Page.reload", { ignoreCache: false }, this.sessionId, this.timeoutMs);
      const state = await this.#waitForLoad(this.timeoutMs);
      this.currentUrl = state.url ?? this.currentUrl;
      this.currentTitle = state.title ?? this.currentTitle;
      return { ok: true, action: "reload", detail: `Reloaded ${this.currentUrl}`, snapshot: state };
    }

    if (action === "press") {
      const key = typeof value === "string" && value ? value : "Enter";
      const res = await call(`window.__zcodeHarness.pressOn(${JSON.stringify(ref ?? null)}, ${JSON.stringify(key)})`);
      if (res && res.ok === false) throw new Error(`Ref ${ref} not found; call browser_snapshot again.`);
      await delay(160);
      return { ok: true, action: "press", detail: `Pressed ${key}${ref ? ` on ${ref}` : ""}`, snapshot: await this.#refreshState() };
    }

    if (action === "click" || action === "type") {
      if (!ref) throw new Error(`Action "${action}" requires a ref (e.g. "@e3") from browser_snapshot.`);
      const fn = action === "click" ? "clickRef" : "typeRef";
      const args = action === "click" ? `${JSON.stringify(ref)}` : `${JSON.stringify(ref)}, ${JSON.stringify(value ?? "")}`;
      const res = await call(`window.__zcodeHarness.${fn}(${args})`);
      if (!res || res.ok === false) {
        throw new Error(`Ref ${ref} not found in the current snapshot; call browser_snapshot again to refresh refs.`);
      }
      await delay(220);
      return {
        ok: true,
        action,
        detail: `${action === "click" ? "Clicked" : "Typed into"} ${ref} (${res.target})`,
        snapshot: await this.#refreshState(),
      };
    }

    throw new Error(`Unknown action "${action}". Use click | type | press | eval | reload.`);
  }

  async #refreshState() {
    try {
      const state = await this.conn.evaluate(
        `(${PAGE_RUNTIME_SOURCE}); window.__zcodeHarness.state()`,
        this.sessionId,
        { awaitPromise: false, timeoutMs: 4000 },
      );
      if (state?.url) this.currentUrl = state.url;
      if (state?.title) this.currentTitle = state.title;
      return state;
    } catch {
      return null;
    }
  }

  async screenshot({ path, fullPage = false } = {}) {
    this.#ensureReady();
    let data;
    try {
      const params = { format: "png" };
      if (fullPage) params.captureBeyondViewport = true;
      const shot = await this.conn.send("Page.captureScreenshot", params, this.sessionId, Math.max(this.timeoutMs, 30000));
      data = shot.data;
    } catch (err) {
      throw new UnsupportedActionError(
        `browser_screenshot failed on the connected browser: ${err.message}. ` +
          "Lightpanda and other partial CDP implementations do not support Page.captureScreenshot — use engine=\"cdp\" with Chrome/Edge or the static engine for text-only work.",
        this.capabilities,
      );
    }
    if (!data) {
      throw new UnsupportedActionError(
        "browser_screenshot returned no image data; this browser does not implement Page.captureScreenshot.",
        this.capabilities,
      );
    }
    const target = path ? resolve(path) : join(tmpdir(), `zcode-browser-shot-${Date.now().toString(36)}.png`);
    if (!path) {
      try {
        await this.conn.evaluate(PAGE_SCROLL_BOTTOM_SOURCE, this.sessionId, { awaitPromise: false });
        await this.conn.evaluate(PAGE_SCROLL_TOP_SOURCE, this.sessionId, { awaitPromise: false });
      } catch {
        /* cosmetic only */
      }
    }
    mkdirSync(dirname(target), { recursive: true });
    const buffer = Buffer.from(data, "base64");
    await new Promise((ok, bad) => {
      const stream = createWriteStream(target);
      stream.on("error", bad);
      stream.on("finish", ok);
      stream.end(buffer);
    });
    const isPng = buffer.length > 8 && buffer.slice(1, 4).toString("latin1") === "PNG";
    return {
      ok: true,
      path: target,
      bytes: buffer.length,
      format: isPng ? "png" : "unknown",
      fullPage: Boolean(fullPage),
      engine: this.name,
    };
  }

  async close() {
    const had = Boolean(this.conn);
    if (this.targetId && this.conn && !this.conn.closed) {
      try {
        await this.conn.send("Target.closeTarget", { targetId: this.targetId }, undefined, 3000);
      } catch {
        /* best effort */
      }
    }
    this.conn?.close();
    this.conn = null;
    this.sessionId = null;
    this.targetId = null;
    await this.#killChild();
    this.consoleBuffer.clear();
    const result = { closed: true, engine: this.name, hadSession: had, spawnedProcess: this.spawned, processExited: true };
    this.spawned = false;
    this.remoteEndpoint = null;
    return result;
  }

  /** Synchronous best-effort cleanup for process exit handlers. */
  killSync() {
    if (this.conn) {
      this.conn.close();
      this.conn = null;
    }
    const child = this.child;
    if (child && child.exitCode === null && child.signalCode === null) {
      try {
        if (process.platform === "win32") {
          spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
            stdio: "ignore",
            windowsHide: true,
            timeout: 3000,
          });
        } else {
          process.kill(-child.pid, "SIGKILL");
        }
      } catch {
        try {
          child.kill("SIGKILL");
        } catch {
          /* already gone */
        }
      }
    }
    this.child = null;
    this.#removeProfile();
  }
}

async function resolveEndpoint(endpoint, timeoutMs) {
  const raw = String(endpoint).trim();
  if (/^wss?:\/\//i.test(raw)) {
    if (/\/devtools\/(browser|page)\//.test(raw)) return raw;
    // Bare ws://127.0.0.1:9222 -> ask the HTTP endpoint for the browser socket.
    const httpBase = raw.replace(/^ws/i, "http");
    return resolveEndpoint(httpBase, timeoutMs);
  }
  if (!/^https?:\/\//i.test(raw)) {
    throw new GuardError(`ZCODE_BROWSER_CDP_URL must be an http(s):// or ws(s):// URL, got "${raw}".`);
  }
  const base = raw.replace(/\/+$/, "");
  const target = /\/json\/version$/.test(base) ? base : `${base}/json/version`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.min(timeoutMs, 10000));
  try {
    const res = await fetch(target, { signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = await res.json();
    if (!body?.webSocketDebuggerUrl) throw new Error("response has no webSocketDebuggerUrl");
    return body.webSocketDebuggerUrl;
  } catch (err) {
    throw new Error(
      `Could not discover a DevTools endpoint from ZCODE_BROWSER_CDP_URL=${raw}: ${err?.message ?? err}. ` +
        "Start the browser with --remote-debugging-port=9222 or point the variable at a ws:// URL.",
    );
  } finally {
    clearTimeout(timer);
  }
}

function formatRemoteObject(arg) {
  if (!arg) return "";
  if (arg.value !== undefined) return typeof arg.value === "string" ? arg.value : JSON.stringify(arg.value);
  if (arg.unserializableValue !== undefined) return String(arg.unserializableValue);
  if (arg.description) return String(arg.description).split("\n")[0];
  return arg.type ?? "";
}

function formatValue(value) {
  if (value === undefined) return "undefined";
  if (typeof value === "string") return value.length > 2000 ? `${value.slice(0, 2000)}…` : value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export async function createCdpEngine(options = {}) {
  const engine = new CdpEngine(options);
  if (options.eager) await engine.start();
  return engine;
}
