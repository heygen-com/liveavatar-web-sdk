import * as csstree from "css-tree";
import { type Asset, resolveAssetRef } from "./assets";
import type { Issues } from "./errors";
import { FORBIDDEN_CHARS_RE } from "./html";

const SIDES = ["top", "right", "bottom", "left"];
const CORNERS = ["top-left", "top-right", "bottom-right", "bottom-left"];

/** CSS properties a template may set (the format's list; no custom properties). */
export const ALLOWED_PROPERTIES = new Set<string>([
  // Layout
  "display",
  "position",
  "top",
  "right",
  "bottom",
  "left",
  "inset",
  "z-index",
  "float",
  "clear",
  "overflow",
  "overflow-x",
  "overflow-y",
  "visibility",
  "box-sizing",
  "isolation",
  "pointer-events",
  "user-select",
  "flex",
  "flex-direction",
  "flex-wrap",
  "flex-flow",
  "flex-grow",
  "flex-shrink",
  "flex-basis",
  "order",
  "align-items",
  "align-self",
  "align-content",
  "justify-content",
  "justify-items",
  "justify-self",
  "place-items",
  "place-content",
  "place-self",
  "gap",
  "row-gap",
  "column-gap",
  "grid",
  "grid-template",
  "grid-template-columns",
  "grid-template-rows",
  "grid-template-areas",
  "grid-area",
  "grid-column",
  "grid-row",
  "grid-column-start",
  "grid-column-end",
  "grid-row-start",
  "grid-row-end",
  "grid-auto-flow",
  "grid-auto-columns",
  "grid-auto-rows",
  // Box
  "width",
  "height",
  "min-width",
  "min-height",
  "max-width",
  "max-height",
  "aspect-ratio",
  "margin",
  "margin-inline",
  "margin-block",
  "padding",
  "padding-inline",
  "padding-block",
  ...SIDES.map((s) => `margin-${s}`),
  ...SIDES.map((s) => `padding-${s}`),
  "object-fit",
  "object-position",
  // Typography
  "font",
  "font-family",
  "font-size",
  "font-weight",
  "font-style",
  "font-stretch",
  "font-variant",
  "font-variant-numeric",
  "font-feature-settings",
  "font-kerning",
  "line-height",
  "letter-spacing",
  "word-spacing",
  "text-align",
  "text-transform",
  "text-decoration",
  "text-decoration-line",
  "text-decoration-color",
  "text-decoration-style",
  "text-decoration-thickness",
  "text-underline-offset",
  "text-indent",
  "text-overflow",
  "text-shadow",
  "text-wrap",
  "white-space",
  "word-break",
  "overflow-wrap",
  "hyphens",
  "vertical-align",
  "list-style-type",
  "list-style-position",
  "-webkit-font-smoothing",
  "content",
  "-webkit-line-clamp",
  "-webkit-box-orient",
  // Colour
  "color",
  "opacity",
  "mix-blend-mode",
  // Border
  "border",
  "border-width",
  "border-style",
  "border-color",
  "border-radius",
  "box-shadow",
  "outline",
  "outline-width",
  "outline-style",
  "outline-color",
  "outline-offset",
  ...SIDES.map((s) => `border-${s}`),
  ...SIDES.flatMap((s) =>
    ["width", "style", "color"].map((p) => `border-${s}-${p}`),
  ),
  ...CORNERS.map((c) => `border-${c}-radius`),
  // Background
  "background",
  "background-color",
  "background-image",
  "background-size",
  "background-position",
  "background-repeat",
  "background-clip",
  "background-origin",
  "-webkit-background-clip",
  "-webkit-text-fill-color",
  // Transform, filter, clip
  "transform",
  "transform-origin",
  "backface-visibility",
  "perspective",
  "perspective-origin",
  "filter",
  "clip-path",
]);

/** `@font-face` descriptors. */
const FONT_FACE_DESCRIPTORS = new Set([
  "font-family",
  "src",
  "font-weight",
  "font-style",
  "font-stretch",
  "font-display",
  "unicode-range",
]);

const COLOR_FUNCTIONS = [
  "rgb",
  "rgba",
  "hsl",
  "hsla",
  "hwb",
  "lab",
  "lch",
  "oklab",
  "oklch",
  "color",
  "color-mix",
];
const MATH_FUNCTIONS = ["calc", "min", "max", "clamp"];
const GRID_FUNCTIONS = ["repeat", "minmax", "fit-content"];
const GRADIENT_FUNCTIONS = [
  "linear-gradient",
  "radial-gradient",
  "conic-gradient",
  "repeating-linear-gradient",
  "repeating-radial-gradient",
  "repeating-conic-gradient",
];
const TRANSFORM_FUNCTIONS = [
  "translate",
  "translatex",
  "translatey",
  "translatez",
  "translate3d",
  "scale",
  "scalex",
  "scaley",
  "scalez",
  "scale3d",
  "rotate",
  "rotatex",
  "rotatey",
  "rotatez",
  "rotate3d",
  "skew",
  "skewx",
  "skewy",
  "matrix",
  "matrix3d",
  "perspective",
];
const BASE_FUNCTIONS = [...COLOR_FUNCTIONS, ...MATH_FUNCTIONS];

/** Functions each property may use; others get colour, math and grid functions. */
const PROPERTY_FUNCTIONS: Record<string, Set<string>> = {
  transform: new Set([...BASE_FUNCTIONS, ...TRANSFORM_FUNCTIONS]),
  filter: new Set([...BASE_FUNCTIONS, "blur", "drop-shadow"]),
  "clip-path": new Set([
    ...MATH_FUNCTIONS,
    "inset",
    "circle",
    "ellipse",
    "polygon",
  ]),
  background: new Set([...BASE_FUNCTIONS, ...GRADIENT_FUNCTIONS]),
  "background-image": new Set([...BASE_FUNCTIONS, ...GRADIENT_FUNCTIONS]),
};
const DEFAULT_FUNCTIONS = new Set([...BASE_FUNCTIONS, ...GRID_FUNCTIONS]);

const MEDIA_FEATURES = new Set([
  "orientation",
  "width",
  "min-width",
  "max-width",
  "height",
  "min-height",
  "max-height",
  "aspect-ratio",
  "min-aspect-ratio",
  "max-aspect-ratio",
]);
const MEDIA_TYPES = new Set(["screen", "all"]);
const MEDIA_WORDS = new Set([
  "and",
  "not",
  "only",
  "screen",
  "all",
  "landscape",
  "portrait",
]);

const TYPE_SELECTORS = new Set([
  "html",
  "body",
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
const PSEUDO_CLASSES = new Set([
  "first-child",
  "last-child",
  "only-child",
  "first-of-type",
  "last-of-type",
  "only-of-type",
  "empty",
  "root",
  "not",
  "is",
  "where",
  "nth-child",
  "nth-last-child",
  "nth-of-type",
  "nth-last-of-type",
]);
const PSEUDO_ELEMENTS = new Set([
  "before",
  "after",
  "first-line",
  "first-letter",
  "marker",
]);

/** Text that is refused anywhere in a stylesheet, whatever the parser makes of it. */
const FORBIDDEN_TEXT: Array<[RegExp, string]> = [
  [/\\/, "backslash escapes are not allowed"],
  [/</, '"<" is not allowed in CSS'],
  [/@import/i, "@import is not allowed"],
  [/expression\s*\(/i, "expression() is not allowed"],
  [/-moz-binding/i, "-moz-binding is not allowed"],
  [/javascript\s*:/i, "javascript: is not allowed"],
  [/\battr\s*\(/i, "attr() is not allowed"],
  [/image-set\s*\(/i, "image-set() is not allowed"],
  [/\bimage\s*\(/i, "image() is not allowed"],
  [/cross-fade\s*\(/i, "cross-fade() is not allowed"],
  [/element\s*\(/i, "element() is not allowed"],
  [/\bsrc\s*\(/i, "src() is not allowed"],
  [/\bpaint\s*\(/i, "paint() is not allowed"],
  [/\bvar\s*\(/i, "var() is not allowed"],
  [/\benv\s*\(/i, "env() is not allowed"],
  [/\blocal\s*\(/i, "local() is not allowed"],
  [/vbscript\s*:/i, "vbscript: is not allowed"],
  [
    FORBIDDEN_CHARS_RE,
    "control characters (form feed included) are not allowed",
  ],
];

/** Operators a value may hold (as the server verifier: `, / + - *`). */
const VALUE_OPERATORS = new Set([",", "/", "+", "-", "*"]);
/** Most functions and parentheses nested in one value. */
const MAX_VALUE_DEPTH = 16;

export interface CompiledCss {
  /** `@font-face` rules, which go first in the compiled `<style>`. */
  fontFaces: string;
  /** Everything else, in source order. */
  rules: string;
  /** Every font size given in px (`font-size`, `font`), for the readability check. */
  fontSizesPx: number[];
}

interface Context {
  issues: Issues;
  file: string;
  assets: Map<string, Asset>;
  used: Set<string>;
  fontSizesPx: number[];
}

/**
 * The px font size in a `font-size` or `font` value: a plain `<n>px` (before any `/`, which
 * starts the line height in `font`). Other units and math functions are not counted.
 */
function fontSizePx(property: string, value: csstree.CssNode): number | null {
  if (value.type !== "Value") {
    return null;
  }
  for (const node of value.children) {
    if (node.type === "Operator" && node.value === "/") {
      return null;
    }
    if (node.type === "Dimension") {
      const px = Number(node.value);
      return node.unit.toLowerCase() === "px" && px > 0 ? px : null;
    }
    if (node.type === "Percentage" || property === "font-size") {
      return null;
    }
  }
  return null;
}

function where(node: csstree.CssNode): string {
  return node.loc ? `line ${node.loc.start.line}: ` : "";
}

function checkSelectorList(ctx: Context, prelude: csstree.CssNode): void {
  if (prelude.type !== "SelectorList") {
    ctx.issues.add(ctx.file, `${where(prelude)}could not read the selector`);
    return;
  }
  csstree.walk(prelude, (node) => {
    switch (node.type) {
      case "AttributeSelector":
        if (node.matcher !== null || node.value !== null) {
          ctx.issues.add(
            ctx.file,
            `${where(node)}attribute selectors with a value are not allowed ([${node.name.name}${node.matcher ?? ""}…])`,
          );
        }
        return;
      case "PseudoClassSelector":
        if (!PSEUDO_CLASSES.has(node.name.toLowerCase())) {
          ctx.issues.add(
            ctx.file,
            `${where(node)}:${node.name} is not allowed`,
          );
        }
        return;
      case "PseudoElementSelector":
        if (!PSEUDO_ELEMENTS.has(node.name.toLowerCase())) {
          ctx.issues.add(
            ctx.file,
            `${where(node)}::${node.name} is not allowed`,
          );
        }
        return;
      case "TypeSelector":
        if (node.name !== "*" && !TYPE_SELECTORS.has(node.name.toLowerCase())) {
          ctx.issues.add(
            ctx.file,
            `${where(node)}type selector "${node.name}" is not an allowed element`,
          );
        }
        return;
      case "NestingSelector":
        ctx.issues.add(ctx.file, `${where(node)}nested rules are not allowed`);
        return;
      case "Nth":
        // An+B only: ":nth-child(2 of .x)" filters by a selector, which the format leaves out.
        if (node.selector) {
          ctx.issues.add(
            ctx.file,
            `${where(node)}:nth-*() takes An+B only, not "of <selector>"`,
          );
        }
        return;
      case "Raw":
        ctx.issues.add(ctx.file, `${where(node)}could not read the selector`);
        return;
      default:
        return;
    }
  });
}

function checkValue(
  ctx: Context,
  property: string,
  value: csstree.CssNode,
  functions: Set<string> = PROPERTY_FUNCTIONS[property] ?? DEFAULT_FUNCTIONS,
): void {
  if (value.type !== "Value") {
    ctx.issues.add(
      ctx.file,
      `${where(value)}could not read the value of ${property}`,
    );
    return;
  }
  checkValueList(ctx, property, value.children, functions, 0);
}

/**
 * Check the nodes of a value against what the server verifier accepts: identifiers, numbers,
 * dimensions, percentages, hashes, strings, the operators `, / + - *`, allowed functions,
 * parentheses and (in background-image) url(). Anything else, such as `[a]` brackets, is refused.
 */
function checkValueList(
  ctx: Context,
  property: string,
  nodes: csstree.List<csstree.CssNode>,
  functions: Set<string>,
  depth: number,
): void {
  if (depth > MAX_VALUE_DEPTH) {
    ctx.issues.add(
      ctx.file,
      `${property}: functions and parentheses nest more than ${MAX_VALUE_DEPTH} deep`,
    );
    return;
  }
  const unicodeRange = property === "unicode-range";
  nodes.forEach((node, item, list) => {
    switch (node.type) {
      case "Identifier":
      case "Number":
      case "Percentage":
      case "Dimension":
      case "Hash":
      case "String":
        if (!unicodeRange) {
          return;
        }
        break;
      case "UnicodeRange":
        if (unicodeRange) {
          return;
        }
        break;
      case "Operator":
        if (
          unicodeRange
            ? node.value === ","
            : VALUE_OPERATORS.has(node.value.trim())
        ) {
          return;
        }
        break;
      case "Function": {
        if (unicodeRange) {
          break;
        }
        const name = node.name.toLowerCase();
        if (!functions.has(name)) {
          ctx.issues.add(
            ctx.file,
            `${where(node)}${node.name}() is not allowed in ${property}`,
          );
          return;
        }
        checkValueList(ctx, property, node.children, functions, depth + 1);
        return;
      }
      case "Parentheses":
        if (unicodeRange) {
          break;
        }
        checkValueList(ctx, property, node.children, functions, depth + 1);
        return;
      case "Url": {
        if (property !== "background-image") {
          ctx.issues.add(
            ctx.file,
            `${where(node)}url() is only allowed in background-image (and in @font-face src), not in ${property}`,
          );
          return;
        }
        const dataUrl = resolveAssetRef(
          ctx.issues,
          ctx.file,
          node.value,
          "image",
          ctx.assets,
          ctx.used,
        );
        if (dataUrl) {
          list.replace(item, list.createItem({ type: "Url", value: dataUrl }));
        }
        return;
      }
      case "Raw":
        ctx.issues.add(
          ctx.file,
          `${where(node)}could not read the value of ${property}`,
        );
        return;
      default:
        break;
    }
    ctx.issues.add(
      ctx.file,
      `${where(node)}"${csstree.generate(node).slice(0, 40)}" is not allowed in ${property}`,
    );
  });
}

/** A declaration's `!` flag: only `!important` (any case) is CSS; `!ie` and the like are refused. */
function checkImportant(ctx: Context, decl: csstree.Declaration): boolean {
  const flag = decl.important;
  if (
    flag === false ||
    flag === true ||
    (typeof flag === "string" && flag.toLowerCase() === "important")
  ) {
    return true;
  }
  ctx.issues.add(
    ctx.file,
    `${where(decl)}"!${String(flag)}" is not allowed (only !important)`,
  );
  return false;
}

/** `content` takes only strings, `none` or `normal`. */
function checkContent(ctx: Context, value: csstree.CssNode): void {
  if (value.type !== "Value") {
    ctx.issues.add(
      ctx.file,
      `${where(value)}could not read the value of content`,
    );
    return;
  }
  value.children.forEach((node) => {
    const ok =
      node.type === "String" ||
      (node.type === "Identifier" &&
        ["none", "normal"].includes(node.name.toLowerCase()));
    if (!ok) {
      ctx.issues.add(
        ctx.file,
        `${where(node)}content may only be strings, none or normal`,
      );
    }
  });
}

function checkDeclarationBlock(ctx: Context, block: csstree.Block): void {
  block.children.forEach((child) => {
    if (child.type !== "Declaration") {
      ctx.issues.add(
        ctx.file,
        `${where(child)}only declarations are allowed inside a rule (no nested rules or at-rules)`,
      );
      return;
    }
    const property = child.property.toLowerCase();
    if (property.startsWith("--")) {
      ctx.issues.add(
        ctx.file,
        `${where(child)}custom properties are not allowed ("${child.property}")`,
      );
      return;
    }
    if (!ALLOWED_PROPERTIES.has(property)) {
      ctx.issues.add(
        ctx.file,
        `${where(child)}property "${child.property}" is not allowed`,
      );
      return;
    }
    if (!checkImportant(ctx, child)) {
      return;
    }
    if (property === "content") {
      checkContent(ctx, child.value);
      return;
    }
    checkValue(ctx, property, child.value);
    if (property === "font-size" || property === "font") {
      const px = fontSizePx(property, child.value);
      if (px !== null) {
        ctx.fontSizesPx.push(px);
      }
    }
  });
}

function checkMediaPrelude(ctx: Context, atrule: csstree.Atrule): void {
  if (!atrule.prelude) {
    ctx.issues.add(ctx.file, `${where(atrule)}@media needs a query`);
    return;
  }
  csstree.walk(atrule.prelude, (node) => {
    switch (node.type) {
      case "AtrulePrelude":
      case "MediaQueryList":
      case "Condition":
      case "Number":
      case "Dimension":
      case "Ratio":
        return;
      case "MediaQuery":
        if (node.mediaType && !MEDIA_TYPES.has(node.mediaType.toLowerCase())) {
          ctx.issues.add(
            ctx.file,
            `${where(node)}media type "${node.mediaType}" is not allowed`,
          );
        }
        return;
      case "Feature":
        if (!MEDIA_FEATURES.has(node.name.toLowerCase())) {
          ctx.issues.add(
            ctx.file,
            `${where(node)}media feature "${node.name}" is not allowed`,
          );
        }
        return;
      case "Identifier":
        if (!MEDIA_WORDS.has(node.name.toLowerCase())) {
          ctx.issues.add(
            ctx.file,
            `${where(node)}"${node.name}" is not allowed in @media`,
          );
        }
        return;
      default:
        ctx.issues.add(
          ctx.file,
          `${where(node)}@media may only test orientation, width, height and aspect ratio`,
        );
    }
  });
}

function checkFontFace(ctx: Context, atrule: csstree.Atrule): void {
  if (atrule.prelude || !atrule.block) {
    ctx.issues.add(
      ctx.file,
      `${where(atrule)}@font-face takes no prelude and needs a block`,
    );
    return;
  }
  let hasSrc = false;
  atrule.block.children.forEach((child) => {
    if (child.type !== "Declaration") {
      ctx.issues.add(
        ctx.file,
        `${where(child)}@font-face may only hold descriptors`,
      );
      return;
    }
    const property = child.property.toLowerCase();
    if (!FONT_FACE_DESCRIPTORS.has(property)) {
      ctx.issues.add(
        ctx.file,
        `${where(child)}@font-face descriptor "${child.property}" is not allowed`,
      );
      return;
    }
    if (!checkImportant(ctx, child)) {
      return;
    }
    if (property !== "src") {
      checkValue(ctx, property, child.value, DEFAULT_FUNCTIONS);
      return;
    }
    hasSrc = true;
    if (child.value.type !== "Value") {
      ctx.issues.add(ctx.file, `${where(child)}could not read @font-face src`);
      return;
    }
    // src: url(<woff2>) [format("woff2")], ...
    child.value.children.forEach((node, item, list) => {
      if (node.type === "Url") {
        const dataUrl = resolveAssetRef(
          ctx.issues,
          ctx.file,
          node.value,
          "font",
          ctx.assets,
          ctx.used,
        );
        if (dataUrl) {
          list.replace(item, list.createItem({ type: "Url", value: dataUrl }));
        }
        return;
      }
      if (
        node.type === "Function" &&
        node.name.toLowerCase() === "format" &&
        node.children.size === 1 &&
        node.children.first?.type === "String" &&
        node.children.first.value === "woff2"
      ) {
        return;
      }
      if (node.type === "Operator" && node.value === ",") {
        return;
      }
      ctx.issues.add(
        ctx.file,
        `${where(node)}@font-face src may only list url(<woff2>) format("woff2")`,
      );
    });
  });
  if (!hasSrc) {
    ctx.issues.add(ctx.file, `${where(atrule)}@font-face needs a src`);
  }
}

/**
 * Check a template stylesheet against the allowlist and inline its asset references.
 * Returns null if anything is refused (problems are added to `issues`).
 */
export function compileCss(
  issues: Issues,
  file: string,
  source: string,
  assets: Map<string, Asset>,
  used: Set<string>,
): CompiledCss | null {
  const before = issues.list.length;
  for (const [pattern, message] of FORBIDDEN_TEXT) {
    if (pattern.test(source)) {
      issues.add(file, message);
    }
  }
  if (issues.list.length > before) {
    return null;
  }
  const ctx: Context = { issues, file, assets, used, fontSizesPx: [] };
  let ast: csstree.CssNode;
  try {
    ast = csstree.parse(source, {
      positions: true,
      parseCustomProperty: true,
      onParseError: (error) => {
        issues.add(file, `CSS syntax error: ${error.message}`);
      },
    });
  } catch (error) {
    issues.add(file, `CSS syntax error: ${String(error)}`);
    return null;
  }
  if (ast.type !== "StyleSheet") {
    issues.add(file, "could not read the stylesheet");
    return null;
  }
  const fontFaces: string[] = [];
  const rules: string[] = [];
  ast.children.forEach((node) => {
    if (node.type === "Rule") {
      checkSelectorList(ctx, node.prelude);
      checkDeclarationBlock(ctx, node.block);
      rules.push(csstree.generate(node));
      return;
    }
    if (node.type === "Atrule") {
      const name = node.name.toLowerCase();
      if (name === "font-face") {
        checkFontFace(ctx, node);
        fontFaces.push(csstree.generate(node));
        return;
      }
      if (name === "media") {
        checkMediaPrelude(ctx, node);
        node.block?.children.forEach((child) => {
          if (child.type !== "Rule") {
            issues.add(file, `${where(child)}@media may only hold style rules`);
            return;
          }
          checkSelectorList(ctx, child.prelude);
          checkDeclarationBlock(ctx, child.block);
        });
        rules.push(csstree.generate(node));
        return;
      }
      issues.add(file, `${where(node)}@${node.name} is not allowed`);
      return;
    }
    issues.add(
      file,
      `${where(node)}could not read this part of the stylesheet`,
    );
  });
  if (issues.list.length > before) {
    return null;
  }
  const out = {
    fontFaces: fontFaces.join("\n"),
    rules: rules.join("\n"),
    fontSizesPx: ctx.fontSizesPx,
  };
  // Generated CSS must still hold no "<" or "\\" (strings with quotes come back escaped).
  if (/[<\\]/.test(out.fontFaces + out.rules)) {
    issues.add(
      file,
      'the compiled stylesheet would contain "<" or a backslash',
    );
    return null;
  }
  return out;
}
