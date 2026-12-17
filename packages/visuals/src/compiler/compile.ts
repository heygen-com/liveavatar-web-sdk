import { createHash } from "node:crypto";
import {
  DATA_CHANNEL,
  type HostedManifest,
  type HostedTemplate,
  type PackDefinition,
  type PackTemplateDefinition,
  RUNTIME_VERSION,
  type VisualSpec,
} from "../types";
import { type Asset, loadAssets } from "./assets";
import { compileCss } from "./css";
import { Issues, LIMITS } from "./errors";
import { compileHtml } from "./html";
import { parsePackDefinition } from "./pack";
import { parseTimeline } from "./timeline";

/** The source of one template, as read from `templates/<id>/`. */
export interface TemplateSource {
  html: string;
  css: string;
  timeline: string;
}

/** A source pack held in memory (what `readPackDir` returns). */
export interface PackSource {
  packJson: string;
  templates: Record<string, TemplateSource>;
  assets: Record<string, Uint8Array>;
}

export interface CompileOptions {
  /** `pack_id` for the manifest. The publish API assigns the real one. */
  packId?: string;
}

export interface CompiledPack {
  manifest: HostedManifest;
  /** Compiled files by path relative to the output directory (`templates/<id>.html`). */
  files: Record<string, string>;
  /**
   * The smallest text each template draws, in its own pixels: the least of its px font sizes
   * and `data-fit` minimums; null when it gives none in px. Not part of the manifest.
   */
  textPx: Record<string, number | null>;
}

export const PACK_ID_RE = /^vp_[A-Za-z0-9]{1,64}$/;

/** Elements the compiled skeleton adds: html, head, meta, style, script, body, div#root. */
const SKELETON_ELEMENTS = 7;

/** JSON that is safe inside a `<script>` element. */
export function scriptSafeJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

export function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function parseJson(issues: Issues, file: string, text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    issues.add(file, `invalid JSON: ${(error as Error).message}`);
    return undefined;
  }
}

function compileTemplate(
  issues: Issues,
  id: string,
  definition: PackTemplateDefinition,
  source: TemplateSource,
  assets: Map<string, Asset>,
  used: Set<string>,
): {
  html: string;
  entry: Omit<HostedTemplate, "sha256">;
  textPx: number | null;
} | null {
  const dir = `templates/${id}`;
  const before = issues.list.length;
  const timelineRaw = parseJson(
    issues,
    `${dir}/timeline.json`,
    source.timeline,
  );
  const timeline =
    timelineRaw === undefined
      ? null
      : parseTimeline(issues, `${dir}/timeline.json`, timelineRaw);
  const css = compileCss(
    issues,
    `${dir}/template.css`,
    source.css,
    assets,
    used,
  );
  const body = compileHtml(
    issues,
    `${dir}/template.html`,
    source.html,
    definition.props,
    assets,
    used,
  );
  if (body && timeline) {
    timeline.tweens.forEach((tween, index) => {
      const name = tween.target.slice(1);
      const found = tween.target.startsWith("#")
        ? body.ids.has(name)
        : body.classes.has(name);
      if (!found) {
        issues.add(
          `${dir}/timeline.json`,
          `tweens[${index}].target "${tween.target}" matches no element in template.html`,
        );
      }
    });
    // The server counts data-repeat rows at their max_items, so a template that only fits as
    // written would compile and then fail publish.
    if (body.expandedCount + SKELETON_ELEMENTS > LIMITS.domElements) {
      const copied =
        body.expandedCount > body.elementCount
          ? ` (counted once data-repeat rows are copied to their max_items; ${body.elementCount} as written)`
          : "";
      issues.add(
        `${dir}/template.html`,
        `${body.expandedCount} elements; at most ${LIMITS.domElements - SKELETON_ELEMENTS}${copied}`,
      );
    }
  }
  if (!body || !css || !timeline || issues.list.length > before) {
    return null;
  }
  const spec: VisualSpec = {
    template: id,
    width: definition.width,
    height: definition.height,
    props: definition.props,
    timeline,
  };
  const specJson = scriptSafeJson(spec);
  if (Buffer.byteLength(specJson) > LIMITS.specJsonBytes) {
    issues.add(
      dir,
      `spec JSON is ${Buffer.byteLength(specJson)} bytes; at most ${LIMITS.specJsonBytes}`,
    );
    return null;
  }
  const style = [css.fontFaces, css.rules].filter(Boolean).join("\n");
  const html =
    "<!doctype html>\n" +
    "<html><head>\n" +
    '<meta charset="utf-8">\n' +
    `<style>\n${style}\n</style>\n` +
    `<script type="application/json" id="hf-visual-spec">${specJson}</script>\n` +
    "</head><body>\n" +
    `<div id="root" data-composition-id="${id}" data-start="0" data-width="${definition.width}" data-height="${definition.height}" data-duration="${timeline.duration}">\n` +
    `${body.html}\n` +
    "</div>\n" +
    "</body></html>\n";
  const size = Buffer.byteLength(html);
  if (size > LIMITS.compiledFileBytes) {
    issues.add(
      dir,
      `compiled file is ${size} bytes; at most ${LIMITS.compiledFileBytes}`,
    );
    return null;
  }
  const sizes = [...css.fontSizesPx, ...body.fitMinPx];
  return {
    html,
    textPx: sizes.length > 0 ? Math.min(...sizes) : null,
    entry: {
      file: `templates/${id}.html`,
      width: definition.width,
      height: definition.height,
      layouts: definition.layouts,
      data_channel: DATA_CHANNEL,
      segments: timeline.segments,
      props: definition.props,
    },
  };
}

/**
 * Compile a source pack held in memory. Throws `PackCompileError` listing every problem if
 * anything is outside the format.
 */
export function compilePackSource(
  source: PackSource,
  options: CompileOptions = {},
): CompiledPack {
  const issues = new Issues();
  const raw = parseJson(issues, "pack.json", source.packJson);
  const pack: PackDefinition | null =
    raw === undefined ? null : parsePackDefinition(issues, raw);
  const assets = loadAssets(issues, source.assets);
  if (!pack) {
    issues.throwIfAny();
    throw new Error("unreachable");
  }
  for (const id of Object.keys(source.templates)) {
    if (!(id in pack.templates)) {
      issues.add(
        `templates/${id}`,
        "template directory is not declared in pack.json",
      );
    }
  }
  const files: Record<string, string> = {};
  const templates: Record<string, HostedTemplate> = {};
  const textPx: Record<string, number | null> = {};
  const used = new Set<string>();
  let total = 0;
  for (const [id, definition] of Object.entries(pack.templates)) {
    const templateSource = source.templates[id];
    if (!templateSource) {
      issues.add(`templates/${id}`, "declared in pack.json but missing");
      continue;
    }
    const compiled = compileTemplate(
      issues,
      id,
      definition,
      templateSource,
      assets,
      used,
    );
    if (!compiled) {
      continue;
    }
    files[compiled.entry.file] = compiled.html;
    templates[id] = { ...compiled.entry, sha256: sha256Hex(compiled.html) };
    textPx[id] = compiled.textPx;
    total += Buffer.byteLength(compiled.html);
  }
  if (total > LIMITS.packBytes) {
    issues.add(
      "pack",
      `compiled pack is ${total} bytes; at most ${LIMITS.packBytes}`,
    );
  }
  const packId =
    options.packId ?? `vp_${pack.name.replace(/[^A-Za-z0-9]/g, "")}`;
  if (!PACK_ID_RE.test(packId)) {
    issues.add("pack", `pack_id "${packId}" must match ${PACK_ID_RE.source}`);
  }
  issues.throwIfAny();
  // Order the manifest's keys as the spec lists them.
  const manifest: HostedManifest = {
    schema: 1,
    pack_id: packId,
    version: pack.version,
    runtime: RUNTIME_VERSION,
    templates: Object.fromEntries(
      Object.entries(templates).map(([id, t]) => [
        id,
        {
          file: t.file,
          sha256: t.sha256,
          width: t.width,
          height: t.height,
          layouts: t.layouts,
          data_channel: t.data_channel,
          segments: t.segments,
          props: t.props,
        },
      ]),
    ),
    ...(pack.clear ? { clear: pack.clear } : {}),
  };
  return { manifest, files, textPx };
}
