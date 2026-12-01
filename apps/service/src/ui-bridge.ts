/**
 * The bridge (ADR 0026): the script the preview proxy adds to every page it serves, at the top of `<head>`.
 * It runs inside the previewed page, same-origin with it, and talks to the preview pane with `postMessage`.
 * It hears only the app's own origins, and only from the window that framed the page.
 *
 * Messages carry `cockpitUi: 1`.
 * - The pane sends `{op}`: `pick {on}` (choose an element by clicking), `pins {pins: [{id, n, selector}]}`
 *   (draw them), `focus {id}` (scroll a pin's element into view), `back`, `forward`, `reload`,
 *   `navigate {url}` (a path or an address on the proxy).
 * - The pane sends `agent {id, call}` for the agent's steps (phase 2, a `UiCall`: snapshot, click, hover,
 *   type, press, scroll, read, console, wait); the bridge answers `{reply: id, ok, result | error}`. Each
 *   step that touches an element moves the agent's cursor there first, with the step's label beside it.
 * - The bridge sends `{event}`: `location {url, title, doc}` on every load and in-page navigation (`doc`
 *   changes with each new document), `leaving {doc}` as a document goes, `picked {element}` for the
 *   element clicked in Pick, `pickEnd` when Escape leaves Pick, `pin {id}` when a pin is clicked,
 *   `pinMissing {ids}` for pins whose element is not on the page.
 *
 * The page has no other way in: the proxy serves nothing else of cockpit, and the service's WebSocket
 * refuses the proxy's origin.
 */

/** The bridge's script for a proxy whose pages the app's `origins` frame. Plain ES2017, no template literals. */
export function bridgeScript(origins: readonly string[]): string {
  return `"use strict";\n(${BRIDGE.trim()})(${JSON.stringify([...origins])});\n`;
}

const BRIDGE = String.raw`
function (origins) {
  // In a frame of the pane; or, with no window, in the service's headless browser (phase 3), which calls
  // window.__cockpitUiStep itself.
  var headless = window.__cockpitHeadless === true;
  if (window.__cockpitUi || (window.parent === window && !headless)) return;
  window.__cockpitUi = true;
  var allowed = new Set(origins);
  var parentOrigin = null;
  var Z = 2147483647;
  // This document's id: the pane tells a new page from an in-page navigation by it.
  var doc = Math.random().toString(36).slice(2);

  // --- The console, kept for the agent (ui_read console); errors also come with each step -------------
  var consoleLines = [];
  var newErrors = [];
  function keep(kind, args) {
    var text;
    try {
      text = Array.prototype.map
        .call(args, function (a) {
          if (a instanceof Error) return a.stack || a.message;
          if (typeof a === "string") return a;
          try { return JSON.stringify(a); } catch (e) { return String(a); }
        })
        .join(" ");
    } catch (e) {
      text = "(unreadable)";
    }
    if (text.length > 2000) text = text.slice(0, 1999) + "…";
    consoleLines.push("[" + kind + "] " + text);
    if (consoleLines.length > 300) consoleLines.shift();
    if (kind === "error") {
      newErrors.push(text);
      if (newErrors.length > 20) newErrors.shift();
    }
  }
  ["log", "info", "warn", "error", "debug"].forEach(function (kind) {
    var original = console[kind];
    console[kind] = function () {
      keep(kind, arguments);
      return original.apply(this, arguments);
    };
  });
  window.addEventListener("error", function (event) { keep("error", [event.error || event.message]); });
  window.addEventListener("unhandledrejection", function (event) { keep("error", ["Unhandled rejection:", event.reason]); });
  function takeErrors() {
    var taken = newErrors;
    newErrors = [];
    return taken;
  }

  function post(message) {
    message.cockpitUi = 1;
    // Until the pane has spoken, announce to each origin it may have; the browser drops the others.
    var targets = parentOrigin ? [parentOrigin] : origins;
    for (var i = 0; i < targets.length; i++) {
      try { window.parent.postMessage(message, targets[i]); } catch (e) { /* not that origin */ }
    }
  }

  // --- Where the page is ---------------------------------------------------------------------------------
  var lastUrl = "";
  function announce() {
    if (location.href === lastUrl) return;
    lastUrl = location.href;
    post({ event: "location", url: location.href, title: document.title, doc: doc });
  }
  ["pushState", "replaceState"].forEach(function (name) {
    var original = history[name];
    history[name] = function () {
      var result = original.apply(this, arguments);
      setTimeout(announce, 0);
      return result;
    };
  });
  window.addEventListener("popstate", announce);
  window.addEventListener("hashchange", announce);

  // --- The overlay: pins and the Pick highlight, in a shadow root the page's styles cannot reach -----------
  var host = document.createElement("cockpit-ui-overlay");
  host.style.cssText = "all:initial;position:fixed;inset:0;pointer-events:none;z-index:" + Z;
  var root = host.attachShadow({ mode: "closed" });
  var style = document.createElement("style");
  style.textContent =
    ".box{position:fixed;border:2px solid #d97757;background:rgba(217,119,87,.12);border-radius:3px;pointer-events:none;display:none;box-sizing:border-box}" +
    ".label{position:fixed;font:12px/1.4 system-ui,sans-serif;background:#d97757;color:#fff;padding:2px 6px;border-radius:4px;pointer-events:none;display:none;white-space:nowrap;max-width:60vw;overflow:hidden;text-overflow:ellipsis}" +
    ".pin{position:fixed;width:22px;height:22px;margin:-11px 0 0 -11px;border-radius:50% 50% 50% 2px;background:#d97757;color:#fff;font:600 11px/22px system-ui,sans-serif;text-align:center;box-shadow:0 1px 4px rgba(0,0,0,.35);border:2px solid #fff;pointer-events:auto;cursor:pointer;box-sizing:content-box}" +
    ".pin.flash{animation:flash .9s ease 2}" +
    ".outline{position:fixed;border:2px dashed #d97757;border-radius:3px;pointer-events:none;box-sizing:border-box}" +
    ".pin.sent{opacity:.6}" +
    ".cursor{position:fixed;left:0;top:0;display:none;pointer-events:none;transition:transform .45s cubic-bezier(.2,.8,.2,1);filter:drop-shadow(0 1px 2px rgba(0,0,0,.4))}" +
    ".cursor span{position:absolute;left:20px;top:18px;background:#d97757;color:#fff;font:12px/1.4 system-ui,sans-serif;padding:2px 7px;border-radius:4px;white-space:nowrap;max-width:280px;overflow:hidden;text-overflow:ellipsis}" +
    ".ripple{position:fixed;width:26px;height:26px;margin:-13px 0 0 -13px;border-radius:50%;border:2px solid #d97757;pointer-events:none;animation:ripple .6s ease-out forwards}" +
    "@keyframes ripple{to{transform:scale(2.4);opacity:0}}" +
    "@keyframes flash{50%{transform:scale(1.5)}}";
  root.appendChild(style);
  var box = document.createElement("div");
  box.className = "box";
  var label = document.createElement("div");
  label.className = "label";
  root.appendChild(box);
  root.appendChild(label);
  function mount() {
    if (!host.isConnected) (document.body || document.documentElement).appendChild(host);
  }

  // --- Describing an element ------------------------------------------------------------------------------
  function cssEscape(value) {
    return window.CSS && CSS.escape ? CSS.escape(value) : value.replace(/[^\w-]/g, "\\$&");
  }
  function unique(selector) {
    try { return document.querySelectorAll(selector).length === 1; } catch (e) { return false; }
  }
  // Ids and test ids that look made by a tool (long digits, hashes) are not stable enough to point at.
  function stable(value) {
    return value && value.length < 60 && !/\d{4,}|[0-9a-f]{8,}|^:r/i.test(value);
  }
  function selectorOf(element) {
    var attrs = ["data-testid", "data-test", "data-cy", "aria-label", "name"];
    var parts = [];
    var node = element;
    while (node && node.nodeType === 1 && node !== document.documentElement) {
      if (node.id && stable(node.id)) {
        var byId = "#" + cssEscape(node.id);
        parts.unshift(byId);
        if (unique(parts.join(" > "))) return parts.join(" > ");
      } else {
        var tag = node.tagName.toLowerCase();
        var found = null;
        for (var i = 0; i < attrs.length && !found; i++) {
          var value = node.getAttribute(attrs[i]);
          if (stable(value)) found = tag + "[" + attrs[i] + "=" + JSON.stringify(value) + "]";
        }
        var part = found;
        if (!part) {
          part = tag;
          var parent = node.parentElement;
          if (parent) {
            var same = Array.prototype.filter.call(parent.children, function (child) {
              return child.tagName === node.tagName;
            });
            if (same.length > 1) part += ":nth-of-type(" + (same.indexOf(node) + 1) + ")";
          }
        }
        parts.unshift(part);
        if (unique(parts.join(" > "))) return parts.join(" > ");
      }
      node = node.parentElement;
    }
    return parts.join(" > ");
  }
  function textOf(element) {
    var text = (element.innerText || element.textContent || "").replace(/\s+/g, " ").trim();
    return text.length > 200 ? text.slice(0, 199) + "…" : text;
  }
  // Where a component comes from, when the page's framework keeps it in development builds.
  function componentOf(element) {
    try {
      for (var node = element; node && node !== document.body; node = node.parentElement) {
        var keys = Object.keys(node);
        for (var i = 0; i < keys.length; i++) {
          if (keys[i].indexOf("__reactFiber$") !== 0) continue;
          for (var fiber = node[keys[i]]; fiber; fiber = fiber.return) {
            var type = fiber.type;
            if (typeof type === "function" && (type.displayName || type.name)) {
              var source = fiber._debugSource;
              return {
                framework: "react",
                name: type.displayName || type.name,
                file: source ? source.fileName + ":" + source.lineNumber : undefined,
              };
            }
          }
        }
        var vue = node.__vueParentComponent;
        if (vue && vue.type) return { framework: "vue", name: vue.type.name || vue.type.__name, file: vue.type.__file };
        var svelte = node.__svelte_meta;
        if (svelte && svelte.loc) return { framework: "svelte", file: svelte.loc.file + ":" + svelte.loc.line };
      }
    } catch (e) { /* a framework's internals changed: no component then */ }
    return undefined;
  }
  function describe(element) {
    var rect = element.getBoundingClientRect();
    var classes = typeof element.className === "string" ? element.className.trim().split(/\s+/).filter(Boolean).slice(0, 8) : [];
    var computed = getComputedStyle(element);
    return {
      selector: selectorOf(element),
      tag: element.tagName.toLowerCase(),
      id: element.id || undefined,
      classes: classes,
      role: element.getAttribute("role") || undefined,
      text: textOf(element),
      rect: { x: Math.round(rect.left), y: Math.round(rect.top), width: Math.round(rect.width), height: Math.round(rect.height) },
      viewport: { width: window.innerWidth, height: window.innerHeight },
      style: {
        color: computed.color,
        background: computed.backgroundColor,
        font: computed.fontWeight + " " + computed.fontSize + " " + computed.fontFamily.split(",")[0],
        padding: computed.padding,
        margin: computed.margin,
      },
      component: componentOf(element),
      // What Tweak starts from: the element's own values of the properties it offers.
      computed: TWEAKABLE.reduce(function (values, property) {
        values[property] = computed.getPropertyValue(property);
        return values;
      }, {}),
      textOnly: element.children.length === 0 && textOf(element).length > 0,
      url: location.href,
    };
  }

  // --- Tweak: the owner tries a change on the element itself before pinning it ------------------------------
  var TWEAKABLE = ["color", "background-color", "font-size", "font-weight", "padding", "margin", "border-radius", "width", "height", "gap"];
  var tweaked = new Map();
  function tweak(selector, property, value, text) {
    var element = find(selector);
    if (!element) return;
    if (!tweaked.has(element))
      tweaked.set(element, { style: element.getAttribute("style"), text: element.children.length === 0 ? element.textContent : null });
    if (property) element.style.setProperty(property, value || "");
    if (typeof text === "string" && tweaked.get(element).text !== null) element.textContent = text;
  }
  function untweak(selector) {
    tweaked.forEach(function (before, element) {
      if (selector && find(selector) !== element) return;
      if (before.style === null) element.removeAttribute("style");
      else element.setAttribute("style", before.style);
      if (before.text !== null) element.textContent = before.text;
      tweaked.delete(element);
    });
  }

  // --- Pick -------------------------------------------------------------------------------------------------
  var picking = false;
  var hovered = null;
  function show(element) {
    var rect = element.getBoundingClientRect();
    box.style.display = "block";
    box.style.left = rect.left + "px";
    box.style.top = rect.top + "px";
    box.style.width = rect.width + "px";
    box.style.height = rect.height + "px";
    var name = element.tagName.toLowerCase();
    if (element.id) name += "#" + element.id;
    else if (typeof element.className === "string" && element.className.trim())
      name += "." + element.className.trim().split(/\s+/).slice(0, 2).join(".");
    label.textContent = name + "  " + Math.round(rect.width) + "×" + Math.round(rect.height);
    label.style.display = "block";
    label.style.left = Math.max(0, rect.left) + "px";
    label.style.top = (rect.top > 24 ? rect.top - 22 : rect.bottom + 4) + "px";
  }
  function hide() {
    box.style.display = "none";
    label.style.display = "none";
    hovered = null;
  }
  function target(event) {
    var element = event.target;
    if (!element || element === host || element.nodeType !== 1) return null;
    return element;
  }
  function onMove(event) {
    var element = target(event);
    if (!element || element === hovered) return;
    hovered = element;
    show(element);
  }
  function swallow(event) {
    if (!picking || event.target === host) return;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
  }
  function onClick(event) {
    if (!picking) return;
    swallow(event);
    var element = target(event);
    if (!element) return;
    setPicking(false);
    post({ event: "picked", element: describe(element) });
  }
  function onKey(event) {
    if (picking && event.key === "Escape") {
      swallow(event);
      setPicking(false);
      post({ event: "pickEnd" });
    }
  }
  function setPicking(on) {
    if (on === picking) return;
    picking = on;
    mount();
    var method = on ? "addEventListener" : "removeEventListener";
    document[method]("mousemove", onMove, true);
    ["mousedown", "mouseup", "pointerdown", "pointerup", "dblclick", "contextmenu", "submit"].forEach(function (type) {
      document[method](type, swallow, true);
    });
    document[method]("click", onClick, true);
    document[method]("keydown", onKey, true);
    document.documentElement.style.cursor = on ? "crosshair" : "";
    if (!on) hide();
  }

  // --- Pins -------------------------------------------------------------------------------------------------
  var pins = [];
  var pinNodes = new Map();
  var missingSent = "";
  function find(selector) {
    try { return document.querySelector(selector); } catch (e) { return null; }
  }
  function place() {
    var missing = [];
    for (var i = 0; i < pins.length; i++) {
      var pin = pins[i];
      var node = pinNodes.get(pin.id);
      var element = find(pin.selector);
      var rect = element && element.getBoundingClientRect();
      if (!rect || (rect.width === 0 && rect.height === 0)) {
        if (node) node.style.display = "none";
        missing.push(pin.id);
        continue;
      }
      if (!node) {
        node = document.createElement("div");
        node.className = pin.status === "sent" ? "pin sent" : "pin";
        node.title = pin.note || "";
        node.textContent = String(pin.n);
        (function (id) {
          node.addEventListener("click", function (event) {
            event.preventDefault();
            event.stopPropagation();
            post({ event: "pin", id: id });
          });
        })(pin.id);
        root.appendChild(node);
        pinNodes.set(pin.id, node);
      }
      node.style.display = "block";
      node.style.left = Math.min(window.innerWidth - 14, Math.max(12, rect.left)) + "px";
      node.style.top = Math.min(window.innerHeight - 14, Math.max(12, rect.top)) + "px";
    }
    var key = missing.join(",");
    if (key !== missingSent) {
      missingSent = key;
      post({ event: "pinMissing", ids: missing });
    }
  }
  function setPins(next) {
    pins = Array.isArray(next) ? next : [];
    var keep = new Set(pins.map(function (pin) { return pin.id; }));
    pinNodes.forEach(function (node, id) {
      if (!keep.has(id)) {
        node.remove();
        pinNodes.delete(id);
      }
    });
    mount();
    place();
  }
  var queued = false;
  function schedule() {
    if (queued || pins.length === 0) return;
    queued = true;
    requestAnimationFrame(function () {
      queued = false;
      place();
    });
  }
  window.addEventListener("scroll", schedule, true);
  window.addEventListener("resize", schedule);
  setInterval(schedule, 700);
  function focus(id) {
    var pin = pins.filter(function (p) { return p.id === id; })[0];
    var element = pin && find(pin.selector);
    if (!element) return;
    element.scrollIntoView({ block: "center", behavior: "smooth" });
    var outline = document.createElement("div");
    outline.className = "outline";
    root.appendChild(outline);
    var started = Date.now();
    (function follow() {
      var rect = element.getBoundingClientRect();
      outline.style.left = rect.left - 3 + "px";
      outline.style.top = rect.top - 3 + "px";
      outline.style.width = rect.width + 6 + "px";
      outline.style.height = rect.height + 6 + "px";
      if (Date.now() - started < 1800) requestAnimationFrame(follow);
      else outline.remove();
    })();
    var node = pinNodes.get(id);
    if (node) {
      node.classList.remove("flash");
      void node.offsetWidth;
      node.classList.add("flash");
    }
  }

  // --- The agent's steps (phase 2): an outline with refs, actions with a visible cursor -------------------------
  var refs = new Map();
  var INTERACTIVE =
    "a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=checkbox]," +
    "[role=radio],[role=tab],[role=menuitem],[role=switch],[role=option],[role=combobox],[role=textbox]," +
    "[contenteditable=''],[contenteditable=true],[tabindex]:not([tabindex='-1'])";
  function isVisible(element) {
    var rect = element.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return false;
    var computed = getComputedStyle(element);
    return computed.visibility !== "hidden" && computed.display !== "none";
  }
  function clip(text, max) {
    return text.length > max ? text.slice(0, max - 1) + "…" : text;
  }
  function nameOf(element) {
    var aria = element.getAttribute("aria-label");
    if (aria) return aria;
    var by = element.getAttribute("aria-labelledby");
    var labelled = by && document.getElementById(by.split(/\s+/)[0]);
    if (labelled) return textOf(labelled);
    if (element.id) {
      var forLabel = document.querySelector("label[for=" + JSON.stringify(element.id) + "]");
      if (forLabel) return textOf(forLabel);
    }
    var wrapping = element.closest("label");
    if (wrapping && wrapping !== element) return textOf(wrapping);
    return element.getAttribute("placeholder") || element.getAttribute("title") || element.getAttribute("alt") || textOf(element);
  }
  function roleOf(element) {
    var role = element.getAttribute("role");
    if (role) return role;
    var tag = element.tagName.toLowerCase();
    if (tag === "a") return "link";
    if (tag === "button" || tag === "summary") return "button";
    if (tag === "select") return "select";
    if (tag === "textarea") return "textbox";
    if (tag === "input") {
      var type = (element.getAttribute("type") || "text").toLowerCase();
      if (type === "checkbox" || type === "radio") return type;
      if (type === "submit" || type === "button" || type === "reset" || type === "image") return "button";
      if (type === "range") return "slider";
      return "textbox";
    }
    if (element.isContentEditable) return "textbox";
    return tag;
  }
  function lineOf(element) {
    var role = roleOf(element);
    var parts = [role, JSON.stringify(clip(nameOf(element), 120))];
    if (role === "textbox" || role === "slider") {
      var value = "value" in element ? element.value : element.textContent;
      parts.push("value=" + JSON.stringify(clip(String(value || ""), 120)));
    }
    if (role === "select" && element.options) {
      var chosen = element.options[element.selectedIndex];
      parts.push("selected=" + JSON.stringify(chosen ? chosen.text : ""));
      parts.push("options=" + JSON.stringify(Array.prototype.slice.call(element.options, 0, 25).map(function (o) { return o.text; })));
    }
    if (role === "checkbox" || role === "radio" || role === "switch")
      parts.push(element.checked || element.getAttribute("aria-checked") === "true" ? "checked" : "unchecked");
    if (element.disabled || element.getAttribute("aria-disabled") === "true") parts.push("disabled");
    if (role === "link") {
      var href = element.getAttribute("href");
      if (href) parts.push("href=" + JSON.stringify(clip(href, 200)));
    }
    return parts.join(" ");
  }
  function snapshot() {
    refs = new Map();
    var count = 0;
    var lines = [];
    var start = document.body || document.documentElement;
    var walker = document.createTreeWalker(start, NodeFilter.SHOW_ELEMENT, {
      acceptNode: function (node) {
        var tag = node.tagName.toLowerCase();
        if (node === host || tag === "script" || tag === "style" || tag === "noscript" || tag === "template" || tag === "svg")
          return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    for (var element = walker.nextNode(); element && lines.length < 800; element = walker.nextNode()) {
      var tag = element.tagName.toLowerCase();
      if (/^h[1-6]$/.test(tag)) {
        if (isVisible(element)) lines.push("######".slice(0, Number(tag[1])) + " " + clip(textOf(element), 200));
        continue;
      }
      if (element.matches(INTERACTIVE)) {
        if (!isVisible(element)) continue;
        var ref = "e" + ++count;
        refs.set(ref, element);
        lines.push("[" + ref + "] " + lineOf(element));
        continue;
      }
      if (tag === "img") {
        if (element.getAttribute("alt") && isVisible(element)) lines.push("img " + JSON.stringify(clip(element.getAttribute("alt"), 120)));
        continue;
      }
      // Text the element holds itself, once: not inside a heading or something already listed.
      var own = "";
      for (var child = element.firstChild; child; child = child.nextSibling) if (child.nodeType === 3) own += child.nodeValue;
      own = own.replace(/\s+/g, " ").trim();
      if (own.length < 2 || element.closest(INTERACTIVE) || element.closest("h1,h2,h3,h4,h5,h6") || !isVisible(element)) continue;
      lines.push(clip(own, 300));
    }
    if (lines.length >= 800) lines.push("… (more on the page; ui_read reads its text)");
    var scrollable = document.documentElement.scrollHeight - window.innerHeight;
    return {
      url: location.href,
      title: document.title,
      outline: lines.join("\n"),
      note:
        "Viewport " + window.innerWidth + "×" + window.innerHeight +
        (scrollable > 0 ? ", scrolled " + Math.round(window.scrollY) + " of " + scrollable + " px" : ""),
      errors: takeErrors(),
    };
  }
  function lower(text) {
    return String(text || "").replace(/\s+/g, " ").trim().toLowerCase();
  }
  function findTarget(call) {
    if (call.ref) {
      var byRef = refs.get(call.ref);
      if (!byRef || !byRef.isConnected) throw new Error("The ref " + call.ref + " is from an older outline; read the page again (ui_snapshot).");
      return byRef;
    }
    if (call.selector) {
      var bySelector;
      try { bySelector = document.querySelector(call.selector); } catch (e) { throw new Error("Not a valid CSS selector: " + call.selector); }
      if (!bySelector) throw new Error("Nothing on the page matches " + call.selector + ".");
      return bySelector;
    }
    var want = lower(call.field || call.text);
    if (!want) throw new Error("Name the element: ref, selector or text.");
    var candidates = Array.prototype.filter.call(document.querySelectorAll(INTERACTIVE), function (element) {
      if (call.field && roleOf(element) !== "textbox" && roleOf(element) !== "select") return false;
      return isVisible(element);
    });
    var exact = candidates.filter(function (element) { return lower(nameOf(element)) === want; });
    if (exact.length > 0) return exact[0];
    var partial = candidates.filter(function (element) { return lower(nameOf(element)).indexOf(want) >= 0; });
    if (partial.length > 0) return partial[0];
    if (!call.field) {
      // Any visible element showing the text: the deepest one.
      var all = document.querySelectorAll("body *");
      for (var i = all.length - 1; i >= 0; i--) {
        var element = all[i];
        if (element === host || !isVisible(element)) continue;
        if (lower(element.textContent).indexOf(want) >= 0) return element;
      }
    }
    throw new Error("No " + (call.field ? "field" : "element") + " on the page shows " + JSON.stringify(call.field || call.text) + ".");
  }

  // The cursor: glides to each element the agent touches, with the step's label beside it.
  var cursor = document.createElement("div");
  cursor.className = "cursor";
  cursor.innerHTML =
    '<svg width="22" height="24" viewBox="0 0 22 24"><path d="M3 2l15 10-7 1.4-3.6 6.8z" fill="#d97757" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg><span></span>';
  root.appendChild(cursor);
  var cursorAt = null;
  var cursorTimer = 0;
  function sleep(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }
  function moveCursor(x, y, text) {
    // Nobody watches a headless page: no glide.
    if (headless) return Promise.resolve();
    mount();
    clearTimeout(cursorTimer);
    cursor.style.display = "block";
    cursor.lastChild.textContent = text || "";
    cursor.lastChild.style.display = text ? "block" : "none";
    var far = !cursorAt || Math.abs(cursorAt.x - x) + Math.abs(cursorAt.y - y) > 4;
    if (!cursorAt) {
      cursor.style.transition = "none";
      cursor.style.transform = "translate(" + (window.innerWidth / 2) + "px," + (window.innerHeight / 2) + "px)";
      void cursor.offsetWidth;
      cursor.style.transition = "";
    }
    cursor.style.transform = "translate(" + (x - 3) + "px," + (y - 2) + "px)";
    cursorAt = { x: x, y: y };
    cursorTimer = setTimeout(function () { cursor.style.display = "none"; cursorAt = null; }, 8000);
    return sleep(far ? 480 : 60);
  }
  function ripple(point) {
    var ring = document.createElement("div");
    ring.className = "ripple";
    ring.style.left = point.x + "px";
    ring.style.top = point.y + "px";
    root.appendChild(ring);
    setTimeout(function () { ring.remove(); }, 700);
  }
  function reach(element, text) {
    element.scrollIntoView({ block: "center", inline: "nearest" });
    return sleep(80).then(function () {
      var rect = element.getBoundingClientRect();
      var point = { x: rect.left + Math.min(rect.width / 2, 60), y: rect.top + Math.min(rect.height / 2, 20) };
      return moveCursor(point.x, point.y, text).then(function () { return point; });
    });
  }
  function fire(target, type, point) {
    var init = { bubbles: true, cancelable: true, composed: true, clientX: point.x, clientY: point.y, button: 0, view: window };
    if (type.indexOf("pointer") === 0) {
      if (!window.PointerEvent) return;
      init.pointerId = 1;
      init.pointerType = "mouse";
      init.isPrimary = true;
      target.dispatchEvent(new PointerEvent(type, init));
    } else target.dispatchEvent(new MouseEvent(type, init));
  }
  function hitAt(element, point) {
    var hit = document.elementFromPoint(point.x, point.y);
    return hit && hit !== host && (hit === element || element.contains(hit)) ? hit : element;
  }
  function click(element, text) {
    return reach(element, text).then(function (point) {
      var target = hitAt(element, point);
      fire(target, "pointerover", point);
      fire(target, "mouseover", point);
      fire(target, "pointerdown", point);
      fire(target, "mousedown", point);
      if (typeof element.focus === "function") element.focus({ preventScroll: true });
      fire(target, "pointerup", point);
      fire(target, "mouseup", point);
      ripple(point);
      target.click();
      // What the click starts (a request, a route change) gets a moment before the page is read again.
      return sleep(250);
    });
  }
  function hover(element, text) {
    return reach(element, text).then(function (point) {
      var target = hitAt(element, point);
      fire(target, "pointerover", point);
      fire(target, "pointerenter", point);
      fire(target, "mouseover", point);
      fire(target, "mouseenter", point);
      fire(target, "pointermove", point);
      fire(target, "mousemove", point);
      return sleep(200);
    });
  }
  function setValue(element, value) {
    var proto =
      element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype
      : element instanceof HTMLSelectElement ? HTMLSelectElement.prototype
      : HTMLInputElement.prototype;
    // The prototype's setter, so frameworks that track the value (React) see the change.
    var descriptor = Object.getOwnPropertyDescriptor(proto, "value");
    if (descriptor && descriptor.set) descriptor.set.call(element, value);
    else element.value = value;
  }
  function inputEvent(element, data) {
    var event;
    try { event = new InputEvent("input", { bubbles: true, composed: true, inputType: "insertText", data: data }); }
    catch (e) { event = new Event("input", { bubbles: true }); }
    element.dispatchEvent(event);
  }
  function typeInto(element, call, text) {
    return reach(element, text).then(function (point) {
      ripple(point);
      if (typeof element.focus === "function") element.focus({ preventScroll: true });
      var value = call.text || "";
      if (element.tagName === "SELECT") {
        var want = lower(value);
        var options = Array.prototype.slice.call(element.options);
        var option =
          options.filter(function (o) { return lower(o.text) === want || lower(o.value) === want; })[0] ||
          options.filter(function (o) { return lower(o.text).indexOf(want) >= 0; })[0];
        if (!option)
          throw new Error("No option " + JSON.stringify(value) + "; the options are " + JSON.stringify(options.map(function (o) { return o.text; })) + ".");
        setValue(element, option.value);
        element.dispatchEvent(new Event("input", { bubbles: true }));
        element.dispatchEvent(new Event("change", { bubbles: true }));
        return;
      }
      if (element.isContentEditable) {
        if (call.clear) document.execCommand("selectAll", false);
        document.execCommand("insertText", false, value);
        return call.submit ? press(element, "Enter") : undefined;
      }
      if (!("value" in element)) throw new Error("That element takes no text; name a field.");
      var start = call.clear ? "" : element.value;
      // Letter by letter, so the person watching sees it typed; a long text goes in larger pieces.
      var step = Math.max(1, Math.ceil(value.length / 40));
      var typed = 0;
      function next() {
        if (typed >= value.length) {
          if (value.length === 0) {
            setValue(element, start);
            inputEvent(element, "");
          }
          element.dispatchEvent(new Event("change", { bubbles: true }));
          return call.submit ? press(element, "Enter") : undefined;
        }
        var piece = value.slice(typed, typed + step);
        typed += piece.length;
        setValue(element, start + value.slice(0, typed));
        inputEvent(element, piece);
        return sleep(18).then(next);
      }
      return next();
    });
  }
  var CODES = { Enter: "Enter", Escape: "Escape", Tab: "Tab", " ": "Space", Backspace: "Backspace", Delete: "Delete" };
  function press(element, key) {
    var target = element || document.activeElement || document.body;
    var init = {
      key: key,
      code: CODES[key] || (key.length === 1 ? "Key" + key.toUpperCase() : key),
      bubbles: true,
      cancelable: true,
      composed: true,
    };
    var allowed = target.dispatchEvent(new KeyboardEvent("keydown", init));
    if (key.length === 1) target.dispatchEvent(new KeyboardEvent("keypress", init));
    target.dispatchEvent(new KeyboardEvent("keyup", init));
    if (!allowed) return sleep(150);
    // What the browser would do itself, which a script's key events do not start.
    var tag = target.tagName;
    if (key === "Enter") {
      if (tag === "INPUT" && target.form) {
        if (target.form.requestSubmit) target.form.requestSubmit();
        else target.form.submit();
      } else if (tag === "BUTTON" || tag === "A" || tag === "SUMMARY") target.click();
    } else if (key === " " && (tag === "BUTTON" || (tag === "INPUT" && /checkbox|radio/.test(target.type)))) {
      target.click();
    } else if (key === "Tab") {
      var focusable = Array.prototype.filter.call(document.querySelectorAll(INTERACTIVE), isVisible);
      var index = focusable.indexOf(target);
      var nextOne = focusable[index + 1] || focusable[0];
      if (nextOne) nextOne.focus();
    }
    return sleep(200);
  }
  function scrollPage(call, text) {
    if (call.ref || call.selector || call.text) {
      var element = findTarget(call);
      return reach(element, text).then(function () { return { note: "Scrolled to the element." }; });
    }
    var dy = typeof call.dy === "number" ? call.dy : window.innerHeight * 0.8;
    var before = window.scrollY;
    window.scrollBy(0, dy);
    if (window.scrollY === before) {
      // The page itself does not scroll: the scrolling box under the middle of the view does.
      for (var node = document.elementFromPoint(window.innerWidth / 2, window.innerHeight / 2); node; node = node.parentElement) {
        var overflow = getComputedStyle(node).overflowY;
        if (node.scrollHeight > node.clientHeight + 1 && (overflow === "auto" || overflow === "scroll")) {
          node.scrollBy(0, dy);
          break;
        }
      }
    }
    return sleep(200).then(function () { return {}; });
  }
  function readText(call) {
    var element = call.ref || call.selector || call.text ? findTarget(call) : document.body || document.documentElement;
    var text = (element.innerText || element.textContent || "").replace(/\n{3,}/g, "\n\n").trim();
    return { url: location.href, title: document.title, text: clip(text, 20000), errors: takeErrors() };
  }
  function waitFor(call) {
    var deadline = Date.now() + (typeof call.timeoutMs === "number" ? call.timeoutMs : 10000);
    var want = lower(call.text);
    function present() {
      if (call.selector) {
        var found;
        try { found = document.querySelector(call.selector); } catch (e) { throw new Error("Not a valid CSS selector: " + call.selector); }
        return !!found && isVisible(found);
      }
      return lower(document.body ? document.body.innerText : "").indexOf(want) >= 0;
    }
    function check() {
      if (present() !== !!call.gone) return { found: true };
      if (Date.now() >= deadline) return { found: false };
      return sleep(150).then(check);
    }
    return Promise.resolve().then(check);
  }
  function runStep(call) {
    if (picking) {
      setPicking(false);
      post({ event: "pickEnd" });
    }
    var text = call.label || "";
    switch (call.op) {
      case "snapshot":
        return Promise.resolve(snapshot());
      case "click": {
        var clicked = findTarget(call);
        var clickedAs = stepTarget(clicked);
        return click(clicked, text).then(function () { return { errors: takeErrors(), target: clickedAs }; });
      }
      case "hover": {
        var pointed = findTarget(call);
        var pointedAs = stepTarget(pointed);
        return hover(pointed, text).then(function () { return { errors: takeErrors(), target: pointedAs }; });
      }
      case "type": {
        var field = findTarget(call);
        var fieldAs = stepTarget(field);
        return typeInto(field, call, text).then(function () { return { errors: takeErrors(), target: fieldAs }; });
      }
      case "press": {
        var element = call.ref || call.selector || call.text ? findTarget(call) : null;
        var ready = element ? reach(element, text) : Promise.resolve();
        var pressedAs = element ? stepTarget(element) : null;
        return ready.then(function () { return press(element, call.key || "Enter"); }).then(function () {
          return pressedAs ? { errors: takeErrors(), target: pressedAs } : { errors: takeErrors() };
        });
      }
      case "layout":
        return Promise.resolve(layout());
      case "scroll":
        return scrollPage(call, text);
      case "read":
        return Promise.resolve(readText(call));
      case "console":
        return Promise.resolve({ messages: consoleLines.slice(-200) });
      case "wait":
        return waitFor(call);
      case "box": {
        var boxed = findTarget(call);
        boxed.scrollIntoView({ block: "center", inline: "nearest" });
        return sleep(120).then(function () {
          var r = boxed.getBoundingClientRect();
          return { x: r.left, y: r.top, width: r.width, height: r.height, url: location.href };
        });
      }
      default:
        return Promise.reject(new Error("The page cannot do " + call.op + "."));
    }
  }

  // --- Layout: what breaks at a width ------------------------------------------------------------------------
  // An element overflows when it reaches past the right edge and no box around it clips or scrolls it.
  function clippedByAncestor(element) {
    for (var node = element.parentElement; node && node !== document.body && node !== document.documentElement; node = node.parentElement) {
      if (getComputedStyle(node).overflowX !== "visible") return true;
    }
    return false;
  }
  function brief(element) {
    return { selector: selectorOf(element), text: clip(textOf(element), 80) };
  }
  function layout() {
    var width = document.documentElement.clientWidth;
    var scrollWidth = Math.max(document.documentElement.scrollWidth, document.body ? document.body.scrollWidth : 0);
    var overflowing = new Set();
    var wide = [];
    var cut = [];
    var small = [];
    var all = document.querySelectorAll("body *");
    var limit = Math.min(all.length, 6000);
    for (var i = 0; i < limit; i++) {
      var element = all[i];
      if (element === host) continue;
      var tag = element.tagName.toLowerCase();
      if (tag === "script" || tag === "style" || tag === "noscript" || tag === "template") continue;
      var rect = element.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      var computed = getComputedStyle(element);
      if (computed.visibility === "hidden" || computed.display === "none" || computed.position === "fixed") continue;
      // Sideways overflow, when the page does scroll sideways: only the outermost element causing it.
      if (rect.right > width + 1 && scrollWidth > width + 1 && !clippedByAncestor(element)) {
        overflowing.add(element);
        if (!overflowing.has(element.parentElement) && wide.length < 10) {
          var entry = brief(element);
          entry.right = Math.round(rect.right + window.scrollX);
          entry.width = Math.round(rect.width);
          wide.push(entry);
        }
      }
      // Text cut by its own box: an ellipsis, or text running past a box that hides it.
      if (cut.length < 10 && computed.overflowX !== "visible" && element.scrollWidth > element.clientWidth + 1 &&
          element.children.length === 0 && textOf(element)) {
        var cutEntry = brief(element);
        cutEntry.shown = Math.round(element.clientWidth);
        cutEntry.needs = Math.round(element.scrollWidth);
        cut.push(cutEntry);
      }
      // Targets smaller than 24 px either way (WCAG 2.2 target size); links inside text are exempt.
      if (small.length < 10 && element.matches(INTERACTIVE) && tag !== "a" && (rect.width < 24 || rect.height < 24) &&
          !(tag === "input" && /checkbox|radio/.test(element.type) && element.closest("label"))) {
        var smallEntry = brief(element);
        smallEntry.text = clip(nameOf(element), 80);
        smallEntry.size = Math.round(rect.width) + "x" + Math.round(rect.height);
        small.push(smallEntry);
      }
    }
    return {
      url: location.href,
      width: width,
      height: window.innerHeight,
      scrollWidth: scrollWidth,
      overflow: wide,
      cut: cut,
      small: small,
      errors: takeErrors(),
    };
  }

  // --- Recording a flow: what the person does, as steps the pane keeps ---------------------------------------
  var recording = false;
  // The value each field was last recorded with: Enter records the text first, and its change then does not.
  var recordedValues = new WeakMap();
  function stepTarget(element) {
    var name = clip(nameOf(element), 80);
    var result = { selector: selectorOf(element) };
    if (name) result.name = name;
    return result;
  }
  function isTextField(element) {
    if (element.tagName === "TEXTAREA") return true;
    if (element.tagName !== "INPUT") return false;
    return !/^(checkbox|radio|submit|button|reset|image|file|range|color|hidden)$/i.test(element.type || "text");
  }
  function recordStep(step) {
    post({ event: "recorded", step: step });
  }
  function recordValue(element) {
    // Passwords stay out of flows.
    if (element.type === "password") return;
    var value = element.tagName === "SELECT"
      ? (element.options[element.selectedIndex] ? element.options[element.selectedIndex].text : "")
      : element.value;
    if (recordedValues.get(element) === value) return;
    recordedValues.set(element, value);
    var named = stepTarget(element);
    var step = { op: "type", selector: named.selector, text: String(value), clear: true };
    if (named.name) step.field = named.name;
    recordStep(step);
  }
  function onRecordClick(event) {
    if (!recording || picking || !event.isTrusted) return;
    var element = event.target;
    if (!element || element === host || element.nodeType !== 1) return;
    var actionable = element.closest(INTERACTIVE) || element;
    // Clicking into a field is no step; what is typed there is.
    if (isTextField(actionable) || actionable.tagName === "SELECT" || actionable.isContentEditable) return;
    var named = stepTarget(actionable);
    var step = { op: "click", selector: named.selector };
    if (named.name) step.text = named.name;
    recordStep(step);
  }
  function onRecordChange(event) {
    if (!recording || !event.isTrusted) return;
    var element = event.target;
    if (element && element.nodeType === 1 && (isTextField(element) || element.tagName === "SELECT")) recordValue(element);
  }
  function onRecordKey(event) {
    if (!recording || picking || !event.isTrusted) return;
    var element = event.target;
    if (event.key === "Enter" && element && element.nodeType === 1 && element.tagName === "INPUT" && isTextField(element)) {
      recordValue(element);
      recordStep({ op: "press", key: "Enter", selector: selectorOf(element) });
    } else if (event.key === "Escape") {
      recordStep({ op: "press", key: "Escape" });
    }
  }
  function setRecording(on) {
    if (on === recording) return;
    recording = on;
    var method = on ? "addEventListener" : "removeEventListener";
    window[method]("click", onRecordClick, true);
    window[method]("change", onRecordChange, true);
    window[method]("keydown", onRecordKey, true);
  }

  if (headless) {
    window.__cockpitUiStep = runStep;
    // The live view on the phone pins what was tapped (phase 4).
    window.__cockpitUiDescribeAt = function (x, y) {
      var element = document.elementFromPoint(x, y);
      return element && element !== host ? describe(element) : null;
    };
  }

  // --- The pane's calls ---------------------------------------------------------------------------------------
  window.addEventListener("message", function (event) {
    var data = event.data;
    if (!data || data.cockpitUi !== 1 || event.source !== window.parent || !allowed.has(event.origin)) return;
    parentOrigin = event.origin;
    switch (data.op) {
      case "hello":
        lastUrl = "";
        announce();
        break;
      case "pick":
        setPicking(data.on === true);
        break;
      case "record":
        setRecording(data.on === true);
        break;
      case "agent": {
        var id = data.id;
        Promise.resolve()
          .then(function () { return runStep(data.call || {}); })
          .then(
            function (result) { post({ reply: id, ok: true, result: result }); },
            function (error) { post({ reply: id, ok: false, error: error && error.message ? error.message : String(error) }); },
          );
        break;
      }
      case "pins":
        setPins(data.pins);
        break;
      case "focus":
        focus(data.id);
        break;
      case "tweak":
        if (typeof data.selector === "string") tweak(data.selector, data.property, data.value, data.text);
        break;
      case "untweak":
        untweak(typeof data.selector === "string" ? data.selector : null);
        break;
      case "back":
        history.back();
        break;
      case "forward":
        history.forward();
        break;
      case "reload":
        location.reload();
        break;
      case "navigate":
        if (typeof data.url === "string") location.assign(new URL(data.url, location.href).href);
        break;
    }
  });

  // A new document is coming: the pane holds the steps that were waiting on this one.
  window.addEventListener("pagehide", function () { post({ event: "leaving", doc: doc }); });
  // Back or forward to a page the browser kept (bfcache): the script does not run again, so say where it is.
  window.addEventListener("pageshow", function (event) {
    if (!event.persisted) return;
    cursor.style.display = "none";
    cursorAt = null;
    lastUrl = "";
    announce();
  });

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", announce);
  else announce();
  window.addEventListener("load", function () {
    mount();
    announce();
  });
}
`;
