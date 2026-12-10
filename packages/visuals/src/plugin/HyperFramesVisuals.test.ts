import { beforeAll, describe, expect, it, vi } from "vitest";
import { compilePackSource } from "../compiler/compile";
import { makeSource } from "../test/fixtures";
import { TEMPLATE_CSP } from "../loader/loader";
import type { HostedManifest } from "../types";
import {
  HyperFramesVisuals,
  type PackCards,
  type VisualLogEntry,
} from "./HyperFramesVisuals";

/** Stands in for <hyperframes-player>: becomes ready when given a srcdoc, applies data at once. */
class FakePlayer extends HTMLElement {
  readonly frame = document.createElement("iframe");
  readonly data: unknown[] = [];
  get iframeElement(): HTMLIFrameElement {
    return this.frame;
  }
  static get observedAttributes(): string[] {
    return ["srcdoc"];
  }
  attributeChangedCallback(): void {
    setTimeout(() => this.dispatchEvent(new CustomEvent("ready")), 0);
  }
  setRuntimeData(channel: string, payload: unknown): void {
    this.data.push(payload);
    setTimeout(
      () =>
        this.dispatchEvent(
          new CustomEvent("runtimedataapplied", { detail: { channel } }),
        ),
      0,
    );
  }
  seek(): void {}
  play(): void {
    setTimeout(() => this.dispatchEvent(new CustomEvent("ended")), 0);
  }
  pause(): void {}
}

vi.mock("@hyperframes/player", () => ({}));

const compiled = compilePackSource(makeSource());
const HTML = compiled.files["templates/card.html"]!;
const CARDS: PackCards = {
  pack: "test-pack",
  version: "1.0.0",
  cards: {
    hello: { template: "card", when: "always", props: { title: "Hello" } },
  },
};

function setup(manifest: HostedManifest = compiled.manifest) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const log: VisualLogEntry[] = [];
  const visuals = new HyperFramesVisuals({
    packUrl: "https://cdn.example/pack/1.0.0/",
    manifest,
    cards: CARDS,
    container,
    onLog: (entry) => log.push(entry),
    loader: { fetch: vi.fn(async () => new Response(HTML)) },
  });
  return { visuals, container, log };
}

beforeAll(() => {
  customElements.define("hyperframes-player", FakePlayer);
});

describe("HyperFramesVisuals", () => {
  it("loads each verified template as sealed srcdoc in an opaque player", async () => {
    const { visuals, container } = setup();
    await visuals.load();
    const player = container.querySelector("hyperframes-player") as FakePlayer;
    expect(player.getAttribute("sandbox-origin")).toBe("opaque");
    expect(player.hasAttribute("src")).toBe(false);
    const srcdoc = player.getAttribute("srcdoc")!;
    expect(srcdoc).toContain(
      `<head><meta http-equiv="Content-Security-Policy" content="${TEMPLATE_CSP}">`,
    );
    expect(visuals.cardIds).toEqual(["hello"]);
    await visuals.show("hello");
    expect(player.data).toEqual([{ title: "Hello" }]);
    visuals.destroy();
  });

  it("refuses a template whose hash does not match and reports it", async () => {
    const tampered: HostedManifest = {
      ...compiled.manifest,
      templates: {
        card: { ...compiled.manifest.templates.card!, sha256: "0".repeat(64) },
      },
    };
    const { visuals, container, log } = setup(tampered);
    await visuals.load();
    expect(container.querySelector("hyperframes-player")).toBeNull();
    expect(log[0]).toMatchObject({ id: "template:card", event: "failed" });
    expect(log[0]!.detail).toMatch(/does not match the manifest/);
    await visuals.show("hello");
    expect(log.at(-1)).toMatchObject({
      card: "hello",
      event: "failed",
      detail: "unknown card or template",
    });
  });

  it("destroys the player when its frame loads a second document", async () => {
    const { visuals, container, log } = setup();
    await visuals.load();
    const player = container.querySelector("hyperframes-player") as FakePlayer;
    const hello = new MessageEvent("message", {
      data: { source: "liveavatar-visuals", type: "hello" },
    });
    Object.defineProperty(hello, "source", {
      value: player.frame.contentWindow,
    });
    window.dispatchEvent(hello);
    player.frame.dispatchEvent(new Event("load"));
    player.frame.dispatchEvent(new Event("load"));
    expect(container.querySelector("hyperframes-player")).toBeNull();
    expect(log.at(-1)).toMatchObject({
      id: "template:card",
      event: "failed",
      detail: "template frame loaded a second document; player destroyed",
    });
  });

  it("refuses manifests for another runtime", async () => {
    const { visuals } = setup({ ...compiled.manifest, runtime: "2" });
    await expect(visuals.load()).rejects.toThrow(/unsupported visual pack/);
  });
});
