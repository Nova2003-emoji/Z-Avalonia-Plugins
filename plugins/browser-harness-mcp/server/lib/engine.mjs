/**
 * Engine contract for the browser harness.
 *
 * An engine is a small object with a fixed surface so the MCP layer never knows
 * whether it is talking to Chrome over CDP, to Lightpanda, or to plain HTTP:
 *
 *   name                        engine id ("cdp" | "static")
 *   kind                        implementation family ("cdp" | "static")
 *   capabilities                { js, screenshot, interactive, console }
 *   describe()                  short human/machine readable status line
 *   open(url, { timeoutMs })    -> { url, title, status, engine, capabilities, consoleErrorCount }
 *   snapshot({ maxChars })      -> { title, url, refs[], refCount, omittedRefs, text[] }
 *   console({ clear })          -> { summary, entries[] }
 *   act({ action, ref, value }) -> { ok, detail }
 *   screenshot({ path, fullPage }) -> { ok, path, bytes, format } | { unsupported, reason }
 *   close()                     -> { closed: true, ...cleanup details }
 *
 * Anything engine specific (process spawning, protocol frames) stays inside the engine.
 */

import { accessSync, constants, mkdirSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const ENGINE_IDS = ["auto", "cdp", "static"];

export class UnsupportedActionError extends Error {
  constructor(message, capabilities = {}) {
    super(message);
    this.name = "UnsupportedActionError";
    this.capabilities = capabilities;
  }
}

export function isExecutable(candidate) {
  if (!candidate) return false;
  try {
    if (!statSync(candidate).isFile()) return false;
    accessSync(candidate, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function existsDir(dir) {
  try {
    return statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

function envGet(env, name) {
  if (!env) return undefined;
  if (env[name] !== undefined) return env[name];
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(env)) {
    if (k.toLowerCase() === lower) return v;
  }
  return undefined;
}

/**
 * Candidate browser binaries for the current OS, in priority order.
 * Search order: platform default installs -> Playwright cache -> PATH names.
 */
export function browserCandidates(platform = process.platform, env = process.env) {
  const list = [];
  const add = (p) => {
    if (p && !list.includes(p)) list.push(p);
  };

  if (platform === "win32") {
    const pf = envGet(env, "PROGRAMFILES");
    const pf86 = envGet(env, "PROGRAMFILES(X86)");
    const localAppData = envGet(env, "LOCALAPPDATA");
    const pathVar = envGet(env, "PATH") ?? "";
    for (const base of [pf, pf86, localAppData]) {
      if (!base) continue;
      add(join(base, "Microsoft", "Edge", "Application", "msedge.exe"));
      add(join(base, "Google", "Chrome", "Application", "chrome.exe"));
      add(join(base, "Microsoft", "Edge Dev", "Application", "msedge.exe"));
      add(join(base, "Chromium", "Application", "chrome.exe"));
    }
    for (const base of [pf, pf86]) {
      if (base) add(join(base, "Chromium", "Application", "chrome.exe"));
    }
    for (const name of ["msedge.exe", "chrome.exe"]) {
      for (const dir of pathVar.split(";")) add(dir ? join(dir, name) : "");
    }
  } else if (platform === "darwin") {
    const apps = [
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
      "/Applications/Chromium.app/Contents/MacOS/Chromium",
      "/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary",
      "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
    ];
    for (const app of apps) add(app);
    const local = join(homedir(), "Applications");
    add(join(local, "Google Chrome.app", "Contents", "MacOS", "Google Chrome"));
  } else {
    for (const name of ["lightpanda", "chromium", "chromium-browser", "google-chrome", "google-chrome-stable", "chrome-headless-shell", "chrome"]) {
      for (const dir of (env.PATH ?? "").split(":")) add(dir ? join(dir, name) : "");
    }
    for (const absolute of [
      "/usr/bin/chromium",
      "/usr/bin/chromium-browser",
      "/usr/bin/google-chrome",
      "/usr/bin/google-chrome-stable",
      "/opt/google/chrome/chrome",
      "/usr/lib/chromium/chromium",
      "/snap/bin/chromium",
    ]) {
      add(absolute);
    }
  }

  // Playwright cache (installed by many agent toolchains, no extra download needed).
  const caches = [];
  if (platform === "win32") {
    const localAppData = envGet(env, "LOCALAPPDATA");
    if (localAppData) caches.push(join(localAppData, "ms-playwright"));
  } else if (platform === "darwin") {
    caches.push(join(homedir(), "Library", "Caches", "ms-playwright"));
  } else {
    caches.push(join(homedir(), ".cache", "ms-playwright"));
  }
  for (const cache of caches) {
    if (!existsDir(cache)) continue;
    for (const entry of readdirSync(cache).sort().reverse()) {
      const dir = join(cache, entry);
      if (!existsDir(dir)) continue;
      if (entry.startsWith("chromium_headless_shell")) {
        add(join(dir, "chrome-headless-shell-linux64", "chrome-headless-shell"));
        add(join(dir, "chrome-headless-shell-mac-arm64", "chrome-headless-shell"));
        add(join(dir, "chrome-headless-shell-mac-x64", "chrome-headless-shell"));
        add(join(dir, "chrome-headless-shell-win64", "chrome-headless-shell.exe"));
      }
      if (entry.startsWith("chromium-")) {
        add(join(dir, "chrome-linux", "chrome"));
        add(join(dir, "chrome-mac", "Chromium.app", "Contents", "MacOS", "Chromium"));
        add(join(dir, "chrome-win", "chrome.exe"));
      }
    }
  }

  return list;
}

export function cleanEnvValue(raw) {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes("${")) return undefined;
  return trimmed;
}

export function discoverBrowserBinary(env = process.env) {
  const explicit = cleanEnvValue(env.ZCODE_BROWSER_BIN);
  if (explicit && isExecutable(explicit)) return explicit;
  for (const candidate of browserCandidates(process.platform, env)) {
    if (isExecutable(candidate)) return candidate;
  }
  return null;
}

/**
 * Contract documentation helper used by tests and docs.
 */
export const ENGINE_CONTRACT = Object.freeze([
  "name",
  "kind",
  "capabilities",
  "describe",
  "open",
  "snapshot",
  "console",
  "act",
  "screenshot",
  "close",
]);
