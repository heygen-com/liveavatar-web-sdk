import {
  GSAP_SOURCE,
  RUNTIME_MESSAGE_SOURCE,
  type RuntimeMessage,
  VISUALS_RUNTIME_SOURCE,
} from "../runtime";
import type { HostedTemplate } from "../types";

/** The policy every template frame runs under: inline code only, no network at all. */
export const TEMPLATE_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:";

export const CSP_META = `<meta http-equiv="Content-Security-Policy" content="${TEMPLATE_CSP}">`;

/** Every compiled template starts with exactly this (see the compiler). */
const COMPILED_PREFIX = "<!doctype html>\n<html><head>";

const TEMPLATE_FILE_RE = /^templates\/[a-z][a-z0-9_]{0,63}\.html$/;
const SHA256_RE = /^[0-9a-f]{64}$/;

/** A template that must not be shown: hash mismatch, wrong shape, or a failed fetch. */
export class TemplateLoadError extends Error {
  constructor(
    message: string,
    readonly reason: "integrity" | "format" | "network",
  ) {
    super(message);
    this.name = "TemplateLoadError";
  }
}

export async function sha256Hex(bytes: ArrayBuffer): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    // Without Web Crypto (non-secure contexts) the hash can't be checked, so nothing loads.
    throw new TemplateLoadError(
      "Web Crypto is unavailable (the page must be a secure context)",
      "integrity",
    );
  }
  const digest = await subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

function inlineScript(source: string, name: string): string {
  // A script element ends at the first "</script"; "<!--" changes how its text is parsed.
  if (/<\/script|<!--/i.test(source)) {
    throw new TemplateLoadError(
      `${name} can't be inlined: it contains "</script" or "<!--"`,
      "format",
    );
  }
  return `<script>${source}</script>`;
}

export interface SealOptions {
  /** GSAP build to inject; defaults to the bundled GSAP 3.14.2. */
  gsapSource?: string;
  /** Visuals runtime to inject; defaults to the bundled runtime. */
  runtimeSource?: string;
}

/**
 * Prepare a verified compiled template for its frame: the CSP meta becomes the first child of
 * `<head>`, followed by GSAP and the visuals runtime as inline scripts.
 */
export function sealTemplate(html: string, options: SealOptions = {}): string {
  if (!html.startsWith(COMPILED_PREFIX)) {
    throw new TemplateLoadError(
      "not a compiled visual template (unexpected document start)",
      "format",
    );
  }
  const head =
    CSP_META +
    inlineScript(options.gsapSource ?? GSAP_SOURCE, "GSAP") +
    inlineScript(
      options.runtimeSource ?? VISUALS_RUNTIME_SOURCE,
      "visuals runtime",
    );
  return COMPILED_PREFIX + head + html.slice(COMPILED_PREFIX.length);
}

export interface FetchTemplateOptions extends SealOptions {
  fetch?: typeof fetch;
}

/**
 * Fetch one compiled template from a pack version at `baseUrl`, check its SHA-256 against
 * the manifest entry, and return it sealed for a frame. Refuses (throws `TemplateLoadError`)
 * on any mismatch.
 */
export async function loadTemplate(
  baseUrl: string,
  template: Pick<HostedTemplate, "file" | "sha256">,
  options: FetchTemplateOptions = {},
): Promise<string> {
  if (!TEMPLATE_FILE_RE.test(template.file)) {
    throw new TemplateLoadError(
      `manifest file "${template.file}" is not templates/<id>.html`,
      "format",
    );
  }
  const expected = template.sha256.toLowerCase();
  if (!SHA256_RE.test(expected)) {
    throw new TemplateLoadError(
      "manifest sha256 is not a hex SHA-256",
      "integrity",
    );
  }
  const url = new URL(
    template.file,
    new URL(baseUrl, globalThis.location?.href),
  );
  const doFetch = options.fetch ?? globalThis.fetch.bind(globalThis);
  let response: Response;
  try {
    response = await doFetch(url.href, { credentials: "omit" });
  } catch (error) {
    throw new TemplateLoadError(
      `fetch ${url.href} failed: ${String(error)}`,
      "network",
    );
  }
  if (!response.ok) {
    throw new TemplateLoadError(
      `fetch ${url.href}: HTTP ${response.status}`,
      "network",
    );
  }
  const bytes = await response.arrayBuffer();
  const actual = await sha256Hex(bytes);
  if (actual !== expected) {
    throw new TemplateLoadError(
      `${template.file}: SHA-256 ${actual} does not match the manifest's ${expected}`,
      "integrity",
    );
  }
  let html: string;
  try {
    html = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new TemplateLoadError(`${template.file} is not UTF-8`, "format");
  }
  return sealTemplate(html, options);
}

export function isRuntimeMessage(data: unknown): data is RuntimeMessage {
  return (
    typeof data === "object" &&
    data !== null &&
    (data as { source?: unknown }).source === RUNTIME_MESSAGE_SOURCE &&
    typeof (data as { type?: unknown }).type === "string"
  );
}

export interface FrameWatchOptions {
  /** The frame loaded a document after the template's own one (it navigated). */
  onSecondDocument: () => void;
  /** The template's document reported a Content-Security-Policy violation. */
  onViolation?: (violation: {
    directive: string;
    blocked: string;
    sample: string;
  }) => void;
  /** The runtime reported a problem it found while starting. */
  onRuntimeError?: (message: string) => void;
}

/**
 * Watch a template frame. The visuals runtime says "hello" from the template's document
 * before that document's load event; after the first load that followed a hello, any further
 * load is a second document in the frame, which a template has no business causing.
 * Returns a function that stops watching.
 */
export function watchTemplateFrame(
  frame: HTMLIFrameElement,
  options: FrameWatchOptions,
  win: Window = window,
): () => void {
  let helloSinceLoad = false;
  let templateLoaded = false;
  let tripped = false;
  const onMessage = (event: MessageEvent): void => {
    if (event.source !== frame.contentWindow || !isRuntimeMessage(event.data)) {
      return;
    }
    const message = event.data;
    if (message.type === "hello") {
      helloSinceLoad = true;
    } else if (message.type === "csp-violation") {
      options.onViolation?.({
        directive: String(message.directive),
        blocked: String(message.blocked),
        sample: String(message.sample),
      });
    } else if (message.type === "error") {
      options.onRuntimeError?.(String(message.message));
    }
  };
  const onLoad = (): void => {
    if (templateLoaded) {
      if (!tripped) {
        tripped = true;
        options.onSecondDocument();
      }
      return;
    }
    if (helloSinceLoad) {
      templateLoaded = true;
    }
    helloSinceLoad = false;
  };
  win.addEventListener("message", onMessage);
  frame.addEventListener("load", onLoad);
  return () => {
    win.removeEventListener("message", onMessage);
    frame.removeEventListener("load", onLoad);
  };
}
