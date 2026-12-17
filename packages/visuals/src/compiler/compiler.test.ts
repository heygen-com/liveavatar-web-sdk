// @vitest-environment node
import { mkdtemp, readFile, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { compilePackSource, scriptSafeJson, sha256Hex } from "./compile";
import { PackCompileError } from "./errors";
import { compilePack, readPackDir } from "./fs";
import {
  BASE_CSS,
  BASE_HTML,
  BASE_PACK,
  BASE_TIMELINE,
  makeSource,
  PNG,
  type SourceOverrides,
} from "../test/fixtures";
import type { HostedManifest } from "../types";

const EXAMPLE = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../test/fixtures/brightline-support",
);

function rejection(overrides: SourceOverrides): PackCompileError {
  try {
    compilePackSource(makeSource(overrides));
  } catch (error) {
    expect(error).toBeInstanceOf(PackCompileError);
    return error as PackCompileError;
  }
  throw new Error("the compiler accepted the pack");
}

const html = (body: string): SourceOverrides => ({
  html: `${BASE_HTML}\n${body}`,
});
const css = (extra: string): SourceOverrides => ({
  css: `${BASE_CSS}\n${extra}`,
});
const timeline = (patch: Record<string, unknown>): SourceOverrides => ({
  timeline: { ...BASE_TIMELINE, ...patch },
});
const tween = (patch: Record<string, unknown>): SourceOverrides =>
  timeline({
    tweens: [
      ...BASE_TIMELINE.tweens,
      { target: "#card", at: 1, duration: 1, to: { opacity: 1 }, ...patch },
    ],
  });
const templateDef = (patch: Record<string, unknown>): SourceOverrides => ({
  pack: {
    ...BASE_PACK,
    templates: { card: { ...BASE_PACK.templates.card, ...patch } },
  },
});
const bigPng = (bytes: number): Uint8Array => {
  const png = new Uint8Array(bytes);
  png.set(PNG);
  return png;
};

describe("compiler: accepted packs", () => {
  it("compiles a template into the exact v1 shape", () => {
    const { files, manifest } = compilePackSource(makeSource());
    const out = files["templates/card.html"]!;
    expect(
      out.startsWith(
        '<!doctype html>\n<html><head>\n<meta charset="utf-8">\n<style>\n',
      ),
    ).toBe(true);
    expect(out).toContain(
      '<script type="application/json" id="hf-visual-spec">{"template":"card",',
    );
    expect(out).toContain(
      '<div id="root" data-composition-id="card" data-start="0" data-width="720" data-height="960" data-duration="5">',
    );
    expect(out.endsWith("</div>\n</body></html>\n")).toBe(true);
    expect(out.match(/<script/g)).toHaveLength(1);
    const spec = JSON.parse(
      /id="hf-visual-spec">(.*?)<\/script>/.exec(out)![1]!,
    );
    expect(Object.keys(spec)).toEqual([
      "template",
      "width",
      "height",
      "props",
      "timeline",
    ]);
    expect([spec.width, spec.height]).toEqual([720, 960]);
    expect(spec.timeline.segments).toEqual(BASE_TIMELINE.segments);
    expect(manifest).toMatchObject({
      schema: 1,
      pack_id: "vp_testpack",
      version: "1.0.0",
      runtime: "1",
      templates: {
        card: {
          file: "templates/card.html",
          sha256: sha256Hex(out),
          width: 720,
          height: 960,
          layouts: ["side"],
          data_channel: "card",
          segments: BASE_TIMELINE.segments,
          props: BASE_PACK.templates.card.props,
        },
      },
    });
  });

  it("is deterministic", () => {
    expect(compilePackSource(makeSource())).toEqual(
      compilePackSource(makeSource()),
    );
  });

  it("inlines images and fonts as data: URLs and puts @font-face first", () => {
    const { files } = compilePackSource(
      makeSource({
        html: `${BASE_HTML}<img src="assets/logo.png" alt="Logo" width="40" height="40">`,
        css: `${BASE_CSS}\n.card { background-image: url("assets/logo.png"); }\n@font-face { font-family: Inter; src: url(assets/inter.woff2) format("woff2"); font-display: block; }`,
      }),
    );
    const out = files["templates/card.html"]!;
    const png = `data:image/png;base64,${Buffer.from(PNG).toString("base64")}`;
    expect(out).toContain(`<img src="${png}"`);
    expect(out).toContain(`background-image:url(${png})`);
    expect(out).toMatch(
      /<style>\n@font-face\{font-family:Inter;src:url\(data:font\/woff2;base64,/,
    );
    expect(out).not.toContain("assets/");
  });

  it("drops comments from the template", () => {
    const { files } = compilePackSource(
      makeSource({ html: `<!-- note -->${BASE_HTML}` }),
    );
    expect(files["templates/card.html"]).not.toContain("<!--");
  });

  it("escapes JSON for a script element", () => {
    expect(scriptSafeJson({ a: "</script><!--&\u2028" })).toBe(
      '{"a":"\\u003c/script\\u003e\\u003c!--\\u0026\\u2028"}',
    );
  });

  it("accepts the Brightline example pack", async () => {
    const pack = compilePackSource(await readPackDir(EXAMPLE));
    expect(Object.keys(pack.manifest.templates)).toEqual([
      "product_card",
      "steps",
      "lower_third",
      "spotlight",
    ]);
    for (const [id, entry] of Object.entries(pack.manifest.templates)) {
      expect(sha256Hex(pack.files[entry.file]!)).toBe(entry.sha256);
      expect(pack.files[entry.file]).toContain(`data-composition-id="${id}"`);
    }
  });

  it("writes templates/<id>.html and manifest.json", async () => {
    const out = await mkdtemp(path.join(tmpdir(), "visual-pack-"));
    const pack = await compilePack(EXAMPLE, out, { packId: "vp_test" });
    const manifest = JSON.parse(
      await readFile(path.join(out, "manifest.json"), "utf8"),
    ) as HostedManifest;
    expect(manifest.pack_id).toBe("vp_test");
    const file = await readFile(path.join(out, "templates/steps.html"), "utf8");
    expect(sha256Hex(file)).toBe(manifest.templates.steps!.sha256);
    expect(manifest).toEqual(pack.manifest);
  });

  it("refuses unexpected files in a template directory", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "visual-src-"));
    const tdir = path.join(dir, "templates/card");
    await mkdir(tdir, { recursive: true });
    await writeFile(path.join(dir, "pack.json"), JSON.stringify(BASE_PACK));
    await writeFile(path.join(tdir, "template.html"), BASE_HTML);
    await writeFile(path.join(tdir, "template.css"), BASE_CSS);
    await writeFile(
      path.join(tdir, "timeline.json"),
      JSON.stringify(BASE_TIMELINE),
    );
    await writeFile(path.join(tdir, "template.js"), "alert(1)");
    await expect(readPackDir(dir)).rejects.toThrow(
      /template\.js: unexpected file/,
    );
  });
});

/** Inputs the compiler must refuse, with the problem it must name. */
const REJECTED: Array<[string, SourceOverrides, RegExp]> = [
  // Elements
  [
    "script element",
    html("<script>alert(1)</script>"),
    /<script> is not allowed/,
  ],
  [
    "iframe",
    html('<iframe src="https://example.com"></iframe>'),
    /<iframe> is not allowed/,
  ],
  ["object", html('<object data="x.swf"></object>'), /<object> is not allowed/],
  ["embed", html('<embed src="x">'), /<embed> is not allowed/],
  [
    "link stylesheet",
    html('<link rel="stylesheet" href="https://example.com/x.css">'),
    /<link> is not allowed/,
  ],
  ["base", html('<base href="https://example.com/">'), /<base> is not allowed/],
  [
    "meta refresh",
    html('<meta http-equiv="refresh" content="0;url=https://example.com">'),
    /<meta> is not allowed/,
  ],
  [
    "style element in the body",
    html("<style>@import url(x.css);</style>"),
    /<style> is not allowed/,
  ],
  ["anchor", html('<a href="https://example.com">x</a>'), /<a> is not allowed/],
  [
    "form controls",
    html(
      '<form action="https://example.com"><input name="q"><button>go</button></form>',
    ),
    /<form> is not allowed/,
  ],
  [
    "template element",
    html("<template><script>alert(1)</script></template>"),
    /<template> is not allowed/,
  ],
  ["svg use", html('<svg><use href="#a"></use></svg>'), /<use> is not allowed/],
  [
    "svg foreignObject",
    html("<svg><foreignObject><div>x</div></foreignObject></svg>"),
    /<foreignObject> is not allowed/,
  ],
  [
    "svg image",
    html('<svg><image href="https://example.com/x.png"></image></svg>'),
    /<image> is not allowed/,
  ],
  [
    "svg animate",
    html('<svg><animate attributeName="opacity" to="0"></animate></svg>'),
    /<animate> is not allowed/,
  ],
  [
    "svg set",
    html('<svg><set attributeName="x" to="1"></set></svg>'),
    /<set> is not allowed/,
  ],
  ["math", html("<math><mi>x</mi></math>"), /<math> is not allowed/],
  [
    "video",
    html('<video src="https://example.com/v.mp4"></video>'),
    /<video> is not allowed/,
  ],
  ["canvas", html("<canvas></canvas>"), /<canvas> is not allowed/],
  [
    "body tag (dropped by the parser)",
    html('<body onload="alert(1)">'),
    /<body> is not allowed/,
  ],
  [
    "unknown custom element",
    html("<x-widget></x-widget>"),
    /<x-widget> is not allowed/,
  ],
  [
    "conditional comment",
    html("<!--[if IE]><p>x</p><![endif]-->"),
    /conditional comments are not allowed/,
  ],
  [
    "processing instruction",
    html('<?xml-stylesheet href="https://example.com/x.css"?>'),
    /processing instructions are not allowed/,
  ],
  // Attributes
  [
    "event handler",
    html('<div onclick="alert(1)"></div>'),
    /attribute "onclick" is not allowed/,
  ],
  [
    "img onerror",
    html('<img src="assets/logo.png" onerror="alert(1)">'),
    /attribute "onerror" is not allowed/,
  ],
  [
    "style attribute",
    html('<div style="color:red"></div>'),
    /attribute "style" is not allowed/,
  ],
  [
    "style attribute with url()",
    html('<div style="background:url(https://example.com/x)"></div>'),
    /value is not allowed/,
  ],
  [
    "href on an allowed element",
    html('<span href="https://example.com">x</span>'),
    /attribute "href" is not allowed/,
  ],
  [
    "xlink:href on svg",
    html(
      '<svg><path d="M0 0" xlink:href="https://example.com/x"></path></svg>',
    ),
    /"xlink:href" is not allowed/,
  ],
  [
    "svg paint server url()",
    html('<svg><path d="M0 0" fill="url(#g)"></path></svg>'),
    /value is not allowed/,
  ],
  [
    "svg event handler",
    html('<svg onload="alert(1)"></svg>'),
    /attribute "onload" is not allowed/,
  ],
  [
    "external image",
    html('<img src="https://example.com/x.png">'),
    /reference a file in assets/,
  ],
  [
    "protocol-relative image",
    html('<img src="//example.com/x.png">'),
    /reference a file in assets/,
  ],
  [
    "path traversal in an asset",
    html('<img src="assets/../pack.json">'),
    /reference a file in assets/,
  ],
  [
    "svg data: image",
    html('<img src="data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=">'),
    /inline images must be base64/,
  ],
  [
    "data: image whose bytes are not the declared type",
    html('<img src="data:image/png;base64,PHN2Zz48L3N2Zz4=">'),
    /inline image: content is not a image\/png file/,
  ],
  [
    "srcset",
    html('<img src="assets/logo.png" srcset="https://example.com/x.png 2x">'),
    /attribute "srcset" is not allowed/,
  ],
  [
    "src outside img",
    html('<div src="assets/logo.png"></div>'),
    /attribute "src" is not allowed/,
  ],
  [
    "unknown data attribute",
    html('<div data-composition-id="x"></div>'),
    /"data-composition-id" is not allowed/,
  ],
  [
    "tabindex",
    html('<div tabindex="0"></div>'),
    /attribute "tabindex" is not allowed/,
  ],
  [
    "duplicate attribute",
    html('<div class="a" class="b"></div>'),
    /duplicate-attribute/,
  ],
  [
    "self-closing div",
    html("<div/>"),
    /non-void-html-element-start-tag-with-trailing-solidus/,
  ],
  ["reserved id", html('<div id="root"></div>'), /id "root" is reserved/],
  [
    "spec block id",
    html('<div id="hf-visual-spec"></div>'),
    /id "hf-visual-spec" is reserved/,
  ],
  ["duplicate id", html('<div id="card"></div>'), /duplicate id "card"/],
  // Bindings
  [
    "binding to an unknown prop",
    html('<div data-text="nope"></div>'),
    /names no prop/,
  ],
  [
    'data-text="." outside a repeat',
    html('<div data-text="."></div>'),
    /only allowed as data-text in a data-repeat row/,
  ],
  [
    "data-repeat on a string prop",
    html('<div data-repeat="title"></div>'),
    /data-repeat needs a string_list prop/,
  ],
  [
    "data-text on a list prop",
    html('<div data-text="items"></div>'),
    /data-text needs a string prop/,
  ],
  [
    "data-text over child elements",
    html('<div data-text="title"><b>x</b></div>'),
    /can only hold text/,
  ],
  [
    "ids inside a repeat row",
    html('<ul><li data-repeat="items"><span id="row"></span></li></ul>'),
    /can't have ids/,
  ],
  [
    "more rows than max_items",
    html(`<ul>${'<li data-repeat="items"></li>'.repeat(4)}</ul>`),
    /more data-repeat="items" rows than its max_items/,
  ],
  [
    "nested repeat",
    html('<ul><li data-repeat="items"><i data-repeat="items"></i></li></ul>'),
    /can't be nested/,
  ],
  [
    "data-fit min above max",
    html('<div data-fit="10 20 2"></div>'),
    /need 1 <= min <= max/,
  ],
  [
    "data-fit not numbers",
    html('<div data-fit="big small"></div>'),
    /data-fit must be/,
  ],
  // CSS
  [
    "@import",
    css("@import url(https://example.com/x.css);"),
    /@import is not allowed/,
  ],
  [
    "external background image",
    css(".a { background-image: url(https://example.com/x.png); }"),
    /reference a file in assets/,
  ],
  [
    "url() in another property",
    css(".a { color: url(assets/logo.png); }"),
    /url\(\) is only allowed in background-image/,
  ],
  [
    "font file as an image",
    css(".a { background-image: url(assets/inter.woff2); }"),
    /is a font, a image is needed/,
  ],
  [
    "external font",
    css(
      "@font-face { font-family: X; src: url(https://example.com/x.woff2); }",
    ),
    /reference a file in assets/,
  ],
  [
    "image as a font",
    css(
      '@font-face { font-family: X; src: url(assets/logo.png) format("woff2"); }',
    ),
    /is a image, a font is needed/,
  ],
  [
    "behavior",
    css(".a { behavior: url(x.htc); }"),
    /"behavior" is not allowed/,
  ],
  [
    "expression()",
    css(".a { width: expression(alert(1)); }"),
    /expression\(\) is not allowed/,
  ],
  [
    "-moz-binding",
    css(".a { -moz-binding: url(x.xml#b); }"),
    /-moz-binding is not allowed/,
  ],
  [
    "attr()",
    css(".a::after { content: attr(data-text); }"),
    /attr\(\) is not allowed/,
  ],
  [
    "image-set()",
    css('.a { background-image: image-set("assets/logo.png" 1x); }'),
    /image-set\(\) is not allowed/,
  ],
  [
    "cross-fade()",
    css(".a { background-image: cross-fade(url(a.png), url(b.png), 50%); }"),
    /cross-fade\(\) is not allowed/,
  ],
  [
    "element()",
    css(".a { background: element(#card); }"),
    /element\(\) is not allowed/,
  ],
  [
    "javascript: URL",
    css(".a { background: url(javascript:alert(1)); }"),
    /javascript: is not allowed/,
  ],
  [
    "backslash escape",
    css(".a { color: \\72 ed; }"),
    /backslash escapes are not allowed/,
  ],
  [
    "markup in CSS",
    css(".a { color: red; } </style><script>alert(1)</script>"),
    /"<" is not allowed in CSS/,
  ],
  [
    "attribute selector with a value",
    css('.a[data-text="title"] { color: red; }'),
    /attribute selectors with a value are not allowed/,
  ],
  [
    "attribute prefix selector",
    css('[class^="ca"] { color: red; }'),
    /attribute selectors with a value are not allowed/,
  ],
  [
    "@keyframes",
    css("@keyframes spin { from { opacity: 0; } to { opacity: 1; } }"),
    /@keyframes is not allowed/,
  ],
  [
    "@supports",
    css("@supports (display: grid) { .a { display: grid; } }"),
    /@supports is not allowed/,
  ],
  [
    "@namespace",
    css("@namespace svg url(http://www.w3.org/2000/svg);"),
    /url\(\)|@namespace is not allowed/,
  ],
  [
    "@layer",
    css("@layer base { .a { color: red; } }"),
    /@layer is not allowed/,
  ],
  [
    "@property",
    css(
      "@property --x { syntax: '<length>'; inherits: false; initial-value: 0px; }",
    ),
    /not allowed/,
  ],
  [
    "@container",
    css("@container (min-width: 10px) { .a { color: red; } }"),
    /@container is not allowed/,
  ],
  ["@page", css("@page { margin: 0; }"), /@page is not allowed/],
  [
    "@media print",
    css("@media print { .a { color: red; } }"),
    /media type "print" is not allowed/,
  ],
  [
    "@media feature outside the list",
    css("@media (prefers-color-scheme: dark) { .a { color: red; } }"),
    /media feature "prefers-color-scheme" is not allowed/,
  ],
  [
    "animation property",
    css(".a { animation: spin 1s infinite; }"),
    /property "animation" is not allowed/,
  ],
  [
    "cursor with url()",
    css(".a { cursor: url(x.cur), auto; }"),
    /property "cursor" is not allowed/,
  ],
  ["filter url()", css(".a { filter: url(#f); }"), /url\(\) is only allowed/],
  [
    "filter function outside the list",
    css(".a { filter: opacity(0.5); }"),
    /opacity\(\) is not allowed/,
  ],
  [
    "clip-path url()",
    css(".a { clip-path: url(#c); }"),
    /url\(\) is only allowed/,
  ],
  [
    "custom property",
    css(":root { --bg: url(assets/logo.png); }"),
    /custom properties are not allowed/,
  ],
  ["var()", css(".a { color: var(--x); }"), /var\(\) is not allowed/],
  [
    "local() font",
    css('@font-face { font-family: X; src: local("Arial"); }'),
    /local\(\) is not allowed/,
  ],
  [
    "gradient outside backgrounds",
    css(".a { border-color: linear-gradient(red, blue); }"),
    /linear-gradient\(\) is not allowed in border-color/,
  ],
  [
    "transform function outside transform",
    css(".a { width: translate(10px); }"),
    /translate\(\) is not allowed in width/,
  ],
  [
    "shape function outside clip-path",
    css(".a { filter: circle(10px); }"),
    /circle\(\) is not allowed in filter/,
  ],
  [
    "url() in the background shorthand",
    css(".a { background: url(assets/logo.png); }"),
    /url\(\) is only allowed in background-image/,
  ],
  [
    "content with a counter",
    css(".a::before { content: counter(step); }"),
    /content may only be strings, none or normal/,
  ],
  [
    "type selector outside the allowlist",
    css("video { display: none; }"),
    /type selector "video" is not an allowed element/,
  ],
  [":has()", css(".a:has(.b) { color: red; }"), /:has is not allowed/],
  [
    "reserved hf- id",
    html('<div id="hf-runtime"></div>'),
    /id "hf-runtime" is reserved/,
  ],
  [
    "markup in an attribute value",
    html('<div class="a" aria-label="<img src=x>"></div>'),
    /value is not allowed/,
  ],
  [
    "block element inside a heading",
    html("<h2><section>x</section></h2>"),
    /can't be inside <p>\/<h1>-<h4>/,
  ],
  [
    "li outside a list",
    html("<div><li>x</li></div>"),
    /<li> must be a child of <ul> or <ol>/,
  ],
  [
    "div inside a list",
    html("<ul><div>x</div></ul>"),
    /<ul> may only contain <li>/,
  ],
  [
    "text inside a list",
    html("<ul>loose<li>x</li></ul>"),
    /text is not allowed directly in <ul>/,
  ],
  [
    "nested svg",
    html('<svg viewBox="0 0 1 1"><svg></svg></svg>'),
    /<svg> can't be nested/,
  ],
  [
    "text inside svg",
    html("<svg><g>label</g></svg>"),
    /text is not allowed directly in <g>/,
  ],
  [
    'data-show="."',
    html('<ul><li data-repeat="items" data-show="."></li></ul>'),
    /only allowed as data-text in a data-repeat row/,
  ],
  [
    "required on a list prop",
    templateDef({
      props: {
        items: {
          type: "string_list",
          max_items: 2,
          max_length: 9,
          required: true,
        },
      },
    }),
    /unknown key "required"/,
  ],
  [
    "upper-case prop name",
    templateDef({ props: { Title: { type: "string", max_length: 9 } } }),
    /prop names must match/,
  ],
  [
    "timeline over 120 s",
    timeline({
      duration: 121,
      segments: { enter: [0, 1], hold: [1, 120], exit: [120, 121] },
    }),
    /duration: must be a number of seconds in \(0, 120\]/,
  ],
  [
    "HTML width with a unit",
    html('<img src="assets/logo.png" width="40px">'),
    /must be a whole number/,
  ],
  [
    "unknown function",
    css(".a { width: env(safe-area-inset-top); }"),
    /env\(\) is not allowed/,
  ],
  [
    "nested rule",
    css(".a { color: red; .b { color: blue; } }"),
    /only declarations are allowed inside a rule|nested rules/,
  ],
  [
    "pseudo-class outside the list",
    css(".a:hover { color: red; }"),
    /:hover is not allowed/,
  ],
  ["CSS syntax error", css(".a { color red }"), /CSS syntax error/],
  ["stray CSS input", css(".a { width: 10px 20px) }"), /CSS syntax error/],
  // Timeline
  [
    "complex target selector",
    tween({ target: "#card > .item" }),
    /must be one #id or \.class selector/,
  ],
  [
    "tag target",
    tween({ target: "div" }),
    /must be one #id or \.class selector/,
  ],
  [
    "target with no element",
    tween({ target: "#missing" }),
    /matches no element/,
  ],
  [
    "non-animatable property",
    tween({ to: { backgroundColor: 1 } }),
    /"backgroundColor" is not animatable/,
  ],
  ["string value", tween({ to: { opacity: "1" } }), /must be a finite number/],
  [
    "ease outside the list",
    tween({ ease: "elastic.out(1, 0.3)" }),
    /ease: must be one of/,
  ],
  [
    "callback key",
    tween({ onComplete: "alert(1)" }),
    /unknown key "onComplete"/,
  ],
  [
    "repeat above 20",
    tween({ repeat: 21, duration: 0.1 }),
    /repeat: must be an integer from 0 to 20/,
  ],
  [
    "tween past the end",
    tween({ at: 4.8, duration: 0.5 }),
    /after the timeline's duration/,
  ],
  [
    "segments that do not tile",
    timeline({
      segments: { enter: [0, 0.5], hold: [0.6, 4.5], exit: [4.5, 5] },
    }),
    /must tile/,
  ],
  [
    "missing exit segment",
    timeline({ segments: { enter: [0, 0.5], hold: [0.5, 5] } }),
    /segments\.exit/,
  ],
  [
    "too many tweens",
    timeline({
      tweens: Array.from({ length: 201 }, () => ({
        target: "#card",
        at: 0,
        duration: 0.1,
        to: { opacity: 1 },
      })),
    }),
    /at most 200 tweens/,
  ],
  // pack.json and limits
  [
    "template id with a path",
    {
      pack: {
        ...BASE_PACK,
        templates: { "../card": BASE_PACK.templates.card },
      },
    },
    /template ids must match/,
  ],
  [
    "layout the SDK cannot place",
    templateDef({ layouts: ["corner_badge"] }),
    /layouts: must be 1-3 unique layouts from "side", "lower_third", "full"/,
  ],
  [
    "repeated layout",
    templateDef({ layouts: ["side", "side"] }),
    /layouts: must be 1-3 unique layouts/,
  ],
  [
    "no layouts",
    templateDef({ layouts: [] }),
    /layouts: must be 1-3 unique layouts/,
  ],
  [
    "prop type outside the list",
    templateDef({ props: { title: { type: "html", max_length: 10 } } }),
    /must be "string" or "string_list"/,
  ],
  [
    "prop without max_length",
    templateDef({ props: { title: { type: "string" } } }),
    /max_length: must be an integer/,
  ],
  [
    "bad version",
    { pack: { ...BASE_PACK, version: "1.0" } },
    /version: must be MAJOR\.MINOR\.PATCH/,
  ],
  [
    "unknown pack key",
    { pack: { ...BASE_PACK, scripts: ["x.js"] } },
    /unknown key "scripts"/,
  ],
  [
    "too many templates",
    {
      pack: {
        ...BASE_PACK,
        templates: Object.fromEntries(
          Array.from({ length: 13 }, (_, i) => [
            `t${i}`,
            BASE_PACK.templates.card,
          ]),
        ),
      },
    },
    /at most 12 templates/,
  ],
  [
    "undeclared template directory",
    { extraTemplates: { extra: { html: "", css: "", timeline: "{}" } } },
    /not declared in pack\.json/,
  ],
  [
    "asset with a disallowed type",
    {
      assets: {
        "logo.png": PNG,
        "x.svg": new TextEncoder().encode("<svg></svg>"),
      },
    },
    /assets must be \.woff2, \.png, \.jpg or \.webp/,
  ],
  [
    "asset whose content is not its type",
    { assets: { "logo.png": new TextEncoder().encode("<svg></svg>") } },
    /content is not a image\/png file/,
  ],
  [
    "missing asset",
    html('<img src="assets/nope.png">'),
    /assets\/nope\.png does not exist/,
  ],
  [
    "compiled file over 1.5 MB",
    {
      html: `${BASE_HTML}<img src="assets/big.png">`,
      assets: { "big.png": bigPng(1_200_000) },
    },
    /compiled file is \d+ bytes; at most 1572864/,
  ],
  [
    "more than 1,500 elements",
    html(`<div>${"<span></span>".repeat(1500)}</div>`),
    /elements; at most 1493/,
  ],
];

describe("compiler: rejected inputs", () => {
  it("has at least 30 cases", () => {
    expect(REJECTED.length).toBeGreaterThanOrEqual(30);
  });

  it.each(REJECTED)("refuses %s", (_name, overrides, message) => {
    const error = rejection(overrides);
    expect(error.issues.map((i) => i.message).join("\n")).toMatch(message);
  });
});

describe("compiler: the word behavior", () => {
  // The IE `behavior` property is refused because it is not allowlisted (and so is its url()),
  // but the word itself is ordinary text in class names, font names and strings.
  it.each([
    ".behavior-tips { color: red; }",
    '.card { font-family: "Behavior Sans", sans-serif; }',
    '.card::before { content: "Behavior"; }',
  ])("accepts %s", (extra) => {
    expect(() => compilePackSource(makeSource(css(extra)))).not.toThrow();
  });
});

describe("compiler: smallest text size (textPx)", () => {
  const textPx = (overrides: SourceOverrides = {}): number | null =>
    compilePackSource(makeSource(overrides)).textPx.card ?? null;

  it("counts data-fit minimums: long text shrinks down to them", () => {
    expect(textPx()).toBe(24);
  });

  it("counts px font sizes in font-size and font", () => {
    expect(textPx(css(".badge { font-size: 14px; }"))).toBe(14);
    expect(
      textPx(css(".badge { font: italic 700 13px/1.2 Georgia, serif; }")),
    ).toBe(13);
  });

  it("does not count line heights, relative units or zero", () => {
    expect(
      textPx(
        css(
          ".badge { font: 30px/8px serif; } .item { font-size: 50%; } .card { font-size: 0.5em; } svg { font-size: 0px; }",
        ),
      ),
    ).toBe(24);
  });

  it("is null when the template gives no size in px", () => {
    expect(
      textPx({ html: BASE_HTML.replace(' data-fit="48 24 2 32"', "") }),
    ).toBeNull();
  });

  it("is not written to the manifest", () => {
    const { manifest } = compilePackSource(makeSource());
    expect(JSON.stringify(manifest)).not.toContain("textPx");
  });
});

describe("compiler: parity with the server verifier (accepted forms)", () => {
  const compiled = (overrides: SourceOverrides): string =>
    compilePackSource(makeSource(overrides)).files["templates/card.html"]!;
  const pngOf = (width: number, height: number): Uint8Array => {
    const png = new Uint8Array(PNG);
    new DataView(png.buffer).setUint32(16, width);
    new DataView(png.buffer).setUint32(20, height);
    return png;
  };

  it("starts every file with the exact prefix the loader and the server require", () => {
    expect(compiled({})).toMatch(/^<!doctype html>\n<html><head>/);
  });

  it("writes a bare & in text as &amp;", () => {
    const out = compiled(html("<p>Fish & Chips &amp; more</p>"));
    expect(out).toContain("<p>Fish &amp; Chips &amp; more</p>");
  });

  it("accepts nesting down to level 64 (<body> is 1)", () => {
    expect(() =>
      compiled(html(`${"<div>".repeat(62)}${"</div>".repeat(62)}`)),
    ).not.toThrow();
    expect(() =>
      compiled(
        html(
          `${"<div>".repeat(62)}<img src="assets/logo.png" alt="">${"</div>".repeat(62)}`,
        ),
      ),
    ).not.toThrow();
  });

  it("accepts SVG lists separated by whitespace or one comma", () => {
    expect(() =>
      compiled(
        html(
          '<svg viewBox="0,0,1,1"><g transform=" rotate(45) scale(2) translate(1 ,2)\ttranslate(1, 2) "><polyline points=" 1,2 3,4 "></polyline></g></svg>',
        ),
      ),
    ).not.toThrow();
  });

  it("checks an SVG transform in linear time", () => {
    for (const digits of [24, 40, 4000]) {
      const started = performance.now();
      const error = rejection(
        html(
          `<svg viewBox="0 0 1 1"><g transform="translate(${"1".repeat(digits)}x)"></g></svg>`,
        ),
      );
      expect(performance.now() - started).toBeLessThan(200);
      expect(error.message).toMatch(/attribute "transform"/);
    }
  });

  it("accepts !important in any case", () => {
    expect(compiled(css(".card { color: red !IMPORTANT; }"))).toContain(
      "color:red!IMPORTANT",
    );
  });

  it("accepts images up to 8192 px a side and 16,777,216 px in all", () => {
    expect(() =>
      compiled({
        html: `${BASE_HTML}<img src="assets/big.png" alt="">`,
        assets: { "big.png": pngOf(8192, 2048) },
      }),
    ).not.toThrow();
  });

  it.each([
    ["wider than 8192 px", pngOf(8193, 1), /image is 8193x1 pixels/],
    ["over 16,777,216 px", pngOf(4097, 4097), /image is 4097x4097 pixels/],
    ["with no header", PNG.slice(0, 12), /not a well-formed image\/png/],
  ])("refuses an image file %s", (_what, bytes, message) => {
    const error = rejection({
      html: `${BASE_HTML}<img src="assets/big.png" alt="">`,
      assets: { "big.png": bytes },
    });
    expect(error.issues).toContainEqual({
      file: "assets/big.png",
      message: expect.stringMatching(message),
    });
  });

  it("refuses a font file that isn't woff2", () => {
    const error = rejection({
      assets: { "logo.png": PNG, "inter.woff2": new Uint8Array(8) },
    });
    expect(error.issues).toContainEqual({
      file: "assets/inter.woff2",
      message: "content is not a font/woff2 file",
    });
  });
});

describe("compiler: the pack's clear rule", () => {
  const compileClear = (clear: unknown) =>
    compilePackSource(makeSource({ pack: { ...BASE_PACK, clear } }));

  it("copies it to the manifest, with ms defaulted", () => {
    expect(compileClear({ after: "reply" }).manifest.clear).toEqual({
      after: "reply",
      ms: 0,
    });
    expect(compileClear({ after: "shown", ms: 12_000 }).manifest.clear).toEqual(
      { after: "shown", ms: 12_000 },
    );
  });

  it("leaves the manifest without one when the pack has none", () => {
    expect("clear" in compilePackSource(makeSource()).manifest).toBe(false);
  });

  it.each([
    [{ after: "forever" }],
    [{ after: "never", ms: 1000 }],
    [{ after: "silence", ms: 2000 }],
    [{ after: "shown", ms: "8000" }],
    [{ after: "silence", seconds: 3 }],
    ["silence"],
  ])("refuses %j", (clear) => {
    expect(() => compileClear(clear)).toThrow(/clear: must be/);
  });
});
