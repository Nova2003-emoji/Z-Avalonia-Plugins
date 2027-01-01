/**
 * Minimal, tolerant HTML parser + readable-text extractor.
 *
 * Not a full HTML5 tree builder: it is a tokenizer that handles quoted attributes,
 * void elements, raw-text elements (script/style), comments, and enough nesting to
 * keep table/list structure recognisable. That is all the `static` engine needs.
 */

const VOID_ELEMENTS = new Set([
  "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr",
]);

const RAW_TEXT_ELEMENTS = new Set(["script", "style", "noscript", "template", "textarea", "title"]);

const SKIP_TEXT_ELEMENTS = new Set(["script", "style", "noscript", "template", "svg", "head", "title"]);

const BLOCK_ELEMENTS = new Set([
  "address", "article", "aside", "blockquote", "body", "dd", "details", "dialog", "div", "dl", "dt",
  "fieldset", "figcaption", "figure", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6", "header",
  "hgroup", "hr", "li", "main", "nav", "ol", "p", "pre", "section", "summary", "table", "tbody", "thead",
  "tfoot", "tr", "ul",
]);

const ENTITIES = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", copy: "©", reg: "®", trade: "™",
  hellip: "…", mdash: "—", ndash: "–", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", bull: "•",
  times: "×", middot: "·", laquo: "«", raquo: "»", euro: "€", pound: "£", yen: "¥", deg: "°",
};

export function decodeEntities(input) {
  return String(input ?? "").replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);?/g, (match, body) => {
    if (body.startsWith("#")) {
      const code = body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return match;
      try {
        return String.fromCodePoint(code);
      } catch {
        return match;
      }
    }
    const named = ENTITIES[body.toLowerCase()];
    return named === undefined ? match : named;
  });
}

function parseAttributes(raw) {
  const attrs = {};
  const re = /([^\s"'>/=]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s"'>`]+))?/g;
  let m;
  while ((m = re.exec(raw)) !== null) {
    const name = m[1].toLowerCase();
    let value = m[2];
    if (value === undefined) {
      value = "";
    } else if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (!(name in attrs)) attrs[name] = decodeEntities(value);
  }
  return attrs;
}

function createNode(tag, attrs, parent) {
  return { tag, attrs, children: [], parent, text: "", isText: false };
}

/**
 * Parse HTML into a lightweight node tree.
 * @param {string} html
 * @returns {{tag:string, attrs:object, children:Array, text:string, isText:boolean, parent:null}}
 */
export function parseHtml(html) {
  const root = createNode("#document", {}, null);
  const stack = [root];
  const source = String(html ?? "");
  let i = 0;

  const top = () => stack[stack.length - 1];

  while (i < source.length) {
    const lt = source.indexOf("<", i);
    if (lt === -1) {
      pushText(source.slice(i));
      break;
    }
    if (lt > i) pushText(source.slice(i, lt));

    if (source.startsWith("<!--", lt)) {
      const end = source.indexOf("-->", lt + 4);
      i = end === -1 ? source.length : end + 3;
      continue;
    }
    if (source.startsWith("<!", lt) || source.startsWith("<?", lt)) {
      const end = source.indexOf(">", lt);
      i = end === -1 ? source.length : end + 1;
      continue;
    }

    const endTag = /^<\/([a-zA-Z][a-zA-Z0-9:-]*)\s*>/.exec(source.slice(lt, lt + 80));
    if (endTag) {
      const name = endTag[1].toLowerCase();
      for (let s = stack.length - 1; s > 0; s -= 1) {
        if (stack[s].tag === name) {
          stack.length = s;
          break;
        }
      }
      i = lt + endTag[0].length;
      continue;
    }

    const startTag = /^<([a-zA-Z][a-zA-Z0-9:-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/.exec(source.slice(lt, lt + 4000));
    if (!startTag) {
      pushText("<");
      i = lt + 1;
      continue;
    }
    const rawTag = startTag[1].toLowerCase();
    const selfClosing = /\/\s*$/.test(startTag[2]);
    const attrs = parseAttributes(startTag[2].replace(/\/\s*$/, ""));
    const node = createNode(rawTag, attrs, top());
    top().children.push(node);
    i = lt + startTag[0].length;

    if (VOID_ELEMENTS.has(rawTag) || selfClosing) continue;

    if (RAW_TEXT_ELEMENTS.has(rawTag)) {
      const closeRe = new RegExp(`</${rawTag}\\s*>`, "i");
      const rest = source.slice(i);
      const close = closeRe.exec(rest);
      const inner = close ? rest.slice(0, close.index) : rest;
      node.text = rawTag === "title" || rawTag === "textarea" ? decodeEntities(inner) : inner;
      i += close ? close.index + close[0].length : rest.length;
      continue;
    }

    stack.push(node);
  }

  return root;

  function pushText(raw) {
    if (!raw) return;
    const parent = top();
    if (SKIP_TEXT_ELEMENTS.has(parent.tag)) {
      if (parent.tag === "title") parent.text += decodeEntities(raw);
      return;
    }
    const text = decodeEntities(raw);
    if (!text.trim() && !text.includes(" ")) return;
    const node = createNode("#text", {}, parent);
    node.isText = true;
    node.text = text;
    parent.children.push(node);
  }
}

export function walk(node, visit) {
  visit(node);
  for (const child of node.children ?? []) walk(child, visit);
}

export function findAll(node, tag) {
  const out = [];
  walk(node, (n) => {
    if (n.tag === tag) out.push(n);
  });
  return out;
}

export function findFirst(node, tag) {
  let found = null;
  walk(node, (n) => {
    if (!found && n.tag === tag) found = n;
  });
  return found;
}

/** Concatenate visible text, inserting newlines at block boundaries. */
export function textOf(node) {
  if (!node) return "";
  if (node.isText) return SKIP_TEXT_ELEMENTS.has(node.parent?.tag) ? "" : node.text;
  if (SKIP_TEXT_ELEMENTS.has(node.tag)) return "";
  if (node.tag === "br") return "\n";
  if (node.tag === "title") return "";
  const inner = (node.children ?? []).map((c) => textOf(c)).join("");
  return BLOCK_ELEMENTS.has(node.tag) ? `\n${inner}\n` : inner;
}

export function normalizeText(text) {
  return String(text ?? "")
    .replace(/\r/g, "")
    .replace(/[ \t\f\v\u00a0]+/g, " ")
    .split("\n")
    .map((line) => line.trim())
    .filter((line, idx, arr) => line !== "" || (idx > 0 && arr[idx - 1] !== ""))
    .join("\n")
    .trim();
}

function attr(node, name) {
  return node.attrs?.[name] ?? "";
}

function resolveUrl(raw, base) {
  if (!raw) return "";
  try {
    const url = new URL(raw, base);
    if (url.protocol === "http:" || url.protocol === "https:") {
      return `${url.pathname}${url.search}${url.hash}`;
    }
    return `${url.protocol}${url.pathname}`;
  } catch {
    return raw.slice(0, 120);
  }
}

function isInteractiveNode(node, base) {
  const tag = node.tag;
  if (tag === "a") return Boolean(attr(node, "href")) && !attr(node, "href").startsWith("javascript:");
  if (tag === "button" || tag === "select" || tag === "textarea" || tag === "summary") return !("disabled" in node.attrs);
  if (tag === "input") {
    const type = attr(node, "type").toLowerCase() || "text";
    return type !== "hidden" && !("disabled" in node.attrs);
  }
  const role = attr(node, "role").toLowerCase();
  return ["button", "link", "checkbox", "tab", "menuitem"].includes(role);
}

function describeNode(node) {
  const tag = node.tag;
  const type = attr(node, "type").toLowerCase();
  if (tag === "a") return "link";
  if (tag === "button") return "button";
  if (tag === "select") return "select";
  if (tag === "textarea") return "input:textarea";
  if (tag === "summary") return "button";
  if (tag === "input") {
    if (["submit", "button", "reset", "image"].includes(type)) return "button";
    if (type === "checkbox" || type === "radio") return "check";
    return `input:${type || "text"}`;
  }
  const role = attr(node, "role").toLowerCase();
  return role || "generic";
}

/**
 * Build the semantic snapshot for a statically fetched page.
 * @param {string} html
 * @param {string} finalUrl
 * @returns {{title:string, refs:string[], refCount:number, omittedRefs:number, text:string[]}}
 */
export function snapshotFromHtml(html, finalUrl) {
  const tree = parseHtml(html);
  const titleNode = findFirst(tree, "title");
  const title = normalizeText(titleNode?.text ?? "").slice(0, 200);

  const refs = [];
  let count = 0;
  walk(tree, (node) => {
    if (!isInteractiveNode(node, finalUrl)) return;
    count += 1;
    if (refs.length >= 400) return;
    const ref = `@e${count}`;
    const role = describeNode(node);
    const name = normalizeText(
      attr(node, "aria-label") ||
        textOf(node) ||
        attr(node, "placeholder") ||
        attr(node, "title") ||
        attr(node, "alt") ||
        attr(node, "value"),
    )
      .slice(0, 100);
    const parts = [`${ref} [${role}] "${name}"`];
    if (["input", "textarea", "select"].includes(node.tag)) {
      const fieldName = attr(node, "name");
      if (fieldName) parts.push(`name="${fieldName.slice(0, 40)}"`);
      if (node.tag === "select") {
        const options = findAll(node, "option")
          .slice(0, 12)
          .map((o) => `${"selected" in o.attrs ? "*" : ""}${(attr(o, "value") || textOf(o)).trim().slice(0, 30)}`);
        parts.push(`options=[${options.join(",")}]`);
      } else if (attr(node, "value")) {
        parts.push(`value="${attr(node, "value").slice(0, 60)}"`);
      }
    }
    if (node.tag === "a") {
      const href = resolveUrl(attr(node, "href"), finalUrl);
      if (href) parts.push(`-> ${href}`);
    }
    const id = attr(node, "id");
    if (id) parts.push(`#${id.slice(0, 40)}`);
    refs.push(parts.join(" "));
  });

  return {
    title,
    refs,
    refCount: Math.min(count, 400),
    omittedRefs: Math.max(0, count - 400),
    text: readableText(tree, title),
  };
}

/** Compact readable-text lines, mirroring the in-page extractor. */
export function readableText(tree, pageTitle = "") {
  const parts = [];
  const seen = new Set();
  let rowSeen = new Set();

  const pushLine = (line) => {
    const clean = normalizeText(line);
    if (!clean) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    parts.push(clean.length > 800 ? `${clean.slice(0, 799)}…` : clean);
  };

  walk(tree, (node) => {
    if (parts.length >= 400) return;
    if (node.isText || node.tag === "#document") return;
    if (node.tag === "nav" || node.tag === "footer") return;
    const inTable = (() => {
      for (let p = node.parent; p; p = p.parent) if (p.tag === "table") return p;
      return null;
    })();
    if (["h1", "h2", "h3", "h4", "h5", "h6"].includes(node.tag)) {
      const level = Number(node.tag.slice(1));
      // textOf() wraps block elements in newlines, so normalize before joining.
      const heading = normalizeText(textOf(node)).replace(/\s+/g, " ");
      if (heading) pushLine(`${"#".repeat(level)} ${heading}`);
      return;
    }
    if (node.tag === "tr") {
      if (rowSeen.has(node)) return;
      rowSeen.add(node);
      const cells = findAll(node, "td").concat(findAll(node, "th")).slice(0, 8);
      pushLine(`- [table] ${cells.map((c) => normalizeText(textOf(c)).slice(0, 60)).join(" | ")}`);
      return;
    }
    if (node.tag === "table") {
      const caption = findAll(node, "caption")[0];
      if (caption) pushLine(textOf(caption));
      return;
    }
    if (inTable && node.tag !== "caption") return;
    if (node.tag === "li") {
      const item = normalizeText(textOf(node)).replace(/\s+/g, " ");
      if (item) pushLine(`- ${item.slice(0, 300)}`);
      return;
    }
    if (["p", "dd", "dt", "blockquote", "pre", "figcaption", "label", "legend", "summary"].includes(node.tag)) {
      const text = normalizeText(textOf(node));
      if (text) pushLine(text.slice(0, 400));
    }
  });

  if (parts.length === 0) {
    const body = findFirst(tree, "body") ?? tree;
    const text = normalizeText(textOf(body));
    if (text) parts.push(text.slice(0, 4000));
  }
  return parts;
}
