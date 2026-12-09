// Brightline Visual Pack 0.1.0 · template "product_card": runtime data, text fitting and timeline.
// Loaded by index.html after GSAP; registers window.__timelines["product_card"].
(function () {
  var CHANNEL = "card";
  var MAX_FEATURES = 4;
  var PLACEHOLDER = {
    eyebrow: "Brightline",
    name: "Plan details",
    price: "",
    period: "",
    features: ["", "", ""],
    badge: "",
  };

  var root = document.getElementById("root");
  var el = {
    badge: document.getElementById("pc-badge"),
    eyebrow: document.getElementById("pc-eyebrow"),
    name: document.getElementById("pc-name"),
    priceRow: document.getElementById("pc-price-row"),
    price: document.getElementById("pc-price"),
    period: document.getElementById("pc-period"),
    features: document.getElementById("pc-features"),
  };
  var items = Array.prototype.slice.call(el.features.querySelectorAll(".feature"));

  // Tick icons are static chrome, built once with DOM APIs.
  var SVG_NS = "http://www.w3.org/2000/svg";
  items.forEach(function (item) {
    var svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 18 18");
    svg.setAttribute("aria-hidden", "true");
    var path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", "M4 9.5 L7.5 13 L14 5.5");
    path.setAttribute("fill", "none");
    path.setAttribute("stroke", "#f6b349");
    path.setAttribute("stroke-width", "2.4");
    path.setAttribute("stroke-linecap", "round");
    path.setAttribute("stroke-linejoin", "round");
    svg.appendChild(path);
    item.querySelector(".tick").appendChild(svg);
  });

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
      throw new TypeError("product_card: runtime data must be an object of props");
    }
    var known = ["eyebrow", "name", "price", "period", "features", "badge"];
    if (!known.some(function (k) { return k in payload; })) {
      throw new TypeError("product_card: payload has none of " + known.join(", "));
    }
    var features = Array.isArray(payload.features) ? payload.features : [];
    return {
      eyebrow: text(payload.eyebrow, 40),
      name: text(payload.name, 60),
      price: text(payload.price, 24),
      period: text(payload.period, 60),
      badge: text(payload.badge, 32),
      features: features
        .map(function (f) { return text(f, 120); })
        .filter(function (f) { return f.length > 0; })
        .slice(0, MAX_FEATURES),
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
    var oneLineMin = o.oneLineMin || o.max;
    if (o.lines > 1 && oneLineMin < o.max) {
      for (size = o.max; size >= oneLineMin; size -= 2) {
        node.style.fontSize = size + "px";
        if (fits(node, 1)) return;
      }
    }
    for (size = o.max; size >= o.min; size -= 2) {
      node.style.fontSize = size + "px";
      if (fits(node, o.lines)) return;
    }
    node.style.fontSize = o.min + "px";
    clamp(node, o.lines);
  }
  // Period sits beside the price on one line; if it needs more, it moves below the price
  // (full width, up to two lines).
  function fitPeriod(max) {
    el.priceRow.classList.remove("stacked");
    unclamp(el.period);
    for (var size = max; size >= 22; size -= 2) {
      el.period.style.fontSize = size + "px";
      if (fits(el.period, 1)) return;
    }
    el.priceRow.classList.add("stacked");
    fitText(el.period, { max: max, min: 20, lines: 2 });
  }
  // Layout bottom of a list's visible items. offsetTop/offsetHeight ignore the GSAP
  // transforms on the items, so the result is the same at any timeline position.
  function listBottom(list, visible) {
    var bottom = 0;
    visible.forEach(function (item) {
      bottom = Math.max(bottom, item.offsetTop + item.offsetHeight);
    });
    return bottom;
  }
  function listFits(list, visible) {
    return listBottom(list, visible) <= list.clientHeight + 1;
  }
  // Features: 30 → minSize px, two lines each. Returns false if they still overflow.
  function fitFeatures(visible, minSize) {
    var texts = visible.map(function (item) { return item.querySelector(".feature-text"); });
    for (var size = 30; size >= minSize; size -= 1) {
      texts.forEach(function (t) {
        unclamp(t);
        t.style.fontSize = size + "px";
        if (!fits(t, 2)) clamp(t, 2);
      });
      if (listFits(el.features, visible)) return true;
    }
    return false;
  }

  // Header sizes, tried in order until the features fit; the last level is the floor.
  var LEVELS = [
    { name: 80, nameOneLine: 60, price: 88, period: 28, featureMin: 24 },
    { name: 66, nameOneLine: 52, price: 68, period: 26, featureMin: 24 },
    { name: 52, nameOneLine: 44, price: 56, period: 24, featureMin: 22 },
  ];
  function fitLayout() {
    var visible = items.filter(function (item) { return !item.hidden; });
    for (var i = 0; i < LEVELS.length; i++) {
      var lv = LEVELS[i];
      fitText(el.name, { max: lv.name, min: 40, lines: 2, oneLineMin: lv.nameOneLine });
      fitText(el.price, { max: lv.price, min: 44, lines: 1 });
      fitPeriod(lv.period);
      if (fitFeatures(visible, lv.featureMin)) return;
    }
    visible.forEach(function (item) { clamp(item.querySelector(".feature-text"), 1); });
  }

  function fitBadge() {
    el.badge.removeAttribute("data-layout-allow-overflow");
    for (var size = 19; size >= 15; size -= 1) {
      el.badge.style.fontSize = size + "px";
      if (el.badge.scrollWidth <= el.badge.clientWidth + 1) return;
    }
    el.badge.setAttribute("data-layout-allow-overflow", "");
  }

  function render(props) {
    var placeholder = props === null;
    var p = placeholder ? PLACEHOLDER : props;
    root.setAttribute("data-state", placeholder ? "placeholder" : "ready");

    el.eyebrow.textContent = p.eyebrow;
    el.name.textContent = p.name;
    el.price.textContent = p.price;
    el.period.textContent = p.period;
    el.badge.textContent = p.badge;
    el.badge.hidden = !p.badge;
    el.priceRow.hidden = !p.price && !p.period;

    document.getElementById("pc-divider").hidden = p.features.length === 0;
    items.forEach(function (item, i) {
      var value = p.features[i];
      item.hidden = value === undefined;
      item.querySelector(".feature-text").textContent = value || "";
    });

    fitBadge();
    fitText(el.eyebrow, { max: 22, min: 16, lines: 1 });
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
    "#pc-card",
    { opacity: 0, y: 28, scale: 0.985 },
    { opacity: 1, y: 0, scale: 1, duration: 0.45, ease: "power3.out" },
    0,
  );
  tl.fromTo("#pc-glow", { opacity: 0 }, { opacity: 0.6, duration: 0.6, ease: "sine.out" }, 0);
  tl.fromTo(
    ["#pc-top", "#pc-eyebrow", "#pc-name", "#pc-price-row"],
    { opacity: 0, y: 14 },
    { opacity: 1, y: 0, duration: 0.3, ease: "power2.out", stagger: 0.05 },
    0.1,
  );
  tl.fromTo(
    "#pc-divider",
    { scaleX: 0 },
    { scaleX: 1, duration: 0.35, ease: "power2.out" },
    0.25,
  );
  tl.fromTo(
    "#pc-features .feature",
    { opacity: 0, x: -12 },
    { opacity: 1, x: 0, duration: 0.28, ease: "power2.out", stagger: 0.04 },
    0.3,
  );
  // Hold: the glow breathes 0.6 → 1 → 0.6 with sine.inOut, so value and velocity
  // match at both ends of the hold range and the loop point is invisible.
  tl.fromTo(
    "#pc-glow",
    { opacity: 0.6 },
    { opacity: 1, duration: HALF, ease: "sine.inOut", immediateRender: false },
    ENTER_END,
  );
  tl.to("#pc-glow", { opacity: 0.6, duration: HALF, ease: "sine.inOut" }, ENTER_END + HALF);
  tl.to(
    "#pc-card",
    { opacity: 0, y: 16, duration: 0.4, ease: "power2.in" },
    HOLD_END,
  );
  // The runtime normally creates the registry first; guard so a runtime-less page does not throw.
  window.__timelines = window.__timelines || {};
  window.__timelines["product_card"] = tl;
})();
