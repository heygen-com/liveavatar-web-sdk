import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VISUALS_RUNTIME_SOURCE } from "./index";
import type { VisualSpec } from "../types";

interface TweenCall {
  method: string;
  targets: unknown;
  vars: Record<string, unknown>;
  from?: Record<string, unknown>;
  at: number;
}

/** Records what the runtime asks GSAP to build. */
function fakeGsap(): { calls: TweenCall[]; gsap: unknown } {
  const calls: TweenCall[] = [];
  let end = 0;
  const record = (
    method: string,
    targets: unknown,
    a: Record<string, unknown>,
    b?: Record<string, unknown> | number,
    c?: number,
  ) => {
    const call: TweenCall =
      method === "fromTo"
        ? {
            method,
            targets,
            from: a,
            vars: b as Record<string, unknown>,
            at: c as number,
          }
        : { method, targets, vars: a, at: b as number };
    calls.push(call);
    const duration =
      Number(call.vars.duration ?? 0) * (Number(call.vars.repeat ?? 0) + 1);
    end = Math.max(end, call.at + duration);
  };
  const timeline = {
    fromTo: (
      t: unknown,
      a: Record<string, unknown>,
      b: Record<string, unknown>,
      at: number,
    ) => record("fromTo", t, a, b, at),
    from: (t: unknown, a: Record<string, unknown>, at: number) =>
      record("from", t, a, at),
    to: (t: unknown, a: Record<string, unknown>, at: number) =>
      record("to", t, a, at),
    set: (t: unknown, a: Record<string, unknown>, at: number) =>
      record("set", t, a, at),
    duration: () => end,
  };
  return { calls, gsap: { timeline: () => timeline } };
}

const SPEC: VisualSpec = {
  template: "card",
  width: 720,
  height: 960,
  props: {
    title: { type: "string", max_length: 12, required: true },
    badge: { type: "string", max_length: 10 },
    items: { type: "string_list", max_items: 3, max_length: 20 },
  },
  timeline: {
    duration: 5,
    segments: { enter: [0, 0.5], hold: [0.5, 4.5], exit: [4.5, 5] },
    tweens: [
      {
        target: "#card",
        at: 0,
        duration: 0.5,
        from: { opacity: 0 },
        to: { opacity: 1 },
        ease: "power3.out",
      },
      {
        target: ".item",
        at: 0.2,
        duration: 0.3,
        from: { opacity: 0, x: -10 },
        to: { opacity: 1, x: 0 },
      },
      {
        target: "#card",
        at: 0.7,
        duration: 1,
        from: { opacity: 0.9 },
        to: { opacity: 1 },
        yoyo: true,
        repeat: 1,
      },
      { target: "#missing", at: 0, duration: 1, to: { opacity: 1 } },
    ],
  },
};

const BODY = `<div id="card">
  <h1 id="title" data-text="title">Placeholder</h1>
  <span id="badge" data-show="badge" data-text="badge" hidden></span>
  <ul id="list"><li class="item" data-repeat="items"><span data-text=".">a</span></li><li class="item" data-repeat="items"><span data-text=".">b</span></li></ul>
  <p id="extra" data-show="items">extra</p>
</div>`;

type Handler = (payload: unknown) => void;

function boot(body = BODY, spec: VisualSpec = SPEC) {
  document.head.innerHTML = `<script type="application/json" id="hf-visual-spec">${JSON.stringify(spec)}</script>`;
  document.body.innerHTML = `<div id="root" data-composition-id="${spec.template}">${body}</div>`;
  const handlers: Record<string, Handler> = {};
  const win = window as unknown as Record<string, unknown>;
  win.__hyperframes = {
    registerRuntimeDataHandler: (channel: string, handler: Handler) => {
      handlers[channel] = handler;
      return () => {};
    },
  };
  const { calls, gsap } = fakeGsap();
  win.gsap = gsap;
  new Function(VISUALS_RUNTIME_SOURCE)();
  return {
    handlers,
    calls,
    timelines: win.__timelines as Record<string, unknown>,
  };
}

const rows = () =>
  Array.from(document.querySelectorAll("#list li")).map((li) => li.textContent);

beforeEach(() => {
  const win = window as unknown as Record<string, unknown>;
  delete win.__liveavatarVisualsRuntime;
  delete win.__timelines;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("visuals runtime", () => {
  it("keeps the authored placeholder until data arrives and registers the card channel", () => {
    const { handlers } = boot();
    expect(typeof handlers.card).toBe("function");
    expect(document.getElementById("title")!.textContent).toBe("Placeholder");
    expect(rows()).toEqual(["a", "b"]);
    expect(document.getElementById("root")!.getAttribute("data-state")).toBe(
      "placeholder",
    );
  });

  it("renders props as text, cut to max_length, and re-renders on new data", () => {
    const { handlers } = boot();
    handlers.card!({
      title: "<b>A very long title</b>",
      badge: "New",
      items: ["one", "two"],
    });
    const title = document.getElementById("title")!;
    expect(title.textContent).toBe("<b>A very l…");
    expect(title.children).toHaveLength(0);
    expect(document.getElementById("badge")!.hidden).toBe(false);
    expect(document.getElementById("root")!.getAttribute("data-state")).toBe(
      "ready",
    );
    handlers.card!({ title: "Second", items: [] });
    expect(title.textContent).toBe("Second");
    const badge = document.getElementById("badge")!;
    expect(badge.hidden).toBe(true);
    expect(badge.style.getPropertyValue("display")).toBe("none");
    expect(document.getElementById("extra")!.hidden).toBe(true);
  });

  it("clones repeat rows per item up to max_items and detaches the rest", () => {
    const { handlers } = boot();
    handlers.card!({
      title: "t",
      items: ["one", "  two  ", "", 3, { x: 1 }, "five"],
    });
    // Empty and non-text items are dropped, numbers become text, at most 3 rows.
    expect(rows()).toEqual(["one", "two", "3"]);
    handlers.card!({ title: "t", items: ["only"] });
    expect(rows()).toEqual(["only"]);
    handlers.card!({ title: "t", items: ["x", "y", "z"] });
    expect(rows()).toEqual(["x", "y", "z"]);
  });

  it("refuses payloads that are not props", () => {
    const { handlers } = boot();
    expect(() => handlers.card!("text")).toThrow(TypeError);
    expect(() => handlers.card!([1, 2])).toThrow(TypeError);
    expect(() => handlers.card!({ unrelated: 1 })).toThrow(/none of/);
  });

  it("builds the timeline from the spec and registers it under the template id", () => {
    const { calls, timelines } = boot();
    expect(Object.keys(timelines)).toEqual(["card"]);
    // #missing matches nothing and is skipped; the duration is padded to the spec's.
    expect(calls.map((c) => [c.method, c.at])).toEqual([
      ["fromTo", 0],
      ["fromTo", 0.2],
      ["fromTo", 0.7],
      ["set", 5],
    ]);
    const [first, rowTween, hold] = calls;
    expect(first!.vars).toMatchObject({
      opacity: 1,
      duration: 0.5,
      ease: "power3.out",
      immediateRender: true,
    });
    expect(hold!.vars).toMatchObject({
      yoyo: true,
      repeat: 1,
      immediateRender: false,
    });
    // Row tweens cover every row, including the one not attached yet (max_items is 3).
    expect((rowTween!.targets as Element[]).length).toBe(3);
  });

  it("renders data that arrived before the document was ready", () => {
    const handlers: Record<string, Handler> = {};
    const win = window as unknown as Record<string, unknown>;
    win.__hyperframes = {
      registerRuntimeDataHandler: (channel: string, handler: Handler) => {
        handlers[channel] = handler;
      },
    };
    win.gsap = fakeGsap().gsap;
    document.head.innerHTML = "";
    document.body.innerHTML = "";
    const readyState = vi
      .spyOn(document, "readyState", "get")
      .mockReturnValue("loading");
    new Function(VISUALS_RUNTIME_SOURCE)();
    handlers.card!({ title: "Early" });
    document.head.innerHTML = `<script type="application/json" id="hf-visual-spec">${JSON.stringify(SPEC)}</script>`;
    document.body.innerHTML = `<div id="root">${BODY}</div>`;
    readyState.mockReturnValue("interactive");
    document.dispatchEvent(new Event("DOMContentLoaded"));
    expect(document.getElementById("title")!.textContent).toBe("Early");
  });
});

describe("visuals runtime: data-fit", () => {
  /** Layout model: 200 px wide boxes, glyphs half the font size wide, line height 1.2. */
  function installLayout(): void {
    const size = (el: HTMLElement) => parseFloat(el.style.fontSize) || 16;
    const lines = (el: HTMLElement) => {
      const perLine = Math.max(1, Math.floor(200 / (size(el) * 0.5)));
      return Math.max(1, Math.ceil((el.textContent ?? "").length / perLine));
    };
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(200);
    vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(200);
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(
      function (this: HTMLElement) {
        return lines(this) * size(this) * 1.2;
      },
    );
    vi.spyOn(Element.prototype, "getClientRects").mockImplementation(function (
      this: Element,
    ) {
      return (this.isConnected && !(this as HTMLElement).hidden
        ? [{}]
        : []) as unknown as DOMRectList;
    });
    vi.spyOn(window, "getComputedStyle").mockImplementation(
      (el: Element) =>
        ({
          lineHeight: "normal",
          fontSize: (el as HTMLElement).style.fontSize,
        }) as CSSStyleDeclaration,
    );
  }

  const fitBody = (fit: string) =>
    `<div id="card"><div id="t" data-text="title" data-fit="${fit}">x</div></div>`;
  const spec = (maxLength = 60): VisualSpec => ({
    ...SPEC,
    props: { title: { type: "string", max_length: maxLength } },
    timeline: { ...SPEC.timeline, tweens: [] },
  });

  it("shrinks in 2 px steps until the text fits its lines", () => {
    installLayout();
    const { handlers } = boot(fitBody("40 10 1"), spec());
    handlers.card!({ title: "x".repeat(30) });
    // 30 glyphs on one 200 px line need a font size of at most 13.3 px: 40, 38, ... 12.
    expect(document.getElementById("t")!.style.fontSize).toBe("12px");
    expect(
      document.getElementById("t")!.hasAttribute("data-layout-allow-overflow"),
    ).toBe(false);
  });

  it("tries one line first, then the full line count", () => {
    installLayout();
    const { handlers } = boot(fitBody("40 10 2 30"), spec());
    handlers.card!({ title: "x".repeat(30) });
    // No one-line fit down to 30 px; two lines fit at 26 px.
    expect(document.getElementById("t")!.style.fontSize).toBe("26px");
  });

  it("clamps with an ellipsis at the minimum and marks the overflow as intended", () => {
    installLayout();
    const { handlers } = boot(fitBody("40 30 1"), spec());
    handlers.card!({ title: "x".repeat(50) });
    const el = document.getElementById("t")!;
    expect(el.style.fontSize).toBe("30px");
    expect(el.style.getPropertyValue("text-overflow")).toBe("ellipsis");
    expect(el.hasAttribute("data-layout-allow-overflow")).toBe(true);
    // Short text later: the clamp and the marker go away again.
    handlers.card!({ title: "ok" });
    expect(el.style.fontSize).toBe("40px");
    expect(el.style.getPropertyValue("text-overflow")).toBe("");
    expect(el.hasAttribute("data-layout-allow-overflow")).toBe(false);
  });

  it("uses a line clamp for multi-line text", () => {
    installLayout();
    const { handlers } = boot(fitBody("40 30 2"), spec());
    handlers.card!({ title: "x".repeat(60) });
    const el = document.getElementById("t")!;
    // (happy-dom drops display: -webkit-box; Chrome keeps it.)
    expect(el.style.getPropertyValue("-webkit-line-clamp")).toBe("2");
    expect(el.style.getPropertyValue("overflow")).toBe("hidden");
  });
});

describe("visuals runtime: globals", () => {
  it("ignores look-alike globals that are elements", () => {
    const win = window as unknown as Record<string, unknown>;
    document.head.innerHTML = `<script type="application/json" id="hf-visual-spec">${JSON.stringify(SPEC)}</script>`;
    document.body.innerHTML = `<div id="root">${BODY}</div>`;
    const fake = document.createElement("div");
    (fake as unknown as Record<string, unknown>).registerRuntimeDataHandler =
      vi.fn();
    (fake as unknown as Record<string, unknown>).timeline = vi.fn();
    win.__hyperframes = fake;
    win.gsap = fake;
    expect(() => new Function(VISUALS_RUNTIME_SOURCE)()).toThrow(
      /GSAP is not loaded/,
    );
    expect(
      (fake as unknown as Record<string, () => void>)
        .registerRuntimeDataHandler,
    ).not.toHaveBeenCalled();
  });

  it("keeps the GSAP it found at start even if the global changes later", () => {
    const { gsap } = fakeGsap();
    const win = window as unknown as Record<string, unknown>;
    win.gsap = gsap;
    win.__hyperframes = { registerRuntimeDataHandler: () => () => {} };
    document.head.innerHTML = "";
    document.body.innerHTML = "";
    const readyState = vi
      .spyOn(document, "readyState", "get")
      .mockReturnValue("loading");
    new Function(VISUALS_RUNTIME_SOURCE)();
    win.gsap = {
      timeline: () => {
        throw new Error("replaced");
      },
    };
    document.head.innerHTML = `<script type="application/json" id="hf-visual-spec">${JSON.stringify(SPEC)}</script>`;
    document.body.innerHTML = `<div id="root">${BODY}</div>`;
    readyState.mockReturnValue("interactive");
    expect(() =>
      document.dispatchEvent(new Event("DOMContentLoaded")),
    ).not.toThrow();
    expect(Object.keys(win.__timelines as object)).toEqual(["card"]);
  });
});

describe("visuals runtime source", () => {
  it("never looks like the HyperFrames runtime to the player", () => {
    // The player skips adding its runtime to a document that seems to carry one.
    expect(/__hyperframes\s*=(?!=)/.test(VISUALS_RUNTIME_SOURCE)).toBe(false);
    expect(VISUALS_RUNTIME_SOURCE).not.toMatch(/hyperframe\.runtime\.iife\.js/);
  });

  it("makes no network calls", () => {
    expect(VISUALS_RUNTIME_SOURCE).not.toMatch(
      /\bfetch\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon|importScripts|\.src\s*=/,
    );
  });
});
