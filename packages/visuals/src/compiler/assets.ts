import type { Issues } from "./errors";

export type AssetKind = "font" | "image";

export interface Asset {
  name: string;
  mime: "font/woff2" | "image/png" | "image/jpeg" | "image/webp";
  kind: AssetKind;
  dataUrl: string;
}

export const ASSET_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
/** How source files refer to an asset: a path relative to the pack root. */
export const ASSET_REF_RE = /^assets\/([A-Za-z0-9][A-Za-z0-9._-]{0,99})$/;
export const IMAGE_DATA_URL_RE =
  /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/;
export const FONT_DATA_URL_RE =
  /^data:font\/woff2;base64,([A-Za-z0-9+/]+={0,2})$/;

const BY_EXTENSION: Record<string, Pick<Asset, "mime" | "kind">> = {
  woff2: { mime: "font/woff2", kind: "font" },
  png: { mime: "image/png", kind: "image" },
  jpg: { mime: "image/jpeg", kind: "image" },
  webp: { mime: "image/webp", kind: "image" },
};

function startsWith(bytes: Uint8Array, prefix: number[], offset = 0): boolean {
  return prefix.every((byte, i) => bytes[offset + i] === byte);
}

const ascii = (text: string): number[] =>
  Array.from(text, (c) => c.charCodeAt(0));

/** Whether `bytes` really is a file of type `mime` (by its signature). */
export function hasSignature(bytes: Uint8Array, mime: Asset["mime"]): boolean {
  switch (mime) {
    case "font/woff2":
      return startsWith(bytes, ascii("wOF2"));
    case "image/png":
      return startsWith(
        bytes,
        [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
      );
    case "image/jpeg":
      return startsWith(bytes, [0xff, 0xd8, 0xff]);
    case "image/webp":
      return (
        startsWith(bytes, ascii("RIFF")) && startsWith(bytes, ascii("WEBP"), 8)
      );
  }
}

/** Turn the files in `assets/` into data: URLs, checking names, types and signatures. */
export function loadAssets(
  issues: Issues,
  files: Record<string, Uint8Array>,
): Map<string, Asset> {
  const assets = new Map<string, Asset>();
  for (const [name, bytes] of Object.entries(files)) {
    const file = `assets/${name}`;
    if (!ASSET_NAME_RE.test(name)) {
      issues.add(file, "asset names may use letters, digits, '.', '_' and '-'");
      continue;
    }
    const extension = name.slice(name.lastIndexOf(".") + 1);
    const type = BY_EXTENSION[extension];
    if (!name.includes(".") || !type) {
      issues.add(file, "assets must be .woff2, .png, .jpg or .webp");
      continue;
    }
    if (!hasSignature(bytes, type.mime)) {
      issues.add(file, `content is not a ${type.mime} file`);
      continue;
    }
    assets.set(name, {
      name,
      ...type,
      dataUrl: `data:${type.mime};base64,${Buffer.from(bytes).toString("base64")}`,
    });
  }
  return assets;
}

/** Check an inline data: URL's payload against its declared type. */
export function dataUrlMatches(url: string, kind: AssetKind): boolean {
  const match =
    kind === "image" ? IMAGE_DATA_URL_RE.exec(url) : FONT_DATA_URL_RE.exec(url);
  if (!match) {
    return false;
  }
  const mime =
    kind === "image" ? (`image/${match[1]}` as Asset["mime"]) : "font/woff2";
  const payload = kind === "image" ? match[2] : match[1];
  if (!payload || payload.length % 4 !== 0) {
    return false;
  }
  return hasSignature(new Uint8Array(Buffer.from(payload, "base64")), mime);
}

/**
 * Resolve a source reference (`assets/<file>` or an inline data: URL) to a data: URL of the
 * given kind. Returns null and records a problem if it is anything else.
 */
export function resolveAssetRef(
  issues: Issues,
  file: string,
  ref: string,
  kind: AssetKind,
  assets: Map<string, Asset>,
  used: Set<string>,
): string | null {
  const trimmed = ref.trim();
  if (trimmed.startsWith("data:")) {
    if (dataUrlMatches(trimmed, kind)) {
      return trimmed;
    }
    issues.add(
      file,
      kind === "image"
        ? "inline images must be base64 data:image/(png|jpeg|webp) URLs with matching content"
        : "inline fonts must be base64 data:font/woff2 URLs with matching content",
    );
    return null;
  }
  const match = ASSET_REF_RE.exec(trimmed);
  if (!match) {
    issues.add(
      file,
      `"${trimmed.slice(0, 80)}" is not allowed: reference a file in assets/ as "assets/<file>"`,
    );
    return null;
  }
  const asset = assets.get(match[1] as string);
  if (!asset) {
    issues.add(file, `${trimmed} does not exist`);
    return null;
  }
  if (asset.kind !== kind) {
    issues.add(file, `${trimmed} is a ${asset.kind}, a ${kind} is needed here`);
    return null;
  }
  used.add(asset.name);
  return asset.dataUrl;
}
