/**
 * Navigation guardrails shared by every engine.
 * Only plain http(s) URLs may ever be navigated to by the harness itself.
 */

const ALLOWED_PROTOCOLS = new Set(["http:", "https:"]);

export class GuardError extends Error {
  constructor(message) {
    super(message);
    this.name = "GuardError";
  }
}

/**
 * Validate and normalise a user supplied target URL.
 * @param {unknown} raw
 * @returns {string} the normalised http(s) URL
 */
export function assertNavigableUrl(raw) {
  if (typeof raw !== "string" || raw.trim() === "") {
    throw new GuardError("Parameter 'url' must be a non-empty string.");
  }
  const candidate = raw.trim();
  if (/^[a-z][a-z0-9+.-]*:/i.test(candidate) === false) {
    throw new GuardError(
      `Unsupported URL "${candidate}": include an explicit scheme, e.g. https://example.com.`,
    );
  }
  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new GuardError(`Invalid URL: "${candidate}".`);
  }
  if (!ALLOWED_PROTOCOLS.has(parsed.protocol)) {
    throw new GuardError(
      `Blocked scheme "${parsed.protocol}": the browser harness only navigates to http:// or https:// URLs.`,
    );
  }
  if (!parsed.hostname) {
    throw new GuardError(`URL "${candidate}" has no host.`);
  }
  return parsed.toString();
}

export function isNavigableUrl(raw) {
  try {
    assertNavigableUrl(raw);
    return true;
  } catch {
    return false;
  }
}

export function clampInt(value, fallback, min, max) {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

export function truncate(text, maxChars) {
  if (text.length <= maxChars) return text;
  const keep = Math.max(0, maxChars - 24);
  const head = text.slice(0, keep);
  const cut = head.lastIndexOf("\n");
  return `${cut > keep * 0.5 ? head.slice(0, cut) : head}\n… [truncated ${text.length - keep} chars]`;
}
