/*
 * HeyGen visuals runtime, Visual Pack format v1 (runtime "1").
 *
 * Runs inside a compiled template's frame, injected by the SDK loader after GSAP. It makes no
 * network requests. It reads the #hf-visual-spec block, renders the "card" runtime-data channel
 * into the template's bindings (text only, cut to the prop limits), fits text, and builds the
 * GSAP timeline described by the spec as window.__timelines[<template id>].
 */
(function () {
  "use strict";

  var CHANNEL = "card";
  var MESSAGE_SOURCE = "liveavatar-visuals";
  var STEP_PX = 2;
  var win = window;
  var doc = document;
  var NodeType = win.Node;

  // Globals are read once, here, before the template's body is parsed: element ids also show
  // up as window properties, so a later lookup by name could find an element instead. Each one
  // is checked for the shape it must have.
  function isObject(value) {
    return (
      value !== null &&
      (typeof value === "object" || typeof value === "function") &&
      !(NodeType && value instanceof NodeType)
    );
  }
  function captureGsap() {
    var value = win.gsap;
    return isObject(value) && typeof value.timeline === "function"
      ? value
      : null;
  }
  function captureHyperframes() {
    var value = win.__hyperframes;
    return isObject(value) &&
      typeof value.registerRuntimeDataHandler === "function"
      ? value
      : null;
  }
  var gsapRef = captureGsap();
  var hyperframesRef = captureHyperframes();

  if (win.__liveavatarVisualsRuntime) {
    return;
  }
  win.__liveavatarVisualsRuntime = "1";

  // ---- messages to the embedding page (the frame is sandboxed; postMessage is its only way out) ----
  function post(type, detail) {
    if (win.parent === win) {
      return;
    }
    var message = { source: MESSAGE_SOURCE, type: type };
    if (detail) {
      for (var key in detail) {
        if (Object.prototype.hasOwnProperty.call(detail, key)) {
          message[key] = detail[key];
        }
      }
    }
    try {
      win.parent.postMessage(message, "*");
    } catch {
      // Nothing else can be done from inside the frame.
    }
  }

  // Lets the loader tell this document from one the frame might navigate to later.
  post("hello");

  doc.addEventListener("securitypolicyviolation", function (event) {
    post("csp-violation", {
      directive: String(
        event.effectiveDirective || event.violatedDirective || "",
      ),
      blocked: String(event.blockedURI || "").slice(0, 300),
      sample: String(event.sample || "").slice(0, 120),
    });
  });

  var spec = null;
  var timeline = null;
  var ready = false;
  var registered = false;
  var hasPending = false;
  var pending = null;
  var repeats = [];
  // Elements whose overflow marker the runtime set (an authored marker is left alone).
  var markedOverflow = typeof WeakSet === "function" ? new WeakSet() : null;

  // ---- data normalisation: props are always text, cut to the template's limits ----
  function cut(text, maxLength) {
    var chars = Array.from(text);
    if (chars.length <= maxLength) {
      return text;
    }
    return (
      chars
        .slice(0, Math.max(0, maxLength - 1))
        .join("")
        .replace(/\s+$/, "") + "…"
    );
  }

  function toText(value, maxLength) {
    if (value === null || value === undefined) {
      return "";
    }
    if (typeof value === "number" || typeof value === "boolean") {
      value = String(value);
    }
    if (typeof value !== "string") {
      return "";
    }
    return cut(value.replace(/\s+/g, " ").trim(), maxLength);
  }

  function normalize(payload) {
    if (
      typeof payload !== "object" ||
      payload === null ||
      Array.isArray(payload)
    ) {
      throw new TypeError(
        spec.template + ": runtime data must be an object of props",
      );
    }
    var names = Object.keys(spec.props);
    var known = names.some(function (name) {
      return Object.prototype.hasOwnProperty.call(payload, name);
    });
    if (!known) {
      throw new TypeError(
        spec.template + ": payload has none of " + names.join(", "),
      );
    }
    var props = {};
    names.forEach(function (name) {
      var def = spec.props[name];
      var value = payload[name];
      if (def.type === "string_list") {
        props[name] = (Array.isArray(value) ? value : [])
          .map(function (item) {
            return toText(item, def.max_length);
          })
          .filter(function (item) {
            return item.length > 0;
          })
          .slice(0, def.max_items);
      } else {
        props[name] = toText(value, def.max_length);
      }
    });
    return props;
  }

  // ---- visibility ----
  function setShown(el, shown) {
    el.hidden = !shown;
    if (shown) {
      el.style.removeProperty("display");
    } else {
      el.style.setProperty("display", "none", "important");
    }
  }

  // ---- text fitting: shrink in 2 px steps, then clamp with an ellipsis ----
  function lineHeightPx(el) {
    var style = win.getComputedStyle(el);
    var lh = parseFloat(style.lineHeight);
    return lh > 0 ? lh : (parseFloat(style.fontSize) || 16) * 1.2;
  }

  // Glyph ink can poke a few px past a tight line box, so allow a fraction of a line.
  function fits(el, lines) {
    if (el.scrollWidth > el.clientWidth + 1) {
      return false;
    }
    var lh = lineHeightPx(el);
    return el.scrollHeight <= lh * lines + lh * 0.35;
  }

  var CLAMP_PROPERTIES = [
    "display",
    "-webkit-box-orient",
    "-webkit-line-clamp",
    "overflow",
    "white-space",
    "text-overflow",
  ];

  function unclamp(el) {
    CLAMP_PROPERTIES.forEach(function (property) {
      if (property !== "display" || !el.hidden) {
        el.style.removeProperty(property);
      }
    });
    if (markedOverflow && markedOverflow.has(el)) {
      markedOverflow.delete(el);
      el.removeAttribute("data-layout-allow-overflow");
    }
  }

  // Last resort for text that can't fit at its minimum size: an intentional ellipsis, marked so
  // the HyperFrames layout audit does not report it as accidental clipping.
  function clamp(el, lines) {
    el.style.setProperty("overflow", "hidden");
    if (lines === 1) {
      el.style.setProperty("white-space", "nowrap");
      el.style.setProperty("text-overflow", "ellipsis");
    } else {
      el.style.setProperty("display", "-webkit-box");
      el.style.setProperty("-webkit-box-orient", "vertical");
      el.style.setProperty("-webkit-line-clamp", String(lines));
    }
    if (!el.hasAttribute("data-layout-allow-overflow")) {
      el.setAttribute("data-layout-allow-overflow", "");
      if (markedOverflow) {
        markedOverflow.add(el);
      }
    }
  }

  function parseFit(value) {
    var parts = String(value).trim().split(/\s+/).map(Number);
    if (parts.length < 3 || parts.some(isNaN)) {
      return null;
    }
    return {
      max: parts[0],
      min: parts[1],
      lines: parts[2],
      oneLineMin: parts[3],
    };
  }

  function fitText(el, fit) {
    unclamp(el);
    var size;
    if (
      fit.oneLineMin !== undefined &&
      fit.lines > 1 &&
      fit.oneLineMin < fit.max
    ) {
      for (size = fit.max; size >= fit.oneLineMin; size -= STEP_PX) {
        el.style.fontSize = size + "px";
        if (fits(el, 1)) {
          return;
        }
      }
    }
    for (size = fit.max; size >= fit.min; size -= STEP_PX) {
      el.style.fontSize = size + "px";
      if (fits(el, fit.lines)) {
        return;
      }
    }
    el.style.fontSize = fit.min + "px";
    clamp(el, fit.lines);
  }

  function fitAll() {
    var nodes = doc.querySelectorAll("[data-fit]");
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      var fit = parseFit(el.getAttribute("data-fit"));
      // Hidden elements (or ones inside hidden parents) have no layout to measure.
      if (fit && el.getClientRects().length > 0) {
        fitText(el, fit);
      }
    }
  }

  // ---- bindings ----
  function inRepeatRow(el) {
    for (var node = el; node && node !== doc.body; node = node.parentElement) {
      if (node.hasAttribute && node.hasAttribute("data-repeat")) {
        return true;
      }
    }
    return false;
  }

  function scopeNodes(scope, attribute) {
    var nodes = Array.prototype.slice.call(
      scope.querySelectorAll("[" + attribute + "]"),
    );
    if (scope.hasAttribute && scope.hasAttribute(attribute)) {
      nodes.unshift(scope);
    }
    return nodes;
  }

  function isShown(value) {
    return Array.isArray(value)
      ? value.length > 0
      : typeof value === "string" && value !== "";
  }

  // Apply data-text and data-show within `scope`; `item` is the row's value inside a repeat.
  function applyBindings(scope, props, item, insideRow) {
    function resolve(name) {
      return name === "." ? item : props[name];
    }
    function inScope(el) {
      return insideRow || !inRepeatRow(el);
    }
    scopeNodes(scope, "data-text").forEach(function (el) {
      if (!inScope(el)) {
        return;
      }
      var value = resolve(el.getAttribute("data-text"));
      el.textContent = typeof value === "string" ? value : "";
    });
    scopeNodes(scope, "data-show").forEach(function (el) {
      if (!inScope(el)) {
        return;
      }
      setShown(el, isShown(resolve(el.getAttribute("data-show"))));
    });
  }

  // Rows of a data-repeat are created once, up to the prop's max_items, and attached or detached
  // per payload, so timeline targets stay the same elements and :last-child still works.
  function collectRepeats() {
    var seen = [];
    var nodes = doc.querySelectorAll("[data-repeat]");
    for (var i = 0; i < nodes.length; i++) {
      var first = nodes[i];
      if (seen.indexOf(first) >= 0) {
        continue;
      }
      var prop = first.getAttribute("data-repeat");
      var group = [first];
      seen.push(first);
      var next = first.nextElementSibling;
      while (next && next.getAttribute("data-repeat") === prop) {
        group.push(next);
        seen.push(next);
        next = next.nextElementSibling;
      }
      var def = spec.props[prop];
      var max =
        def && def.type === "string_list" ? def.max_items : group.length;
      var anchor = doc.createComment("repeat " + prop);
      first.parentNode.insertBefore(
        anchor,
        group[group.length - 1].nextSibling,
      );
      var template = first.cloneNode(true);
      var rows = group.slice(0, max);
      while (rows.length < max) {
        rows.push(template.cloneNode(true));
      }
      repeats.push({ prop: prop, anchor: anchor, rows: rows });
    }
  }

  function renderRepeats(props) {
    repeats.forEach(function (repeat) {
      var items = props[repeat.prop] || [];
      repeat.rows.forEach(function (row, index) {
        if (index < items.length) {
          repeat.anchor.parentNode.insertBefore(row, repeat.anchor);
          applyBindings(row, props, items[index], true);
        } else if (row.parentNode) {
          row.parentNode.removeChild(row);
        }
      });
    });
  }

  function render(props) {
    var root = doc.getElementById("root");
    if (root) {
      root.setAttribute("data-state", "ready");
    }
    renderRepeats(props);
    applyBindings(doc.body, props, undefined, false);
    fitAll();
  }

  // ---- timeline ----
  // Elements a target selector names, including data-repeat rows that are not attached now.
  function resolveTargets(selector) {
    var found = Array.prototype.slice.call(doc.querySelectorAll(selector));
    repeats.forEach(function (repeat) {
      repeat.rows.forEach(function (row) {
        if (row.parentNode) {
          return;
        }
        if (row.matches(selector)) {
          found.push(row);
        }
        Array.prototype.push.apply(found, row.querySelectorAll(selector));
      });
    });
    return found;
  }

  function buildTimeline() {
    var gsap = gsapRef;
    if (!gsap) {
      throw new Error("visuals runtime: GSAP is not loaded");
    }
    var tl = gsap.timeline({ paused: true });
    var tweens = (spec.timeline.tweens || []).slice();
    // The first tween on a target shows its "from" state before it starts; later ones must not
    // overwrite what earlier tweens left.
    var order = tweens
      .map(function (tween, index) {
        return { tween: tween, index: index };
      })
      .sort(function (a, b) {
        return a.tween.at - b.tween.at || a.index - b.index;
      });
    var started = {};
    order.forEach(function (entry) {
      var tween = entry.tween;
      var targets = resolveTargets(tween.target);
      if (targets.length === 0) {
        return;
      }
      var vars = {};
      var key;
      for (key in tween.to || {}) {
        vars[key] = tween.to[key];
      }
      vars.duration = tween.duration;
      if (tween.ease) {
        vars.ease = tween.ease;
      }
      if (tween.repeat) {
        vars.repeat = tween.repeat;
      }
      if (tween.yoyo) {
        vars.yoyo = true;
      }
      var first = !started[tween.target];
      started[tween.target] = true;
      if (tween.from) {
        var fromVars = {};
        for (key in tween.from) {
          fromVars[key] = tween.from[key];
        }
        vars.immediateRender = first;
        if (tween.to) {
          tl.fromTo(targets, fromVars, vars, tween.at);
        } else {
          for (key in fromVars) {
            vars[key] = fromVars[key];
          }
          tl.from(targets, vars, tween.at);
        }
      } else {
        tl.to(targets, vars, tween.at);
      }
    });
    // The timeline lasts exactly the spec's duration.
    if (tl.duration() < spec.timeline.duration) {
      tl.set({}, {}, spec.timeline.duration);
    }
    return tl;
  }

  // ---- start-up ----
  function onCard(payload) {
    if (!ready) {
      // Data that arrives before the document is parsed is rendered once it is.
      if (payload === undefined || payload === null) {
        hasPending = false;
        pending = null;
        return;
      }
      if (typeof payload !== "object" || Array.isArray(payload)) {
        throw new TypeError("runtime data must be an object of props");
      }
      hasPending = true;
      pending = payload;
      return;
    }
    if (payload === undefined || payload === null) {
      return;
    }
    render(normalize(payload));
  }

  function register() {
    // The HyperFrames runtime normally runs before this script; if it did not, look once more
    // (still checking the shape) when the document is ready.
    if (!hyperframesRef && ready) {
      hyperframesRef = captureHyperframes();
    }
    var hf = hyperframesRef;
    if (!registered && hf) {
      hf.registerRuntimeDataHandler(CHANNEL, onCard);
      registered = true;
    }
    return registered;
  }

  function init() {
    var block = doc.getElementById("hf-visual-spec");
    if (!block) {
      post("error", { message: "no #hf-visual-spec block" });
      return;
    }
    spec = JSON.parse(block.textContent || "{}");
    collectRepeats();
    var root = doc.getElementById("root");
    if (root) {
      root.setAttribute("data-state", "placeholder");
    }
    // The authored content is the placeholder until data arrives.
    fitAll();
    timeline = buildTimeline();
    var registry = win.__timelines;
    if (!isObject(registry)) {
      registry = {};
      win.__timelines = registry;
    }
    registry[spec.template] = timeline;
    ready = true;
    if (!register()) {
      post("error", { message: "HyperFrames runtime not found" });
    }
    if (hasPending) {
      hasPending = false;
      render(normalize(pending));
      pending = null;
    }
  }

  // Register early so data sent during parsing is kept; render once the body exists.
  register();
  if (doc.readyState === "loading") {
    doc.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
