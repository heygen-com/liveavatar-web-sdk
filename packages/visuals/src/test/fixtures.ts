import type { PackSource } from "../compiler/compile";

/** Smallest byte strings that pass the compiler's checks (signature; an image's header and size). */
export const PNG = new Uint8Array([
  // Signature, then the IHDR chunk of a 1x1 RGBA image.
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44,
  0x52, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 0x1f, 0x15, 0xc4, 0x89,
]);
export const WOFF2 = new Uint8Array([0x77, 0x4f, 0x46, 0x32, 0, 1, 0, 0]);

export const BASE_PACK = {
  schema: 1,
  name: "test-pack",
  version: "1.0.0",
  templates: {
    card: {
      width: 720,
      height: 960,
      layouts: ["side"],
      props: {
        title: { type: "string", max_length: 40, required: true },
        items: { type: "string_list", max_items: 3, max_length: 60 },
        badge: { type: "string", max_length: 20 },
      },
    },
  },
};

export const BASE_HTML = `<div class="card" id="card">
  <h1 id="title" data-text="title" data-fit="48 24 2 32">Title</h1>
  <span class="badge" data-show="badge" data-text="badge" hidden></span>
  <ul class="items">
    <li class="item" data-repeat="items"><span data-text="."></span></li>
  </ul>
  <svg viewBox="0 0 10 10" aria-hidden="true"><path d="M0 0 L10 10" stroke="#fff" stroke-width="2" /></svg>
</div>`;

export const BASE_CSS = `#root { position: relative; width: 720px; height: 960px; }
[hidden] { display: none !important; }
.card { color: #fff; background: linear-gradient(160deg, #222 0%, #111 100%); }
.item:nth-child(2) { opacity: 0.8; }`;

export const BASE_TIMELINE = {
  duration: 5,
  segments: { enter: [0, 0.5], hold: [0.5, 4.5], exit: [4.5, 5] },
  tweens: [
    {
      target: "#card",
      at: 0,
      duration: 0.5,
      from: { opacity: 0, y: 20 },
      to: { opacity: 1, y: 0 },
      ease: "power3.out",
    },
    {
      target: ".item",
      at: 0.2,
      duration: 0.3,
      from: { opacity: 0 },
      to: { opacity: 1 },
    },
    {
      target: "#card",
      at: 4.5,
      duration: 0.5,
      to: { opacity: 0 },
      ease: "power2.in",
    },
  ],
};

export interface SourceOverrides {
  pack?: unknown;
  html?: string;
  css?: string;
  timeline?: unknown;
  assets?: Record<string, Uint8Array>;
  extraTemplates?: PackSource["templates"];
}

/** A valid in-memory source pack with one template, `card`, with parts replaced. */
export function makeSource(overrides: SourceOverrides = {}): PackSource {
  return {
    packJson: JSON.stringify(overrides.pack ?? BASE_PACK),
    templates: {
      card: {
        html: overrides.html ?? BASE_HTML,
        css: overrides.css ?? BASE_CSS,
        timeline: JSON.stringify(overrides.timeline ?? BASE_TIMELINE),
      },
      ...overrides.extraTemplates,
    },
    assets: overrides.assets ?? { "logo.png": PNG, "inter.woff2": WOFF2 },
  };
}
