// Brightline Visual Pack 0.1.0 · template "steps": runtime data, text fitting and timeline.
// Loaded by index.html after GSAP; registers window.__timelines["steps"].
(function () {
  var CHANNEL = "card";
  var MAX_STEPS = 5;
  var PLACEHOLDER = { title: "Here’s how", steps: ["", "", ""] };

  var root = document.getElementById("root");
  var el = {
    count: document.getElementById("st-count"),
    title: document.getElementById("st-title"),
    steps: document.getElementById("st-steps"),
  };
  var items = Array.prototype.slice.call(el.steps.querySelectorAll(".step"));

  // ---- data normalisation (never trusts the payload's shape) ----
  function text(value, maxChars) {
    if (value === null || value === undefined) return "";
    if (typeof value === "number" || typeof value === "boolean") value = String(value);
    if (typeof value !== "string") return "";
    value = value.replace(/\s+/g, " ").trim();
    if (value.length > maxChars) value = value.slice(0, maxChars - 1).trim() + "…";
    return value;
  }

  function normalize(payload) {
    if (payload === undefined || payload === null) return null;
    if (typeof payload !== "object" || Array.isArray(payload)) {
      throw new TypeError("steps: runtime data must be an object of props");
    }
    if (!("title" in payload) && !("steps" in payload)) {
      throw new TypeError("steps: payload has neither title nor steps");
    }
    var steps = Array.isArray(payload.steps) ? payload.steps : [];
    return {
      title: text(payload.title, 90),
      steps: steps
        .map(function (s) { return text(s, 140); })
        .filter(function (s) { return s.length > 0; })
        .slice(0, MAX_STEPS),
    };
  }

  // ---- text fitting: shrink within a range, then clamp with an ellipsis ----
  function lineHeightPx(node) {
    return parseFloat(window.getComputedStyle(node).lineHeight) || 1;
  }
  function unclamp(node) {
    node.classList.remove("clamp");
    node.style.removeProperty("-webkit-line-clamp");
    node.removeAttribute("data-layout-allow-overflow");
  }
  // Last resort for text that cannot fit at its minimum size: an intentional ellipsis,
  // marked so the HyperFrames layout audit does not report it as accidental clipping.
  function clamp(node, lines) {
    node.classList.add("clamp");
    node.style.setProperty("-webkit-line-clamp", String(lines));
    node.setAttribute("data-layout-allow-overflow", "");
  }
  // Glyph ink can poke a few px past a tight line box, so allow a fraction of a line.
  function fits(node, lines) {
    if (node.scrollWidth > node.clientWidth + 1) return false;
    var lh = lineHeightPx(node);
    return node.scrollHeight <= lh * lines + lh * 0.35;
  }
  function fitText(node, o) {
    unclamp(node);
    var size;
    var preferMin = o.preferMin || o.max;
    if (o.preferLines && preferMin < o.max) {
      for (size = o.max; size >= preferMin; size -= 2) {
        node.style.fontSize = size + "px";
        if (fits(node, o.preferLines)) return;
      }
    }
    for (size = o.max; size >= o.min; size -= 2) {
      node.style.fontSize = size + "px";
      if (fits(node, o.lines)) return;
    }
    node.style.fontSize = o.min + "px";
    clamp(node, o.lines);
  }
  // Layout bottom of the visible steps. offsetTop/offsetHeight ignore the GSAP
  // transforms on the items, so the result is the same at any timeline position.
  function listFits(list, visible) {
    var bottom = 0;
    visible.forEach(function (item) {
      bottom = Math.max(bottom, item.offsetTop + item.offsetHeight);
    });
    return bottom <= list.clientHeight + 1;
  }
  // Steps: 30 → minSize px, up to three lines each. Returns false if they still overflow.
  function fitSteps(visible, minSize, lines) {
    var texts = visible.map(function (item) { return item.querySelector(".step-text"); });
    for (var size = 30; size >= minSize; size -= 1) {
      texts.forEach(function (t) {
        unclamp(t);
        t.style.fontSize = size + "px";
        if (!fits(t, lines)) clamp(t, lines);
      });
      if (listFits(el.steps, visible)) return true;
    }
    return false;
  }

  // Title sizes, tried in order until the steps fit; the last level is the floor.
  var LEVELS = [
    { title: 56, twoLineMin: 42, stepMin: 24, stepLines: 3 },
    { title: 46, twoLineMin: 38, stepMin: 24, stepLines: 3 },
    { title: 40, twoLineMin: 34, stepMin: 22, stepLines: 3 },
    { title: 36, twoLineMin: 32, stepMin: 22, stepLines: 2 },
  ];
  function fitLayout() {
    var visible = items.filter(function (item) { return !item.hidden; });
    for (var i = 0; i < LEVELS.length; i++) {
      var lv = LEVELS[i];
      fitText(el.title, { max: lv.title, min: 32, lines: 3, preferLines: 2, preferMin: lv.twoLineMin });
      if (fitSteps(visible, lv.stepMin, lv.stepLines)) return;
    }
    visible.forEach(function (item) { clamp(item.querySelector(".step-text"), 1); });
  }

  function render(props) {
    var placeholder = props === null;
    var p = placeholder ? PLACEHOLDER : props;
    root.setAttribute("data-state", placeholder ? "placeholder" : "ready");

    el.title.textContent = p.title;
    var n = p.steps.length;
    el.count.textContent = placeholder || n === 0 ? "" : n === 1 ? "1 step" : n + " steps";
    el.count.hidden = !el.count.textContent;

    items.forEach(function (item, i) {
      var value = p.steps[i];
      item.hidden = value === undefined;
      item.classList.toggle("is-last", i === n - 1);
      item.querySelector(".num").textContent = String(i + 1);
      item.querySelector(".step-text").textContent = value || "";
    });

    fitLayout();
  }

  render(null);

  // ---- runtime data channel ----
  function onCard(payload) {
    render(normalize(payload));
  }
  var registered = false;
  function registerChannel() {
    var hf = window.__hyperframes;
    if (registered || !hf || typeof hf.registerRuntimeDataHandler !== "function") return;
    hf.registerRuntimeDataHandler(CHANNEL, onCard);
    registered = true;
  }
  registerChannel();
  if (!registered) document.addEventListener("DOMContentLoaded", registerChannel);

  // ---- timeline: enter [0,0.7] · hold [0.7,4.7] · exit [4.7,5.1] ----
  var ENTER_END = 0.7;
  var HOLD_END = 4.7;
  var HALF = (HOLD_END - ENTER_END) / 2;
  var tl = gsap.timeline({ paused: true });
  tl.fromTo(
    "#st-card",
    { opacity: 0, y: 28, scale: 0.985 },
    { opacity: 1, y: 0, scale: 1, duration: 0.45, ease: "power3.out" },
    0,
  );
  tl.fromTo("#st-glow", { opacity: 0 }, { opacity: 0.6, duration: 0.6, ease: "sine.out" }, 0);
  tl.fromTo(
    ["#st-top", "#st-title"],
    { opacity: 0, y: 14 },
    { opacity: 1, y: 0, duration: 0.3, ease: "power2.out", stagger: 0.06 },
    0.1,
  );
  tl.fromTo(
    "#st-steps .step",
    { opacity: 0, y: 12 },
    { opacity: 1, y: 0, duration: 0.26, ease: "power2.out", stagger: 0.045 },
    0.26,
  );
  // Hold: the glow breathes 0.6 → 1 → 0.6 with sine.inOut, so value and velocity
  // match at both ends of the hold range and the loop point is invisible.
  tl.fromTo(
    "#st-glow",
    { opacity: 0.6 },
    { opacity: 1, duration: HALF, ease: "sine.inOut", immediateRender: false },
    ENTER_END,
  );
  tl.to("#st-glow", { opacity: 0.6, duration: HALF, ease: "sine.inOut" }, ENTER_END + HALF);
  tl.to(
    "#st-card",
    { opacity: 0, y: 16, duration: 0.4, ease: "power2.in" },
    HOLD_END,
  );
  // The runtime normally creates the registry first; guard so a runtime-less page does not throw.
  window.__timelines = window.__timelines || {};
  window.__timelines["steps"] = tl;
})();
