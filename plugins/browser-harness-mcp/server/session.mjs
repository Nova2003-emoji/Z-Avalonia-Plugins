/**
 * Session holder: one active engine at a time, lazily created, closed by explicit
 * request, idle timeout, or process shutdown. Guarantees no orphan browser processes.
 */

import { createEngine } from "./engines/index.mjs";

const DEFAULT_IDLE_TIMEOUT_MS = 120000;
const DEFAULT_TIMEOUT_MS = 20000;

export class BrowserSession {
  constructor(options = {}) {
    this.env = options.env ?? process.env;
    this.idleTimeoutMs = options.idleTimeoutMs ?? this.#envInt("ZCODE_BROWSER_IDLE_TIMEOUT_MS", DEFAULT_IDLE_TIMEOUT_MS);
    this.timeoutMs = options.timeoutMs ?? this.#envInt("ZCODE_BROWSER_TIMEOUT_MS", DEFAULT_TIMEOUT_MS);
    this.engine = null;
    this.engineInfo = null;
    this.idleTimer = null;
    this.closed = false;
    this.closeHooks = new Set();
  }

  #envInt(name, fallback) {
    const raw = this.env[name];
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : fallback;
  }

  onClose(fn) {
    this.closeHooks.add(fn);
    return () => this.closeHooks.delete(fn);
  }

  /** Current capabilities, without starting anything. */
  get capabilities() {
    return this.engine?.capabilities ?? null;
  }

  #touch() {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    if (this.idleTimeoutMs <= 0) return;
    this.idleTimer = setTimeout(() => {
      this.close("idle timeout").catch(() => {});
    }, this.idleTimeoutMs);
    if (typeof this.idleTimer.unref === "function") this.idleTimer.unref();
  }

  /**
   * Ensure an engine exists for the requested mode. Switching modes closes the old one.
   * @param {"auto"|"cdp"|"static"} [requested]
   */
  ensureEngine(requested = "auto", { forceNew = false } = {}) {
    const mode = String(requested || "auto").toLowerCase();
    if (this.engine && !forceNew) {
      const sameFamily = mode === "auto" || mode === this.engine.kind;
      if (sameFamily) return this.engineInfo;
    }
    if (this.engine) {
      // Mode change: tear the previous engine down synchronously-ish before switching.
      this.engine.killSync?.();
      this.engine = null;
      this.engineInfo = null;
    }
    const created = createEngine(mode, { env: this.env, timeoutMs: this.timeoutMs });
    this.engine = created.engine;
    this.engineInfo = {
      requested: created.requested,
      resolved: created.engine.kind,
      reason: created.reason,
      warnings: created.warnings,
      active: true,
    };
    this.#touch();
    return this.engineInfo;
  }

  info() {
    return {
      engine: this.engine?.kind ?? null,
      capabilities: this.capabilities,
      startReason: this.engineInfo?.reason ?? null,
      warnings: this.engineInfo?.warnings ?? [],
      idleTimeoutMs: this.idleTimeoutMs,
      describe: this.engine?.describe?.() ?? "no engine started",
    };
  }

  touch() {
    this.#touch();
  }

  /**
   * @param {string} [reason]
   */
  async close(reason = "requested") {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    if (!this.engine) {
      return { closed: true, engine: null, reason, note: "no engine was running" };
    }
    const engine = this.engine;
    this.engine = null;
    const before = this.engineInfo;
    this.engineInfo = null;
    const result = await engine.close();
    for (const hook of this.closeHooks) {
      try {
        hook({ reason, result });
      } catch {
        /* ignore */
      }
    }
    return { ...result, reason, resolvedAs: before?.resolved ?? null };
  }

  /** Synchronous last-resort cleanup for process exit / SIGINT / SIGTERM. */
  killSync(reason = "process-exit") {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    const engine = this.engine;
    this.engine = null;
    this.engineInfo = null;
    if (!engine) return { closed: true, engine: null, reason };
    try {
      engine.killSync?.();
    } catch {
      /* never throw from an exit handler */
    }
    for (const hook of this.closeHooks) {
      try {
        hook({ reason, result: { closed: true } });
      } catch {
        /* ignore */
      }
    }
    return { closed: true, engine: engine.kind, reason };
  }
}
