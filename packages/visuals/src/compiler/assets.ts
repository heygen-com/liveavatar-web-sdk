import { type Issues, LIMITS } from "./errors";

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

/** JPEG start-of-frame markers carry the size: C0-CF except DHT (C4), JPG (C8) and DAC (CC). */
const JPEG_SOF = new Set(
  [...Array(16).keys()]
    .map((i) => 0xc0 + i)
    .filter((m) => m !== 0xc4 && m !== 0xc8 && m !== 0xcc),
);
/** JPEG markers with no length field: TEM, RST0-7, SOI, EOI. */
const JPEG_STANDALONE = new Set([
  0x01,
  ...[...Array(10).keys()].map((i) => 0xd0 + i),
]);

function u16be(bytes: Uint8Array, at: number): number {
  return ((bytes[at] ?? 0) << 8) | (bytes[at + 1] ?? 0);
}

function u32be(bytes: Uint8Array, at: number): number {
  return u16be(bytes, at) * 0x10000 + u16be(bytes, at + 2);
}

function u24le(bytes: Uint8Array, at: number): number {
  return (
    (bytes[at] ?? 0) |
    ((bytes[at + 1] ?? 0) << 8) |
    ((bytes[at + 2] ?? 0) << 16)
  );
}

function pngSize(bytes: Uint8Array): [number, number] | null {
  // Signature, then the IHDR chunk first: length (13), "IHDR", width, height.
  if (
    bytes.length < 24 ||
    !hasSignature(bytes, "image/png") ||
    !startsWith(bytes, ascii("IHDR"), 12)
  ) {
    return null;
  }
  const size: [number, number] = [u32be(bytes, 16), u32be(bytes, 20)];
  return size[0] && size[1] ? size : null;
}

function jpegSize(bytes: Uint8Array): [number, number] | null {
  if (!startsWith(bytes, [0xff, 0xd8])) {
    return null;
  }
  let at = 2;
  while (at + 4 <= bytes.length) {
    if (bytes[at] !== 0xff) {
      return null;
    }
    const marker = bytes[at + 1] as number;
    if (marker === 0xff) {
      at += 1; // fill byte before a marker
      continue;
    }
    if (JPEG_STANDALONE.has(marker)) {
      at += 2;
      continue;
    }
    const length = u16be(bytes, at + 2);
    if (length < 2) {
      return null;
    }
    if (JPEG_SOF.has(marker)) {
      if (at + 9 > bytes.length) {
        return null;
      }
      const size: [number, number] = [
        u16be(bytes, at + 7),
        u16be(bytes, at + 5),
      ];
      return size[0] && size[1] ? size : null;
    }
    if (marker === 0xda) {
      return null; // start of scan before any frame header
    }
    at += 2 + length;
  }
  return null;
}

function webpSize(bytes: Uint8Array): [number, number] | null {
  if (bytes.length < 30 || !hasSignature(bytes, "image/webp")) {
    return null;
  }
  if (startsWith(bytes, ascii("VP8X"), 12)) {
    // Canvas width and height minus one, 24-bit little-endian, after 4 flag bytes.
    return [u24le(bytes, 24) + 1, u24le(bytes, 27) + 1];
  }
  if (startsWith(bytes, ascii("VP8L"), 12)) {
    if (bytes[20] !== 0x2f) {
      return null;
    }
    const bits = u24le(bytes, 21) + (bytes[24] ?? 0) * 0x1000000;
    return [(bits & 0x3fff) + 1, (Math.floor(bits / 0x4000) & 0x3fff) + 1];
  }
  if (startsWith(bytes, ascii("VP8 "), 12)) {
    // Frame tag (3 bytes), start code 9d 01 2a, then 14-bit width and height.
    if (!startsWith(bytes, [0x9d, 0x01, 0x2a], 23)) {
      return null;
    }
    const width = ((bytes[26] ?? 0) | ((bytes[27] ?? 0) << 8)) & 0x3fff;
    const height = ((bytes[28] ?? 0) | ((bytes[29] ?? 0) << 8)) & 0x3fff;
    return width && height ? [width, height] : null;
  }
  return null;
}

/**
 * `[width, height]` from the header of a PNG, JPEG or WebP file (as the server reads it), or
 * null when `bytes` is not a well-formed file of that type. Fonts have no size: null.
 */
export function imageSize(
  bytes: Uint8Array,
  mime: Asset["mime"],
): [number, number] | null {
  switch (mime) {
    case "image/png":
      return pngSize(bytes);
    case "image/jpeg":
      return jpegSize(bytes);
    case "image/webp":
      return webpSize(bytes);
    case "font/woff2":
      return null;
  }
}

/**
 * Why `bytes` can't be embedded as `mime`, or null when it can: the signature must match, and an
 * image's header must be well-formed with a size within the limits (a small file can declare a
 * huge image, so the header's size is checked, not the byte count).
 */
export function assetProblem(
  bytes: Uint8Array,
  mime: Asset["mime"],
): string | null {
  if (!hasSignature(bytes, mime)) {
    return `content is not a ${mime} file`;
  }
  if (mime === "font/woff2") {
    return null;
  }
  const size = imageSize(bytes, mime);
  if (!size) {
    return `content is not a well-formed ${mime} image (its header can't be read)`;
  }
  const [width, height] = size;
  if (
    width > LIMITS.imageSidePx ||
    height > LIMITS.imageSidePx ||
    width * height > LIMITS.imagePixels
  ) {
    return `image is ${width}x${height} pixels; images are at most ${LIMITS.imageSidePx} pixels a side and ${LIMITS.imagePixels} pixels in all`;
  }
  return null;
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
    const problem = assetProblem(bytes, type.mime);
    if (problem) {
      issues.add(file, problem);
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

/**
 * Why an inline data: URL can't be embedded as `kind`, or null when it can: strict, padded
 * base64 whose bytes are a well-formed file of the declared type (see `assetProblem`).
 */
export function dataUrlProblem(url: string, kind: AssetKind): string | null {
  const match =
    kind === "image" ? IMAGE_DATA_URL_RE.exec(url) : FONT_DATA_URL_RE.exec(url);
  if (!match) {
    return kind === "image"
      ? "inline images must be base64 data:image/(png|jpeg|webp) URLs"
      : "inline fonts must be base64 data:font/woff2 URLs";
  }
  const mime =
    kind === "image" ? (`image/${match[1]}` as Asset["mime"]) : "font/woff2";
  const payload = kind === "image" ? match[2] : match[1];
  if (!payload || payload.length % 4 !== 0) {
    return `inline ${kind} is not valid base64 (it must be padded to a multiple of 4)`;
  }
  const problem = assetProblem(
    new Uint8Array(Buffer.from(payload, "base64")),
    mime,
  );
  return problem ? `inline ${kind}: ${problem}` : null;
}

/** Check an inline data: URL's payload against its declared type. */
export function dataUrlMatches(url: string, kind: AssetKind): boolean {
  return dataUrlProblem(url, kind) === null;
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
    const problem = dataUrlProblem(trimmed, kind);
    if (!problem) {
      return trimmed;
    }
    issues.add(file, problem);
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
