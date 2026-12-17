import type {
  PackDefinition,
  PackTemplateDefinition,
  PropSpec,
  PropSpecs,
} from "../types";
import { CLEAR_RULES, parseClearRule } from "../plugin/clear";
import { Issues, LIMITS } from "./errors";

export const PACK_NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const VERSION_RE =
  /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/;
export const TEMPLATE_ID_RE = /^[a-z][a-z0-9_]{0,63}$/;
export const PROP_NAME_RE = /^[a-z][a-z0-9_]{0,63}$/;
/** The layouts the SDK can place; see `plugin/placement.ts`. A card lists them in order of preference. */
export const LAYOUTS = ["side", "lower_third", "full"] as const;
const KNOWN_LAYOUTS: ReadonlySet<string> = new Set(LAYOUTS);

const FILE = "pack.json";

export function isPlainObject(
  value: unknown,
): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

function isInt(value: unknown, min: number, max: number): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= min &&
    value <= max
  );
}

function checkKeys(
  issues: Issues,
  where: string,
  value: Record<string, unknown>,
  allowed: string[],
): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) {
      issues.add(FILE, `${where}: unknown key "${key}"`);
    }
  }
}

function parseProp(
  issues: Issues,
  where: string,
  raw: unknown,
): PropSpec | null {
  if (!isPlainObject(raw)) {
    issues.add(FILE, `${where}: must be an object`);
    return null;
  }
  const required = raw.required;
  if (required !== undefined && typeof required !== "boolean") {
    issues.add(FILE, `${where}.required: must be true or false`);
  }
  if (!isInt(raw.max_length, 1, LIMITS.maxLength)) {
    issues.add(
      FILE,
      `${where}.max_length: must be an integer from 1 to ${LIMITS.maxLength}`,
    );
  }
  if (raw.type === "string") {
    checkKeys(issues, where, raw, ["type", "max_length", "required"]);
    return {
      type: "string",
      max_length: raw.max_length as number,
      ...(required === undefined ? {} : { required: required as boolean }),
    };
  }
  if (raw.type === "string_list") {
    // A list may be empty, so it has no "required".
    checkKeys(issues, where, raw, ["type", "max_items", "max_length"]);
    if (!isInt(raw.max_items, 1, LIMITS.maxItems)) {
      issues.add(
        FILE,
        `${where}.max_items: must be an integer from 1 to ${LIMITS.maxItems}`,
      );
    }
    return {
      type: "string_list",
      max_items: raw.max_items as number,
      max_length: raw.max_length as number,
    };
  }
  issues.add(FILE, `${where}.type: must be "string" or "string_list"`);
  return null;
}

function parseTemplate(
  issues: Issues,
  id: string,
  raw: unknown,
): PackTemplateDefinition | null {
  const where = `templates.${id}`;
  if (!TEMPLATE_ID_RE.test(id)) {
    issues.add(
      FILE,
      `${where}: template ids must match ${TEMPLATE_ID_RE.source}`,
    );
  }
  if (!isPlainObject(raw)) {
    issues.add(FILE, `${where}: must be an object`);
    return null;
  }
  checkKeys(issues, where, raw, ["width", "height", "layouts", "props"]);
  for (const key of ["width", "height"] as const) {
    if (!isInt(raw[key], 1, LIMITS.dimension)) {
      issues.add(
        FILE,
        `${where}.${key}: must be an integer from 1 to ${LIMITS.dimension}`,
      );
    }
  }
  const layouts = raw.layouts;
  if (
    !Array.isArray(layouts) ||
    layouts.length === 0 ||
    new Set(layouts).size !== layouts.length ||
    !layouts.every((l) => typeof l === "string" && KNOWN_LAYOUTS.has(l))
  ) {
    issues.add(
      FILE,
      `${where}.layouts: must be 1-${LAYOUTS.length} unique layouts from ${LAYOUTS.map((l) => `"${l}"`).join(", ")}`,
    );
  }
  const props: PropSpecs = {};
  if (!isPlainObject(raw.props) || Object.keys(raw.props).length === 0) {
    issues.add(
      FILE,
      `${where}.props: must be an object with at least one prop`,
    );
  } else {
    const names = Object.keys(raw.props);
    if (names.length > 32) {
      issues.add(FILE, `${where}.props: at most 32 props`);
    }
    for (const name of names) {
      if (!PROP_NAME_RE.test(name)) {
        issues.add(
          FILE,
          `${where}.props: prop names must match ${PROP_NAME_RE.source} ("${name}")`,
        );
        continue;
      }
      const prop = parseProp(issues, `${where}.props.${name}`, raw.props[name]);
      if (prop) {
        props[name] = prop;
      }
    }
  }
  return {
    width: raw.width as number,
    height: raw.height as number,
    layouts: Array.isArray(layouts) ? (layouts as string[]) : [],
    props,
  };
}

/** Validate a parsed `pack.json`. Problems are added to `issues`. */
export function parsePackDefinition(
  issues: Issues,
  raw: unknown,
): PackDefinition | null {
  if (!isPlainObject(raw)) {
    issues.add(FILE, "must be a JSON object");
    return null;
  }
  checkKeys(issues, "pack", raw, [
    "schema",
    "name",
    "version",
    "templates",
    "clear",
  ]);
  if (raw.schema !== 1) {
    issues.add(FILE, "schema: must be 1");
  }
  if (typeof raw.name !== "string" || !PACK_NAME_RE.test(raw.name)) {
    issues.add(FILE, `name: must match ${PACK_NAME_RE.source}`);
  }
  if (typeof raw.version !== "string" || !VERSION_RE.test(raw.version)) {
    issues.add(FILE, "version: must be MAJOR.MINOR.PATCH");
  }
  const templates: Record<string, PackTemplateDefinition> = {};
  if (
    !isPlainObject(raw.templates) ||
    Object.keys(raw.templates).length === 0
  ) {
    issues.add(FILE, "templates: must be an object with at least one template");
  } else {
    const ids = Object.keys(raw.templates);
    if (ids.length > LIMITS.templates) {
      issues.add(FILE, `templates: at most ${LIMITS.templates} templates`);
    }
    for (const id of ids) {
      const template = parseTemplate(issues, id, raw.templates[id]);
      if (template) {
        templates[id] = template;
      }
    }
  }
  const clear = raw.clear === undefined ? undefined : parseClearRule(raw.clear);
  if (clear === null) {
    const bounds = Object.entries(CLEAR_RULES)
      .map(([after, b]) => `${b.min}-${b.max} for "${after}"`)
      .join(", ");
    issues.add(
      FILE,
      `clear: must be {"after": "silence" | "reply" | "shown", "ms"?: integer}, ms ${bounds}`,
    );
  }
  return {
    schema: 1,
    name: raw.name as string,
    version: raw.version as string,
    templates,
    ...(clear ? { clear } : {}),
  };
}
