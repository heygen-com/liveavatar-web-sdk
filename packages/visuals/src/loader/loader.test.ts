import { describe, expect, it, vi } from "vitest";
import { compilePackSource } from "../compiler/compile";
import { makeSource } from "../test/fixtures";
import {
  CSP_META,
  TEMPLATE_CSP,
  TemplateLoadError,
  loadTemplate,
  sealTemplate,
  watchTemplateFrame,
} from "./loader";
import { GSAP_SOURCE, VISUALS_RUNTIME_SOURCE } from "../runtime";

const compiled = compilePackSource(makeSource());
const HTML = compiled.files["templates/card.html"]!;
const ENTRY = compiled.manifest.templates.card!;

function fetchReturning(body: BodyInit, status = 200) {
  return vi.fn(async () => new Response(body, { status }));
}

describe("sealTemplate", () => {
  it("puts the CSP meta first in <head>, then GSAP and the runtime", () => {
    const sealed = sealTemplate(HTML);
    expect(TEMPLATE_CSP).toBe(
      "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:",
    );
    const head = `<!doctype html>\n<html><head>${CSP_META}<script>${GSAP_SOURCE}</script><script>${VISUALS_RUNTIME_SOURCE}</script>\n<meta charset="utf-8">`;
    expect(sealed.startsWith(head)).toBe(true);
    expect(sealed.slice(head.length)).toBe(
      HTML.slice(HTML.indexOf('<meta charset="utf-8">') + 22),
    );
  });

  it("parses with the CSP as the first element of <head>", () => {
    const doc = new DOMParser().parseFromString(
      sealTemplate(HTML),
      "text/html",
    );
    const first = doc.head.firstElementChild!;
    expect(first.tagName).toBe("META");
    expect(first.getAttribute("http-equiv")).toBe("Content-Security-Policy");
    expect(first.getAttribute("content")).toBe(TEMPLATE_CSP);
  });

  it("refuses documents that are not compiled templates", () => {
    expect(() => sealTemplate("<html><head></head></html>")).toThrow(
      TemplateLoadError,
    );
  });

  it("refuses script sources that would end the script element early", () => {
    expect(() =>
      sealTemplate(HTML, { runtimeSource: "a('</script><img src=x>')" }),
    ).toThrow(/can't be inlined/);
    expect(() => sealTemplate(HTML, { gsapSource: "<!--" })).toThrow(
      /can't be inlined/,
    );
  });
});

describe("loadTemplate", () => {
  it("returns the sealed template when the hash matches", async () => {
    const fetch = fetchReturning(HTML);
    const sealed = await loadTemplate(
      "https://cdn.example/pack/1.0.0/",
      ENTRY,
      { fetch },
    );
    expect(fetch).toHaveBeenCalledWith(
      "https://cdn.example/pack/1.0.0/templates/card.html",
      { credentials: "omit" },
    );
    expect(sealed).toBe(sealTemplate(HTML));
  });

  it("refuses a file whose SHA-256 differs from the manifest's", async () => {
    const tampered = HTML.replace("Title", "Tampered");
    await expect(
      loadTemplate("https://cdn.example/p/", ENTRY, {
        fetch: fetchReturning(tampered),
      }),
    ).rejects.toMatchObject({ reason: "integrity" });
  });

  it("refuses manifest entries that are not templates/<id>.html or a SHA-256", async () => {
    const fetch = fetchReturning(HTML);
    await expect(
      loadTemplate(
        "https://cdn.example/p/",
        { ...ENTRY, file: "https://other.example/x.html" },
        { fetch },
      ),
    ).rejects.toMatchObject({ reason: "format" });
    await expect(
      loadTemplate(
        "https://cdn.example/p/",
        { ...ENTRY, file: "templates/../x.html" },
        { fetch },
      ),
    ).rejects.toMatchObject({ reason: "format" });
    await expect(
      loadTemplate(
        "https://cdn.example/p/",
        { ...ENTRY, sha256: "abc" },
        { fetch },
      ),
    ).rejects.toMatchObject({ reason: "integrity" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("reports HTTP errors", async () => {
    await expect(
      loadTemplate("https://cdn.example/p/", ENTRY, {
        fetch: fetchReturning("nope", 404),
      }),
    ).rejects.toMatchObject({ reason: "network" });
  });
});

describe("watchTemplateFrame", () => {
  function setup() {
    const win = new EventTarget() as unknown as Window;
    const contentWindow = {};
    const frame = Object.assign(new EventTarget(), {
      contentWindow,
    }) as unknown as HTMLIFrameElement;
    const onSecondDocument = vi.fn();
    const onViolation = vi.fn();
    const stop = watchTemplateFrame(
      frame,
      { onSecondDocument, onViolation },
      win,
    );
    const message = (data: unknown, source: unknown = contentWindow) => {
      const event = new Event("message");
      Object.defineProperties(event, {
        data: { value: data },
        source: { value: source },
      });
      win.dispatchEvent(event);
    };
    const load = () => frame.dispatchEvent(new Event("load"));
    return { message, load, onSecondDocument, onViolation, stop };
  }
  const hello = { source: "liveavatar-visuals", type: "hello" };

  it("ignores loads before the template's document and trips on the next document", () => {
    const { message, load, onSecondDocument } = setup();
    load(); // about:blank when the frame is attached
    message(hello);
    load(); // the template
    expect(onSecondDocument).not.toHaveBeenCalled();
    load(); // anything after that
    expect(onSecondDocument).toHaveBeenCalledTimes(1);
    load();
    expect(onSecondDocument).toHaveBeenCalledTimes(1);
  });

  it("only trusts messages from its own frame", () => {
    const { message, load, onSecondDocument, onViolation } = setup();
    message(hello, {});
    load();
    load();
    expect(onSecondDocument).not.toHaveBeenCalled();
    message(
      {
        source: "liveavatar-visuals",
        type: "csp-violation",
        directive: "img-src",
        blocked: "https://x",
        sample: "",
      },
      {},
    );
    expect(onViolation).not.toHaveBeenCalled();
  });

  it("reports CSP violations the runtime saw", () => {
    const { message, onViolation } = setup();
    message({
      source: "liveavatar-visuals",
      type: "csp-violation",
      directive: "connect-src",
      blocked: "https://x/y",
      sample: "",
    });
    expect(onViolation).toHaveBeenCalledWith({
      directive: "connect-src",
      blocked: "https://x/y",
      sample: "",
    });
  });

  it("stops watching", () => {
    const { message, load, onSecondDocument, stop } = setup();
    message(hello);
    load();
    stop();
    load();
    expect(onSecondDocument).not.toHaveBeenCalled();
  });
});
