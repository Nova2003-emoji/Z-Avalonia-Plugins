/**
 * Bounded, de-duplicating ring buffer for console output, warnings and page exceptions.
 * Kept tiny on purpose: agents only need actionable errors, not a full log stream.
 */

const DEFAULT_CAPACITY = 100;
const MAX_MESSAGE_CHARS = 500;

export class ConsoleBuffer {
  constructor(capacity = DEFAULT_CAPACITY) {
    this.capacity = capacity;
    this.entries = [];
    this.seen = new Set();
    this.suppressed = 0;
  }

  /**
   * @param {"error"|"warning"|"log"|"info"|"debug"} level
   * @param {string} source  e.g. "console" | "exception" | "log" | "network"
   * @param {string} message
   * @param {string} [location]
   */
  push(level, source, message, location = "") {
    const text = String(message ?? "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, MAX_MESSAGE_CHARS);
    if (!text) return;
    const key = `${level}\u0000${source}\u0000${text}`;
    if (this.seen.has(key)) {
      const existing = this.entries.find((e) => e.key === key);
      if (existing) existing.count += 1;
      return;
    }
    if (this.entries.length >= this.capacity) {
      const dropped = this.entries.shift();
      this.seen.delete(dropped.key);
      this.suppressed += 1;
    }
    this.seen.add(key);
    this.entries.push({
      key,
      level,
      source,
      text,
      location: String(location ?? "").slice(0, 200),
      count: 1,
      at: Date.now(),
    });
  }

  errorCount() {
    return this.entries.filter((e) => e.level === "error").reduce((sum, e) => sum + e.count, 0);
  }

  warningCount() {
    return this.entries.filter((e) => e.level === "warning").reduce((sum, e) => sum + e.count, 0);
  }

  summary() {
    return {
      total: this.entries.reduce((sum, e) => sum + e.count, 0),
      errors: this.errorCount(),
      warnings: this.warningCount(),
      dropped: this.suppressed,
    };
  }

  /** @param {"error"|"warning"} [minLevel] */
  list(minLevel = "warning") {
    const allowed = minLevel === "error" ? new Set(["error"]) : new Set(["error", "warning"]);
    return this.entries.filter((e) => allowed.has(e.level));
  }

  clear() {
    const removed = this.entries.length;
    this.entries = [];
    this.seen.clear();
    this.suppressed = 0;
    return removed;
  }
}

/**
 * Compact, token-efficient rendering of buffered console entries.
 */
export function renderConsole(engineName, entries, summary) {
  if (entries.length === 0) {
    return `[console] ${engineName}: no errors or warnings captured (0 total).`;
  }
  const lines = entries.map((e) => {
    const times = e.count > 1 ? ` (x${e.count})` : "";
    const tag = e.source === "exception" ? "EXCEPTION" : e.source.toUpperCase();
    const where = e.location ? ` @ ${e.location}` : "";
    return `- ${e.level.toUpperCase()} [${tag}] ${e.text}${times}${where}`;
  });
  const tail = summary.dropped > 0 ? `\n… ${summary.dropped} older entries dropped (buffer cap).` : "";
  return `[console] ${engineName}: ${summary.errors} error(s), ${summary.warnings} warning(s)\n${lines.join("\n")}${tail}`;
}
