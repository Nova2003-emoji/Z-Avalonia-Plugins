/**
 * Page-side runtime injected into the live document.
 *
 * Both engines share this code so `@eN` refs behave identically whether the page
 * is driven by CDP or parsed statically by the harness. It is a single self-contained
 * function whose body runs inside the page; it must stay dependency-free and ES5-ish
 * in spirit (no optional chaining guaranteed on exotic engines like Lightpanda).
 */

export const PAGE_RUNTIME_SOURCE = String.raw`void (window.__zcodeHarness = (function () {
  if (window.__zcodeHarness && typeof window.__zcodeHarness.snapshot === "function") {
    return window.__zcodeHarness;
  }
  var registry = Object.create(null);
  var seq = 0;
  var MAX_TEXTS = 400;
  var MAX_REFS = 400;

  function norm(s) {
    return String(s == null ? "" : s).replace(/\s+/g, " ").trim();
  }
  function clip(s, n) {
    s = norm(s);
    return s.length > n ? s.slice(0, n - 1) + "…" : s;
  }
  function assign(el) {
    for (var key in registry) {
      if (registry[key] === el) return key;
    }
    seq += 1;
    var ref = "@e" + seq;
    registry[ref] = el;
    try { el.setAttribute("data-zcode-ref", ref.slice(1)); } catch (e) {}
    return ref;
  }
  function reset() {
    registry = Object.create(null);
    seq = 0;
    var tagged = document.querySelectorAll("[data-zcode-ref]");
    for (var i = 0; i < tagged.length; i++) {
      try { tagged[i].removeAttribute("data-zcode-ref"); } catch (e) {}
    }
  }
  function byRef(ref) {
    if (!ref) return null;
    var el = registry[ref];
    if (el && el.isConnected !== false && document.documentElement.contains(el)) return el;
    var attr = String(ref).replace(/^@/, "");
    return document.querySelector('[data-zcode-ref="' + attr.replace(/"/g, "") + '"]');
  }
  function visible(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.closest && el.closest('[hidden],[aria-hidden="true"]')) {
      var own = el.getAttribute("aria-hidden");
      var host = el.closest('[aria-hidden="true"]');
      if (host !== el || own === "true") return false;
    }
    var cs = window.getComputedStyle ? window.getComputedStyle(el) : null;
    if (cs && (cs.display === "none" || cs.visibility === "hidden" || cs.opacity === "0")) return false;
    if (el.getClientRects && el.getClientRects().length === 0 && el.tagName !== "OPTION") {
      if (cs && cs.position === "fixed") return true;
      return false;
    }
    return true;
  }
  function describe(el) {
    var tag = el.tagName.toLowerCase();
    var role = "generic";
    var type = "";
    if (tag === "a") role = "link";
    else if (tag === "button") role = "button";
    else if (tag === "select") role = "select";
    else if (tag === "textarea") { role = "input"; type = "textarea"; }
    else if (tag === "input") {
      type = (el.getAttribute("type") || "text").toLowerCase();
      if (type === "submit" || type === "button" || type === "reset" || type === "image") role = "button";
      else if (type === "checkbox" || type === "radio") role = "check";
      else role = "input";
    } else if (tag === "summary") role = "button";
    else if (el.getAttribute("role")) role = el.getAttribute("role");
    else if (el.isContentEditable) role = "input";
    return type && role === "input" ? "input:" + type : role;
  }
  function label(el) {
    var text = norm(el.getAttribute("aria-label") || "");
    if (!text) text = norm(el.innerText || el.textContent || "");
    if (!text) text = norm(el.getAttribute("title") || "");
    if (!text) text = norm(el.getAttribute("placeholder") || "");
    if (!text) text = norm(el.getAttribute("alt") || "");
    if (!text && el.tagName === "INPUT") text = norm(el.value || "");
    return clip(text, 100);
  }
  function href(el) {
    var raw = el.getAttribute("href");
    if (!raw) return "";
    try { return new URL(raw, document.baseURI).pathname + new URL(raw, document.baseURI).search; }
    catch (e) { return clip(raw, 120); }
  }
  function candidates() {
    var out = [];
    var sel = 'a[href],button,input:not([type="hidden"]),select,textarea,summary,[role="button"],[role="link"],[role="checkbox"],[role="tab"],[role="menuitem"],[contenteditable="true"],[contenteditable=""]';
    var nodes = document.querySelectorAll(sel);
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      if (el.disabled) continue;
      if (["SCRIPT", "STYLE", "TEMPLATE", "NOSCRIPT"].indexOf(el.tagName) >= 0) continue;
      try { if (!visible(el)) continue; } catch (e) {}
      out.push(el);
    }
    return out;
  }
  function texts() {
    var parts = [];
    var blocks = document.querySelectorAll("h1,h2,h3,h4,h5,h6,p,li,dd,dt,blockquote,pre,table,caption,figcaption,label,legend,td,th");
    var seen = Object.create(null);
    for (var i = 0; i < blocks.length && parts.length < MAX_TEXTS; i++) {
      var el = blocks[i];
      if (el.closest && el.closest("nav,footer,script,style,template,noscript")) continue;
      if (el.tagName === "TD" || el.tagName === "TH") {
        var row = el.parentElement;
        if (row && row.__zcodeRow) continue;
        if (row) row.__zcodeRow = true;
        var cells = [];
        var kids = row ? row.children : [el];
        for (var j = 0; j < kids.length && j < 8; j++) cells.push(clip(kids[j].innerText || "", 60));
        parts.push("- [table] " + cells.join(" | "));
        continue;
      }
      if (el.closest && el.closest("table") && el.tagName !== "CAPTION") continue;
      var t = norm(el.innerText || "");
      if (!t) continue;
      if (t.length > 800) t = clip(t, 800);
      var dedupe = t.toLowerCase();
      if (seen[dedupe]) continue;
      seen[dedupe] = true;
      if (/^H[1-6]$/.test(el.tagName)) {
        parts.push("#".repeat(Number(el.tagName.charAt(1))) + " " + t);
      } else if (el.tagName === "LI") {
        parts.push("- " + clip(t, 300));
      } else {
        parts.push(clip(t, 400));
      }
    }
    if (parts.length === 0) {
      var body = norm(document.body ? document.body.innerText || "" : "");
      if (body) parts.push(clip(body, 4000));
    }
    return parts;
  }  function snapshot() {
    // Refs stay stable for a given DOM element across snapshots within one document;
    // refs are renumbered only when the document itself changes.
    var els = candidates();
    var lines = [];
    for (var i = 0; i < els.length && i < MAX_REFS; i++) {
      var el = els[i];
      var ref = assign(el);
      var role = describe(el);
      var name = label(el);
      var extra = "";
      if (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT") {
        var nm = el.getAttribute("name");
        if (nm) extra += ' name="' + clip(nm, 40) + '"';
        if (el.tagName === "SELECT") {
          var opts = [];
          for (var k = 0; k < el.options.length && k < 12; k++) {
            var o = el.options[k];
            opts.push((o.selected ? "*" : "") + clip(o.value || o.text, 30));
          }
          extra += " options=[" + opts.join(",") + "]";
        } else if (el.value && el.value !== name) {
          extra += ' value="' + clip(el.value, 60) + '"';
        }
      }
      if (el.tagName === "A") {
        var h = href(el);
        if (h) extra += " -> " + h;
        var target = el.getAttribute("target");
        if (target) extra += " [" + target + "]";
      }
      if (el.type === "checkbox" || el.type === "radio") extra += el.checked ? " [checked]" : " [unchecked]";
      if (el.id) extra += " #" + clip(el.id, 40);
      lines.push(ref + " [" + role + '] "' + name + '"' + extra);
    }
    var more = els.length > MAX_REFS ? els.length - MAX_REFS : 0;
    return {
      url: location.href,
      title: document.title || "",
      readyState: document.readyState,
      refs: lines,
      refCount: Math.min(els.length, MAX_REFS),
      omittedRefs: more,
      text: texts()
    };
  }
  function click(el) {
    el.scrollIntoView && el.scrollIntoView({ block: "center", inline: "center" });
    if (el.focus) { try { el.focus({ preventScroll: true }); } catch (e) { el.focus(); } }
    var rect = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
    var opts = { bubbles: true, cancelable: true, composed: true, view: window,
      clientX: rect ? rect.left + rect.width / 2 : 0, clientY: rect ? rect.top + rect.height / 2 : 0 };
    el.dispatchEvent(new MouseEvent("mousedown", opts));
    el.dispatchEvent(new MouseEvent("mouseup", opts));
    var proceed = el.dispatchEvent(new MouseEvent("click", opts));
    // Real browsers activate form buttons/native controls from the click; synthetic
    // events do not, so call the element's own activation behaviour exactly once.
    var nativeActivation = el.tagName === "BUTTON" || (el.tagName === "INPUT" && /^(submit|button|reset|checkbox|radio|image)$/i.test(el.type || ""));
    if (proceed && nativeActivation && el.tagName !== "A" && typeof el.click === "function") {
      try { el.click(); } catch (e) {}
    }
    return true;
  }
  function fire(el, type, value) {
    try {
      el.dispatchEvent(new Event(type, { bubbles: true, composed: true }));
    } catch (e) {}
  }
  // Set the value through the native setter (React-compatible) and fire input/change exactly once.
  function type(el, value) {
    el.scrollIntoView && el.scrollIntoView({ block: "center", inline: "center" });
    if (el.focus) { try { el.focus({ preventScroll: true }); } catch (e) { el.focus(); } }
    var v = String(value == null ? "" : value);
    if (el.isContentEditable) {
      el.textContent = v;
    } else {
      var own = Object.getOwnPropertyDescriptor(el, "value");
      var proto = Object.getPrototypeOf(el);
      var desc = proto ? Object.getOwnPropertyDescriptor(proto, "value") : null;
      if (desc && desc.set && !own) {
        desc.set.call(el, v);
      } else {
        el.value = v;
      }
    }
    fire(el, "input", v);
    fire(el, "change", v);
    return true;
  }
  function setChecked(el, checked) {
    var desc = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "checked");
    if (desc && desc.set && el.type && (el.type === "checkbox" || el.type === "radio")) {
      desc.set.call(el, checked);
    } else {
      el.checked = checked;
    }
    fire(el, "input", null);
    fire(el, "change", null);
  }
  function state() {
    var active = document.activeElement;
    return {
      url: location.href,
      title: document.title || "",
      readyState: document.readyState,
      text: document.body ? clip(document.body.innerText || "", 120) : "",
      active: active && active !== document.body ? (describe(active) + " " + clip(label(active), 30)) : "",
      inputs: Array.prototype.slice.call(document.querySelectorAll("input,textarea,select")).slice(0, 8).map(function (el) {
        return (el.getAttribute("name") || el.id || el.tagName.toLowerCase()) + "=" + clip(el.value, 40);
      })
    };
  }
  function scroll(direction, amount) {
    var dy = direction === "up" ? -amount : direction === "down" ? amount : 0;
    var dx = direction === "left" ? -amount : direction === "right" ? amount : 0;
    window.scrollBy({ left: dx, top: dy, behavior: "instant" });
    return { x: window.scrollX, y: window.scrollY, height: document.body ? document.body.scrollHeight : 0 };
  }

  return {
    snapshot: snapshot,
    clickRef: function (ref) { var el = byRef(ref); if (!el) return { ok: false, error: "ref-not-found" }; click(el); return { ok: true, target: describe(el) + " " + clip(label(el), 60) }; },
    typeRef: function (ref, value) { var el = byRef(ref); if (!el) return { ok: false, error: "ref-not-found" }; type(el, value); return { ok: true, target: describe(el) + " " + clip(label(el), 60) }; },
    checkRef: function (ref, checked) { var el = byRef(ref); if (!el) return { ok: false, error: "ref-not-found" }; setChecked(el, checked !== false); return { ok: true, target: describe(el) + " " + clip(label(el), 60) }; },
    keyRef: function (ref) { var el = ref ? byRef(ref) : null; if (el && el.focus) { try { el.focus(); } catch (e) {} } return { ok: true, target: el ? describe(el) : "document" }; },
    pressOn: function (ref, key) {
      var el = ref ? byRef(ref) : (document.activeElement || document.body);
      if (ref && !el) return { ok: false, error: "ref-not-found" };
      var keyMap = { Enter: 13, Tab: 9, Escape: 27, Backspace: 8, ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39, " ": 32 };
      var code = keyMap[key] || (key && key.length === 1 ? key.toUpperCase().charCodeAt(0) : 0);
      var base = { key: key, code: key, bubbles: true, cancelable: true, composed: true };
      var down = new KeyboardEvent("keydown", Object.assign({}, base, { keyCode: code, which: code }));
      Object.defineProperty(down, "keyCode", { get: function () { return code; } });
      Object.defineProperty(down, "which", { get: function () { return code; } });
      el.dispatchEvent(down);
      if (key === "Enter" || key === " ") {
        var tag = el.tagName;
        if (tag === "INPUT" && (el.form) && el.type !== "textarea") {
          if (typeof el.form.requestSubmit === "function") { try { el.form.requestSubmit(); } catch (e) { el.form.submit(); } }
        } else if (tag === "BUTTON" || el.getAttribute("role") === "button") {
          click(el);
        }
      }
      var up = new KeyboardEvent("keyup", Object.assign({}, base, { keyCode: code, which: code }));
      Object.defineProperty(up, "keyCode", { get: function () { return code; } });
      Object.defineProperty(up, "which", { get: function () { return code; } });
      el.dispatchEvent(up);
      return { ok: true, key: key, target: describe(el) + " " + clip(label(el), 60) };
    },
    state: state,
    scroll: scroll
  };
})())`;

/**
 * Simulate a scroll to the very bottom (screenshot fullPage emulation for engines
 * that lack `captureBeyondViewport`).
 */
export const PAGE_SCROLL_BOTTOM_SOURCE = String.raw`(function(){var h=typeof document!== "undefined"?Math.max(document.body?document.body.scrollHeight:0,document.documentElement?document.documentElement.scrollHeight:0):0;window.scrollTo(0,h);return h;})()`;

export const PAGE_SCROLL_TOP_SOURCE = String.raw`(function(){window.scrollTo(0,0);return true;})()`;
