// Brightline Visual Pack 0.1.0 · template "lower_third": runtime data, text fitting and timeline.
// Loaded by index.html after GSAP; registers window.__timelines["lower_third"].
(function () {
  var CHANNEL = "card";
  var PLACEHOLDER = { title: "Brightline Support", subtitle: "" };

  var root = document.getElementById("root");
  var el = {
    title: document.getElementById("lt-title"),
    subtitle: document.getElementById("lt-subtitle"),
  };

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
      throw new TypeError("lower_third: runtime data must be an object of props");
    }
    if (!("title" in payload) && !("subtitle" in payload)) {
      throw new TypeError("lower_third: payload has neither title nor subtitle");
    }
    return { title: text(payload.title, 70), subtitle: text(payload.subtitle, 140) };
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
    for (size = o.max; size >= o.min; size -= 1) {
      node.style.fontSize = size + "px";
      if (fits(node, o.lines)) return true;
    }
    return false;
  }

  function render(props) {
    var placeholder = props === null;
    var p = placeholder ? PLACEHOLDER : props;
    root.setAttribute("data-state", placeholder ? "placeholder" : "ready");

    el.title.textContent = p.title;
    el.subtitle.textContent = p.subtitle;

    // Title: one line, 46 → 32 px, then ellipsis.
    if (!fitText(el.title, { max: 46, min: 32, lines: 1 })) {
      el.title.style.fontSize = "32px";
      clamp(el.title, 1);
    }
    // Subtitle: one line 28 → 22 px; else two lines 24 → 20 px; then ellipsis.
    if (!fitText(el.subtitle, { max: 28, min: 22, lines: 1 })) {
      if (!fitText(el.subtitle, { max: 24, min: 20, lines: 2 })) {
        el.subtitle.style.fontSize = "20px";
        clamp(el.subtitle, 2);
      }
    }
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

  // ---- timeline: enter [0,0.6] · hold [0.6,4.6] · exit [4.6,5.0] ----
  var ENTER_END = 0.6;
  var HOLD_END = 4.6;
  var HALF = (HOLD_END - ENTER_END) / 2;
  var tl = gsap.timeline({ paused: true });
  tl.fromTo(
    "#lt-strip",
    { opacity: 0, x: -32 },
    { opacity: 1, x: 0, duration: 0.45, ease: "power3.out" },
    0,
  );
  tl.fromTo(
    "#lt-accent",
    { scaleY: 0 },
    { scaleY: 1, duration: 0.4, ease: "power2.out" },
    0.08,
  );
  tl.fromTo("#lt-glow", { opacity: 0 }, { opacity: 0.6, duration: 0.5, ease: "sine.out" }, 0);
  tl.fromTo(
    "#lt-mark",
    { opacity: 0, scale: 0.8 },
    { opacity: 1, scale: 1, duration: 0.35, ease: "back.out(1.6)" },
    0.12,
  );
  tl.fromTo(
    ["#lt-kicker", "#lt-title", "#lt-subtitle"],
    { opacity: 0, y: 10 },
    { opacity: 1, y: 0, duration: 0.3, ease: "power2.out", stagger: 0.06 },
    0.16,
  );
  // Hold: the glow breathes 0.6 → 1 → 0.6 with sine.inOut, so value and velocity
  // match at both ends of the hold range and the loop point is invisible.
  tl.fromTo(
    "#lt-glow",
    { opacity: 0.6 },
    { opacity: 1, duration: HALF, ease: "sine.inOut", immediateRender: false },
    ENTER_END,
  );
  tl.to("#lt-glow", { opacity: 0.6, duration: HALF, ease: "sine.inOut" }, ENTER_END + HALF);
  tl.to(
    "#lt-strip",
    { opacity: 0, x: -16, duration: 0.4, ease: "power2.in" },
    HOLD_END,
  );
  // The runtime normally creates the registry first; guard so a runtime-less page does not throw.
  window.__timelines = window.__timelines || {};
  window.__timelines["lower_third"] = tl;
})();
