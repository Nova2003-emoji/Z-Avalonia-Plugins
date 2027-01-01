/**
 * `static` engine — zero browser process.
 *
 * Fetches the page with Node's built-in fetch (timeout + size cap), parses the HTML
 * once, and serves snapshots from that parsed model. `@eN` refs resolved during
 * `snapshot` are mapped back onto parsed nodes so `act({action:"click"})` can follow
 * the matching link on the same origin. No JavaScript is executed, ever.
 */

import { UnsupportedActionError } from "../lib/engine.mjs";
import { assertNavigableUrl, clampInt } from "../lib/guard.mjs";
import { parseHtml, snapshotFromHtml } from "../lib/html.mjs";

const MAX_BYTES = 4 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 15000;
const MAX_REDIRECTS = 5;

const CAPABILITIES = Object.freeze({
  js: false,
  screenshot: false,
  interactive: false,
  console: false,
});

const STATIC_NOTICE =
  "The current engine is `static` (pure HTTP). Re-run browser_open with engine=\"cdp\" " +
  "(or set ZCODE_BROWSER_BIN / ZCODE_BROWSER_CDP_URL) to use a real browser for JS, clicks and screenshots.";

function charsetOf(contentType) {
  const m = /charset\s*=\s*["']?([\w-]+)/i.exec(contentType ?? "");
  return m ? m[1].toLowerCase() : "utf-8";
}

export class StaticEngine {
  name = "static";
  kind = "static";
  capabilities = CAPABILITIES;

  constructor(options = {}) {
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.page = null;
    this.parsed = null;
    this.refTargets = new Map();
    this.history = [];
  }

  describe() {
    return this.page
      ? `static engine (HTTP only) — ${this.page.title || "(untitled)"} @ ${this.page.url}`
      : "static engine (HTTP only) — idle";
  }

  async open(rawUrl) {
    const url = assertNavigableUrl(rawUrl);
    const fetched = await this.#fetch(url);
    this.page = {
      url: fetched.url,
      title: fetched.title,
      status: fetched.status,
      contentType: fetched.contentType,
      bytes: fetched.bytes,
      fetchedAt: Date.now(),
    };
    this.parsed = fetched.parsed;
    this.refTargets = fetched.refTargets;
    this.history.push(fetched.url);
    return {
      engine: this.name,
      capabilities: this.capabilities,
      url: fetched.url,
      title: fetched.title,
      status: fetched.status,
      consoleErrorCount: 0,
      bytes: fetched.bytes,
      contentType: fetched.contentType,
      ...(fetched.note ? { note: fetched.note } : {}),
    };
  }

  async snapshot({ maxChars = 8000 } = {}) {
    if (!this.parsed) throw new Error("No page is open. Call browser_open first.");
    return {
      engine: this.name,
      url: this.page.url,
      title: this.page.title,
      readyState: "static",
      refs: this.parsed.refs,
      refCount: this.parsed.refCount,
      omittedRefs: this.parsed.omittedRefs,
      text: this.parsed.text,
      maxChars: clampInt(maxChars, 8000, 400, 60000),
    };
  }

  // eslint-disable-next-line no-unused-vars
  async console() {
    return { engine: this.name, summary: { total: 0, errors: 0, warnings: 0, dropped: 0 }, entries: [] };
  }

  async act({ action, ref, value } = {}) {
    const notice = new UnsupportedActionError(
      `Action "${action}" needs a JavaScript-capable engine; the static engine cannot interact. ${STATIC_NOTICE}`,
      this.capabilities,
    );
    if (action === "eval" || action === "press" || action === "reload") {
      throw notice;
    }
    if (action !== "click" && action !== "type") {
      throw new Error(`Unknown action "${action}".`);
    }
    if (!this.parsed) throw new Error("No page is open. Call browser_open first.");
    const target = this.refTargets.get(ref);
    if (!target) {
      throw new Error(`Ref ${ref} is not in the current static snapshot. Call browser_snapshot again to refresh refs.`);
    }
    const href = target.attrs?.href;
    if (!href) {
      throw new UnsupportedActionError(
        `Ref ${ref} is a ${target.tag} element without an href; static mode can only follow links. ${STATIC_NOTICE}`,
        this.capabilities,
      );
    }
    let next;
    try {
      next = new URL(href, this.page.url).toString();
    } catch {
      throw new Error(`Ref ${ref} has an unusable href: ${href}`);
    }
    const opened = await this.open(next);
    return {
      ok: true,
      action: "click",
      detail: `Followed ${ref} (static mode, no JS executed)`,
      navigation: opened,
    };
  }

  // eslint-disable-next-line no-unused-vars
  async screenshot({ path, fullPage } = {}) {
    return {
      ok: false,
      unsupported: true,
      engine: this.name,
      capabilities: this.capabilities,
      message:
        "browser_screenshot is unavailable on the `static` engine (it declares capabilities {js:false, screenshot:false, interactive:false}). " +
        STATIC_NOTICE,
    };
  }

  async close() {
    const openPage = this.page?.url ?? null;
    this.page = null;
    this.parsed = null;
    this.refTargets.clear();
    return { closed: true, engine: this.name, hadPage: Boolean(openPage), spawnedProcess: false };
  }

  async #fetch(url) {
    let current = url;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);
      let res;
      try {
        res = await fetch(current, {
          redirect: "manual",
          signal: controller.signal,
          headers: {
            "user-agent":
              "Mozilla/5.0 (compatible; ZCodeBrowserHarness/0.1; +https://github.com/Nova2003-emoji/Z-Avalonia-Plugins)",
            accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5",
          },
        });
      } catch (err) {
        clearTimeout(timer);
        const reason = err?.name === "AbortError" ? `timed out after ${this.timeoutMs}ms` : err?.message ?? String(err);
        throw new Error(`browser_open failed (static fetch of ${current}): ${reason}`);
      }
      try {
        if (res.status >= 300 && res.status < 400) {
          const location = res.headers.get("location");
          if (!location) throw new Error(`HTTP ${res.status} redirect without a Location header`);
          current = assertNavigableUrl(new URL(location, current).toString());
          continue;
        }
        const contentType = res.headers.get("content-type") ?? "";
        const isText = /html|xml|text\//i.test(contentType) || contentType === "";
        if (!isText) {
          throw new Error(
            `browser_open refused a non-HTML response (${contentType || "unknown content type"}) — the static engine only reads HTML/text pages.`,
          );
        }
        const { text, bytes, truncated } = await readBody(res, MAX_BYTES);
        const body = decodeText(text, charsetOf(contentType));
        const parsed = snapshotFromHtml(body, current);
        const refTargets = mapRefTargets(body, current);
        const isHtml = /html|xml/i.test(contentType) || contentType === "";
        return {
          url: current,
          status: res.status,
          contentType: contentType || "text/html",
          title: parsed.title,
          parsed: { ...parsed, truncated },
          refTargets,
          bytes,
          note: isHtml
            ? undefined
            : `Response is ${contentType} (non-HTML); the static engine rendered it as plain text with no element refs.`,
        };
      } finally {
        clearTimeout(timer);
      }
    }
    throw new Error(`Too many redirects (>${MAX_REDIRECTS}) while fetching ${url}`);
  }
}

async function readBody(res, maxBytes) {
  if (!res.body) return { text: "", bytes: 0, truncated: false };
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  let truncated = false;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total >= maxBytes) {
      const room = maxBytes - (total - value.byteLength);
      chunks.push(room > 0 ? value.subarray(0, room) : new Uint8Array());
      truncated = true;
      try {
        await reader.cancel();
      } catch {
        /* ignore */
      }
      break;
    }
    chunks.push(value);
  }
  const merged = new Uint8Array(chunks.reduce((n, c) => n + c.byteLength, 0));
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { text: merged, bytes: merged.byteLength, truncated };
}

function decodeText(bytes, charset) {
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

/**
 * Re-run the interactive-node walk (same order as snapshotFromHtml's numbering) to keep
 * node objects for `act({action:"click"})`.
 */
function mapRefTargets(html) {
  const tree = parseHtml(html);
  const map = new Map();
  let count = 0;
  const visit = (node) => {
    const interactive =
      (node.tag === "a" && node.attrs?.href && !node.attrs.href.startsWith("javascript:")) ||
      ["button", "select", "textarea", "summary"].includes(node.tag) ||
      (node.tag === "input" && (node.attrs?.type ?? "text").toLowerCase() !== "hidden") ||
      ["button", "link", "checkbox", "tab", "menuitem"].includes((node.attrs?.role ?? "").toLowerCase());
    if (interactive && !("disabled" in (node.attrs ?? {}))) {
      count += 1;
      if (count <= 400) map.set(`@e${count}`, node);
      return;
    }
    for (const child of node.children ?? []) visit(child);
  };
  for (const child of tree.children ?? []) visit(child);
  return map;
}

export { STATIC_NOTICE };

export async function createStaticEngine(options = {}) {
  return new StaticEngine(options);
}
