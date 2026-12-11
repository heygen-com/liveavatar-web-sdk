import {
  lstat,
  mkdir,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import {
  type CompileOptions,
  type CompiledPack,
  compilePackSource,
  type PackSource,
  type TemplateSource,
} from "./compile";
import { Issues, LIMITS } from "./errors";

const TEMPLATE_FILES = [
  "template.html",
  "template.css",
  "timeline.json",
] as const;
/** Largest source file read; compiled limits are checked later. */
const MAX_SOURCE_BYTES = LIMITS.compiledFileBytes;

async function readRegularFile(
  issues: Issues,
  root: string,
  relative: string,
): Promise<Buffer | null> {
  const full = path.join(root, relative);
  let info;
  try {
    info = await lstat(full);
  } catch {
    issues.add(relative, "missing");
    return null;
  }
  if (!info.isFile()) {
    issues.add(relative, "must be a regular file (no links or directories)");
    return null;
  }
  if (info.size > MAX_SOURCE_BYTES) {
    issues.add(relative, `${info.size} bytes; at most ${MAX_SOURCE_BYTES}`);
    return null;
  }
  return readFile(full);
}

async function listDir(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir)).filter((name) => name !== ".DS_Store").sort();
  } catch {
    return [];
  }
}

/**
 * Read a source pack directory: `pack.json`, `templates/<id>/{template.html,template.css,
 * timeline.json}` and `assets/<file>`. Other top-level files are ignored.
 */
export async function readPackDir(dir: string): Promise<PackSource> {
  const issues = new Issues();
  const packJson = await readRegularFile(issues, dir, "pack.json");
  const templates: Record<string, TemplateSource> = {};
  for (const id of await listDir(path.join(dir, "templates"))) {
    const relative = `templates/${id}`;
    const info = await lstat(path.join(dir, relative));
    if (!info.isDirectory()) {
      issues.add(relative, "only template directories belong in templates/");
      continue;
    }
    for (const name of await listDir(path.join(dir, relative))) {
      if (!(TEMPLATE_FILES as readonly string[]).includes(name)) {
        issues.add(
          `${relative}/${name}`,
          `unexpected file; a template has only ${TEMPLATE_FILES.join(", ")}`,
        );
      }
    }
    const [html, css, timeline] = await Promise.all(
      TEMPLATE_FILES.map((name) =>
        readRegularFile(issues, dir, `${relative}/${name}`),
      ),
    );
    if (html && css && timeline) {
      templates[id] = {
        html: html.toString("utf8"),
        css: css.toString("utf8"),
        timeline: timeline.toString("utf8"),
      };
    }
  }
  const assets: Record<string, Uint8Array> = {};
  for (const name of await listDir(path.join(dir, "assets"))) {
    const bytes = await readRegularFile(issues, dir, `assets/${name}`);
    if (bytes) {
      assets[name] = new Uint8Array(bytes);
    }
  }
  issues.throwIfAny();
  return { packJson: (packJson as Buffer).toString("utf8"), templates, assets };
}

/** Write `templates/<id>.html` and `manifest.json` to `outDir`, replacing its templates/. */
export async function writeCompiledPack(
  pack: CompiledPack,
  outDir: string,
): Promise<void> {
  await rm(path.join(outDir, "templates"), { recursive: true, force: true });
  await mkdir(path.join(outDir, "templates"), { recursive: true });
  for (const [file, html] of Object.entries(pack.files)) {
    await writeFile(path.join(outDir, file), html, "utf8");
  }
  await writeFile(
    path.join(outDir, "manifest.json"),
    `${JSON.stringify(pack.manifest, null, 2)}\n`,
    "utf8",
  );
}

/** Compile the source pack in `srcDir` into `outDir`. Returns what was written. */
export async function compilePack(
  srcDir: string,
  outDir: string,
  options: CompileOptions = {},
): Promise<CompiledPack> {
  const pack = compilePackSource(await readPackDir(srcDir), options);
  await writeCompiledPack(pack, outDir);
  return pack;
}
