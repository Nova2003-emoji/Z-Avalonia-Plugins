/**
 * Engine registry & factory — the single place that decides which engine backs a session.
 *
 * `engine: "auto"` resolution order (first match wins):
 *   1. ZCODE_BROWSER_CDP_URL  -> remote/existing CDP endpoint
 *   2. ZCODE_BROWSER_BIN      -> explicit local browser binary
 *   3. Auto-discovered browser binary (Edge / Chrome / Chromium / chrome-headless-shell /
 *      Lightpanda, plus the Playwright browser cache)
 *   4. static                  -> zero-process HTTP fallback
 */

import { cleanEnvValue, discoverBrowserBinary, isExecutable } from "../lib/engine.mjs";
import { CdpEngine } from "./cdp.mjs";
import { StaticEngine, STATIC_NOTICE } from "./static.mjs";

export { ENGINE_IDS, ENGINE_CONTRACT, UnsupportedActionError } from "../lib/engine.mjs";
export { STATIC_NOTICE } from "./static.mjs";

const FACTORIES = {
  cdp: (options) => new CdpEngine(options),
  static: (options) => new StaticEngine(options),
};

/**
 * @param {"auto"|"cdp"|"static"} requested
 * @param {{ env?: NodeJS.ProcessEnv, timeoutMs?: number }} [context]
 * @returns {{ engine: object, requested: string, reason: string, warnings: string[] }}
 */
export function createEngine(requested = "auto", context = {}) {
  const env = context.env ?? process.env;
  const mode = String(requested || "auto").toLowerCase();
  if (!(mode in FACTORIES) && mode !== "auto") {
    throw new Error(`Unknown engine "${requested}". Supported: auto, cdp, static.`);
  }

  if (mode === "static") {
    return {
      engine: FACTORIES.static({ timeoutMs: context.timeoutMs }),
      requested: mode,
      reason: "explicitly requested",
      warnings: [],
    };
  }

  if (mode === "cdp") {
    const remote = cleanEnvValue(env.ZCODE_BROWSER_CDP_URL);
    return {
      engine: FACTORIES.cdp({
        timeoutMs: context.timeoutMs,
        cdpUrl: remote,
        useEnvRemote: true,
      }),
      requested: mode,
      reason: remote ? `explicit cdp engine, endpoint ${remote}` : "explicitly requested",
      warnings: [],
    };
  }

  // auto
  const remote = cleanEnvValue(env.ZCODE_BROWSER_CDP_URL);
  if (remote) {
    return {
      engine: FACTORIES.cdp({ timeoutMs: context.timeoutMs, cdpUrl: remote }),
      requested: "auto",
      reason: "ZCODE_BROWSER_CDP_URL is set",
      warnings: [],
    };
  }

  const explicitBin = cleanEnvValue(env.ZCODE_BROWSER_BIN);
  if (explicitBin) {
    if (isExecutable(explicitBin)) {
      return {
        engine: FACTORIES.cdp({ timeoutMs: context.timeoutMs, bin: explicitBin }),
        requested: "auto",
        reason: `ZCODE_BROWSER_BIN=${explicitBin}`,
        warnings: [],
      };
    }
    const discovered = discoverBrowserBinary(env);
    if (discovered) {
      return {
        engine: FACTORIES.cdp({ timeoutMs: context.timeoutMs, bin: discovered }),
        requested: "auto",
        reason: `ZCODE_BROWSER_BIN is not executable (${explicitBin}); using auto-discovered ${discovered}`,
        warnings: [`ZCODE_BROWSER_BIN=${explicitBin} is not an executable file; ignoring it.`],
      };
    }
    return {
      engine: FACTORIES.static({ timeoutMs: context.timeoutMs }),
      requested: "auto",
      reason: "ZCODE_BROWSER_BIN is not executable and no browser was auto-discovered",
      warnings: [`ZCODE_BROWSER_BIN=${explicitBin} is not an executable file; falling back to the static engine. ${STATIC_NOTICE}`],
    };
  }

  const discovered = discoverBrowserBinary(env);
  if (discovered) {
    return {
      engine: FACTORIES.cdp({ timeoutMs: context.timeoutMs, bin: discovered }),
      requested: "auto",
      reason: `auto-discovered browser binary ${discovered}`,
      warnings: [],
    };
  }

  return {
    engine: FACTORIES.static({ timeoutMs: context.timeoutMs }),
    requested: "auto",
    reason: "no Chromium/Edge/Chrome/Lightpanda binary found",
    warnings: [`No browser binary found. ${STATIC_NOTICE}`],
  };
}

export { CdpEngine, StaticEngine };
