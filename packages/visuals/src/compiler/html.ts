import { type DefaultTreeAdapterMap, parseFragment, serialize } from "parse5";
import type { PropSpecs } from "../types";
import { type Asset, resolveAssetRef } from "./assets";
import { type Issues, LIMITS } from "./errors";

type Node = DefaultTreeAdapterMap["node"];
type ParentNode = DefaultTreeAdapterMap["parentNode"];
type Element = DefaultTreeAdapterMap["element"];
type Attribute = Element["attrs"][number];

const HTML_NS = "http://www.w3.org/1999/xhtml";
const SVG_NS = "http://www.w3.org/2000/svg";
const XMLNS_NS = "http://www.w3.org/2000/xmlns/";

export const HTML_ELEMENTS = new Set([
  "div",
  "span",
  "p",
  "h1",
  "h2",
  "h3",
  "h4",
  "ul",
  "ol",
  "li",
  "strong",
  "em",
  "b",
  "i",
  "small",
  "br",
  "section",
  "header",
  "footer",
  "img",
]);
export const SVG_ELEMENTS = new Set([
  "svg",
  "g",
  "path",
  "circle",
  "ellipse",
  "rect",
  "line",
  "polyline",
  "polygon",
]);

/** Inside these, only phrasing content (a browser would close them on a block element). */
const PHRASING_ONLY = new Set(["p", "h1", "h2", "h3", "h4"]);
const PHRASING_ELEMENTS = new Set([
  "span",
  "strong",
  "em",
  "b",
  "i",
  "small",
  "br",
  "img",
  "svg",
]);

/** Ids the compiled document already uses. */
const RESERVED_IDS = new Set(["root", "hf-visual-spec"]);

const BINDINGS = ["data-text", "data-show", "data-repeat", "data-fit"];
const LAYOUT_HINTS = ["data-layout-ignore", "data-layout-allow-overflow"];

const ID_RE = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const CLASS_RE = /^-?[A-Za-z_][A-Za-z0-9_-]{0,63}$/;
const ROLE_RE = /^[a-z]{1,32}( [a-z]{1,32}){0,4}$/;
const ARIA_NAME_RE = /^aria-[a-z]{1,32}$/;
const SVG_NUMBER = "[-+]?(?:[0-9]+\\.?[0-9]*|\\.[0-9]+)(?:[eE][-+]?[0-9]+)?";
const SVG_LENGTH_RE = new RegExp(`^${SVG_NUMBER}(?:px|%)?$`);
const VIEWBOX_RE = new RegExp(`^${SVG_NUMBER}(?:[ ,]+${SVG_NUMBER}){3}$`);
const NUMBER_LIST_RE = new RegExp(`^(?:${SVG_NUMBER}(?:[ ,\\t\\n\\r]+|$))*$`);
const PATH_DATA_RE = /^[MmLlHhVvCcSsQqTtAaZz0-9eE.,+\- \t\n\r]*$/;
const TRANSFORM_RE = new RegExp(
  `^(?:[ \\t\\n\\r]*(?:matrix|translate|scale|rotate|skewX|skewY)\\((?:[ ,\\t\\n\\r]*${SVG_NUMBER})+[ ,\\t\\n\\r]*\\))*[ \\t\\n\\r]*$`,
);
const PAINT_RE =
  /^(?:none|currentColor|transparent|#[0-9a-fA-F]{3,8}|[a-zA-Z]{3,20}|(?:rgb|rgba|hsl|hsla)\([0-9.,%\s/+-]{1,64}\))$/;
const FIT_RE = /^(\d{1,3}) (\d{1,3}) (\d{1,2})(?: (\d{1,3}))?$/;
// Control characters other than tab, newline and carriage return.
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS_RE = /[\u0000-\u0008\u000b\u000e-\u001f\u007f]/;
const TAG_RE = /<\s*\/?\s*([A-Za-z][^\s/>]*)/g;

/** SVG presentation and geometry attributes, with the values each accepts. */
const SVG_ATTRIBUTES: Record<string, RegExp> = {
  viewBox: VIEWBOX_RE,
  d: PATH_DATA_RE,
  points: NUMBER_LIST_RE,
  fill: PAINT_RE,
  stroke: PAINT_RE,
  "stroke-linecap": /^(butt|round|square)$/,
  "stroke-linejoin": /^(miter|round|bevel|miter-clip|arcs)$/,
  transform: TRANSFORM_RE,
  "aria-hidden": /^(true|false)$/,
  ...Object.fromEntries(
    [
      "cx",
      "cy",
      "r",
      "rx",
      "ry",
      "x",
      "y",
      "x1",
      "y1",
      "x2",
      "y2",
      "width",
      "height",
      "stroke-width",
      "opacity",
    ].map((name) => [name, SVG_LENGTH_RE]),
  ),
};

export interface CompiledHtml {
  html: string;
  elementCount: number;
  ids: Set<string>;
  classes: Set<string>;
  /** The smallest size of each `data-fit` element: long text shrinks down to it. */
  fitMinPx: number[];
}

interface Context {
  issues: Issues;
  file: string;
  props: PropSpecs;
  assets: Map<string, Asset>;
  used: Set<string>;
  ids: Set<string>;
  classes: Set<string>;
  elementCount: number;
  fitMinPx: number[];
}

function isElement(node: Node): node is Element {
  return "tagName" in node;
}

function at(node: Node): string {
  const loc = node.sourceCodeLocation;
  return loc ? `line ${loc.startLine}: ` : "";
}

function label(el: Element): string {
  return `<${el.tagName}>`;
}

function checkFit(ctx: Context, el: Element, value: string): void {
  const match = FIT_RE.exec(value);
  if (!match) {
    ctx.issues.add(
      ctx.file,
      `${at(el)}data-fit must be "<max> <min> <lines> [<one_line_min>]" in whole pixels`,
    );
    return;
  }
  const [max, min, lines, oneLineMin] = match
    .slice(1)
    .map((v) => (v === undefined ? undefined : Number(v)));
  if (
    max === undefined ||
    min === undefined ||
    lines === undefined ||
    min < 1 ||
    max > LIMITS.fitMaxPx ||
    min > max ||
    lines < 1 ||
    lines > LIMITS.fitMaxLines ||
    (oneLineMin !== undefined && (oneLineMin < min || oneLineMin > max))
  ) {
    ctx.issues.add(
      ctx.file,
      `${at(el)}data-fit "${value}": need 1 <= min <= max <= ${LIMITS.fitMaxPx}, 1 <= lines <= ${LIMITS.fitMaxLines} and min <= one_line_min <= max`,
    );
    return;
  }
  ctx.fitMinPx.push(min);
}

/** Check a binding's prop reference. `repeatProp` is set inside a data-repeat row. */
function checkBinding(
  ctx: Context,
  el: Element,
  name: string,
  value: string,
  repeatProp: string | null,
): void {
  if (name === "data-fit") {
    checkFit(ctx, el, value);
    return;
  }
  if (value === ".") {
    if (name !== "data-text" || !repeatProp) {
      ctx.issues.add(
        ctx.file,
        `${at(el)}${name}="." is only allowed as data-text in a data-repeat row`,
      );
    }
    return;
  }
  const prop = ctx.props[value];
  if (!prop) {
    ctx.issues.add(
      ctx.file,
      `${at(el)}${name}="${value}" names no prop of this template`,
    );
    return;
  }
  if (name === "data-text" && prop.type !== "string") {
    ctx.issues.add(
      ctx.file,
      `${at(el)}data-text needs a string prop; "${value}" is a ${prop.type}`,
    );
  }
  if (name === "data-repeat" && prop.type !== "string_list") {
    ctx.issues.add(
      ctx.file,
      `${at(el)}data-repeat needs a string_list prop; "${value}" is a ${prop.type}`,
    );
  }
}

function checkAttribute(
  ctx: Context,
  el: Element,
  attr: Attribute,
  isSvg: boolean,
  repeatProp: string | null,
): void {
  const { name, value } = attr;
  const where = `${at(el)}${label(el)} attribute "${attr.prefix ? `${attr.prefix}:` : ""}${name}"`;
  if (/url\s*\(|javascript:|</i.test(value) || CONTROL_CHARS_RE.test(value)) {
    ctx.issues.add(ctx.file, `${where}: value is not allowed`);
    return;
  }
  if (attr.namespace) {
    const ok =
      isSvg &&
      el.tagName === "svg" &&
      attr.namespace === XMLNS_NS &&
      !attr.prefix &&
      name === "xmlns" &&
      value === SVG_NS;
    if (!ok) {
      ctx.issues.add(ctx.file, `${where} is not allowed`);
    }
    return;
  }
  switch (name) {
    case "id":
      if (!ID_RE.test(value)) {
        ctx.issues.add(ctx.file, `${where}: ids must match ${ID_RE.source}`);
      } else if (RESERVED_IDS.has(value) || /^hf[-_]/i.test(value)) {
        ctx.issues.add(ctx.file, `${where}: id "${value}" is reserved`);
      } else if (ctx.ids.has(value)) {
        ctx.issues.add(ctx.file, `${where}: duplicate id "${value}"`);
      } else if (repeatProp) {
        ctx.issues.add(
          ctx.file,
          `${where}: elements inside a data-repeat row are copied, so they can't have ids`,
        );
      } else {
        ctx.ids.add(value);
      }
      return;
    case "class":
      for (const token of value.split(/\s+/).filter(Boolean)) {
        if (!CLASS_RE.test(token)) {
          ctx.issues.add(
            ctx.file,
            `${where}: class "${token}" must match ${CLASS_RE.source}`,
          );
        } else {
          ctx.classes.add(token);
        }
      }
      return;
    case "hidden":
      if (value !== "") {
        ctx.issues.add(ctx.file, `${where}: must be empty`);
      }
      return;
    case "role":
      if (!ROLE_RE.test(value)) {
        ctx.issues.add(ctx.file, `${where}: must be lowercase role names`);
      }
      return;
    default:
      break;
  }
  if (
    (name === "alt" || name === "role" || name.startsWith("aria-")) &&
    value.length > LIMITS.textAttributeLength
  ) {
    ctx.issues.add(
      ctx.file,
      `${where}: at most ${LIMITS.textAttributeLength} characters`,
    );
    return;
  }
  if (name.startsWith("aria-") && !(isSvg && name === "aria-hidden")) {
    if (!ARIA_NAME_RE.test(name)) {
      ctx.issues.add(ctx.file, `${where} is not allowed`);
    }
    return;
  }
  if (isSvg && name === "data-show" && el.tagName === "svg") {
    checkBinding(ctx, el, name, value, repeatProp);
    return;
  }
  if (isSvg) {
    const pattern = SVG_ATTRIBUTES[name];
    if (!pattern) {
      ctx.issues.add(ctx.file, `${where} is not allowed on SVG elements`);
    } else if (!pattern.test(value)) {
      ctx.issues.add(
        ctx.file,
        `${where}: value "${value.slice(0, 60)}" is not allowed`,
      );
    }
    return;
  }
  if (name === "alt") {
    return;
  }
  if (name === "width" || name === "height") {
    if (!/^\d{1,5}$/.test(value)) {
      ctx.issues.add(ctx.file, `${where}: must be a whole number`);
    }
    return;
  }
  if (name === "src" && el.tagName === "img") {
    const dataUrl = resolveAssetRef(
      ctx.issues,
      ctx.file,
      value,
      "image",
      ctx.assets,
      ctx.used,
    );
    if (dataUrl) {
      attr.value = dataUrl;
    }
    return;
  }
  if (BINDINGS.includes(name)) {
    checkBinding(ctx, el, name, value, repeatProp);
    return;
  }
  if (LAYOUT_HINTS.includes(name)) {
    if (value !== "") {
      ctx.issues.add(ctx.file, `${where}: must be empty`);
    }
    return;
  }
  ctx.issues.add(ctx.file, `${where} is not allowed`);
}

function checkContentModel(
  ctx: Context,
  el: Element,
  parent: ParentNode,
  phrasingOnly: boolean,
): void {
  const parentTag = isElement(parent) ? parent.tagName : "";
  const inSvg = isElement(parent) && parent.namespaceURI === SVG_NS;
  if (inSvg && el.tagName === "svg") {
    ctx.issues.add(ctx.file, `${at(el)}<svg> can't be nested`);
  }
  if (phrasingOnly && !inSvg && !PHRASING_ELEMENTS.has(el.tagName)) {
    ctx.issues.add(
      ctx.file,
      `${at(el)}${label(el)} can't be inside <p>/<h1>-<h4> (phrasing content only)`,
    );
  }
  if (el.tagName === "li" && parentTag !== "ul" && parentTag !== "ol") {
    ctx.issues.add(ctx.file, `${at(el)}<li> must be a child of <ul> or <ol>`);
  }
  if ((parentTag === "ul" || parentTag === "ol") && el.tagName !== "li") {
    ctx.issues.add(ctx.file, `${at(el)}<${parentTag}> may only contain <li>`);
  }
}

function checkElement(
  ctx: Context,
  el: Element,
  parent: ParentNode,
  repeatProp: string | null,
  phrasingOnly: boolean,
): void {
  const isSvg = el.namespaceURI === SVG_NS;
  const parentInSvg = isElement(parent) && parent.namespaceURI === SVG_NS;
  const allowed = isSvg
    ? SVG_ELEMENTS.has(el.tagName)
    : el.namespaceURI === HTML_NS &&
      HTML_ELEMENTS.has(el.tagName) &&
      !parentInSvg;
  if (!allowed) {
    ctx.issues.add(
      ctx.file,
      `${at(el)}${label(el)} is not allowed${parentInSvg ? " inside <svg>" : ""}`,
    );
    return;
  }
  checkContentModel(ctx, el, parent, phrasingOnly);
  ctx.elementCount += 1;
  if (el.tagName === "img" && !el.attrs.some((a) => a.name === "src")) {
    ctx.issues.add(ctx.file, `${at(el)}<img> needs a src`);
  }
  const ownRepeat = el.attrs.find(
    (a) => a.name === "data-repeat" && !a.namespace,
  );
  if (ownRepeat && repeatProp) {
    ctx.issues.add(ctx.file, `${at(el)}data-repeat rows can't be nested`);
  }
  const rowProp = repeatProp ?? (ownRepeat ? ownRepeat.value : null);
  const names = new Set<string>();
  for (const attr of el.attrs) {
    const key = `${attr.namespace ?? ""}|${attr.name}`;
    if (names.has(key)) {
      ctx.issues.add(ctx.file, `${at(el)}duplicate attribute "${attr.name}"`);
    }
    names.add(key);
    checkAttribute(ctx, el, attr, isSvg, rowProp);
  }
  if (
    isSvg &&
    BINDINGS.some(
      (b) => names.has(`|${b}`) && !(b === "data-show" && el.tagName === "svg"),
    )
  ) {
    ctx.issues.add(
      ctx.file,
      `${at(el)}bindings are not allowed on SVG elements`,
    );
  }
  if (names.has("|data-text") && el.childNodes.some(isElement)) {
    ctx.issues.add(
      ctx.file,
      `${at(el)}an element with data-text can only hold text (its content is replaced)`,
    );
  }
  checkChildren(
    ctx,
    el,
    rowProp,
    phrasingOnly || PHRASING_ONLY.has(el.tagName),
  );
}

function checkChildren(
  ctx: Context,
  parent: ParentNode,
  repeatProp: string | null,
  phrasingOnly = false,
): void {
  const textOnlyWhitespace =
    isElement(parent) &&
    (parent.namespaceURI === SVG_NS ||
      parent.tagName === "ul" ||
      parent.tagName === "ol");
  for (const child of [...parent.childNodes]) {
    if (child.nodeName === "#comment") {
      const data = (child as DefaultTreeAdapterMap["commentNode"]).data;
      if (/\[if|\[endif/i.test(data)) {
        ctx.issues.add(
          ctx.file,
          `${at(child)}conditional comments are not allowed`,
        );
      }
      // Comments are dropped from the compiled file.
      parent.childNodes.splice(parent.childNodes.indexOf(child), 1);
      continue;
    }
    if (child.nodeName === "#text") {
      const text = (child as DefaultTreeAdapterMap["textNode"]).value;
      if (textOnlyWhitespace && text.trim()) {
        ctx.issues.add(
          ctx.file,
          `${at(child)}text is not allowed directly in <${(parent as Element).tagName}>`,
        );
      }
      continue;
    }
    if (isElement(child)) {
      checkElement(ctx, child, parent, repeatProp, phrasingOnly);
      continue;
    }
    ctx.issues.add(ctx.file, `${at(child)}${child.nodeName} is not allowed`);
  }
  checkRepeatGroups(ctx, parent);
}

/** Consecutive rows of one data-repeat may not outnumber the prop's max_items. */
function checkRepeatGroups(ctx: Context, parent: ParentNode): void {
  let current: string | null = null;
  let count = 0;
  const seen = new Set<string>();
  for (const child of parent.childNodes) {
    if (!isElement(child)) {
      if (
        child.nodeName === "#text" &&
        !(child as DefaultTreeAdapterMap["textNode"]).value.trim()
      ) {
        continue;
      }
      current = null;
      continue;
    }
    const prop =
      child.attrs.find((a) => a.name === "data-repeat" && !a.namespace)
        ?.value ?? null;
    if (prop === null) {
      current = null;
      continue;
    }
    if (prop !== current) {
      if (seen.has(prop)) {
        ctx.issues.add(
          ctx.file,
          `${at(child)}rows of data-repeat="${prop}" must be consecutive siblings`,
        );
      }
      seen.add(prop);
      current = prop;
      count = 0;
    }
    count += 1;
    const spec = ctx.props[prop];
    if (spec?.type === "string_list" && count > spec.max_items) {
      ctx.issues.add(
        ctx.file,
        `${at(child)}more data-repeat="${prop}" rows than its max_items (${spec.max_items})`,
      );
    }
  }
}

/**
 * Check a template body fragment against the allowlist and inline its images. Returns null if
 * anything is refused (problems are added to `issues`).
 */
export function compileHtml(
  issues: Issues,
  file: string,
  source: string,
  props: PropSpecs,
  assets: Map<string, Asset>,
  used: Set<string>,
): CompiledHtml | null {
  const before = issues.list.length;
  // Tags the tree builder would drop or move (<html>, <body>, ...) never reach the tree, so
  // every tag name in the source is checked as written too.
  for (const match of source.matchAll(TAG_RE)) {
    const name = (match[1] ?? "").toLowerCase();
    const known =
      HTML_ELEMENTS.has(name) ||
      [...SVG_ELEMENTS].some((svgName) => svgName.toLowerCase() === name);
    if (!known) {
      const line = source.slice(0, match.index).split("\n").length;
      issues.add(file, `line ${line}: <${match[1]}> is not allowed`);
    }
  }
  if (/<!\[CDATA\[|<\?/i.test(source)) {
    issues.add(
      file,
      "CDATA sections and processing instructions are not allowed",
    );
  }
  const fragment = parseFragment(source, {
    sourceCodeLocationInfo: true,
    onParseError: (error) => {
      issues.add(
        file,
        `line ${error.startLine}: HTML syntax error (${error.code})`,
      );
    },
  });
  const ctx: Context = {
    issues,
    file,
    props,
    assets,
    used,
    ids: new Set(),
    classes: new Set(),
    elementCount: 0,
    fitMinPx: [],
  };
  checkChildren(ctx, fragment, null);
  if (issues.list.length > before) {
    return null;
  }
  return {
    html: serialize(fragment).trim(),
    elementCount: ctx.elementCount,
    ids: ctx.ids,
    classes: ctx.classes,
    fitMinPx: ctx.fitMinPx,
  };
}
