import { beforeAll, describe, expect, it, vi } from "vitest";
import { compilePackSource } from "../compiler/compile";
import { makeSource } from "../test/fixtures";
import { TEMPLATE_CSP } from "../loader/loader";
import { VisualStage } from "./stage";
import type { HostedManifest } from "../types";
import {
  HyperFramesVisuals,
  MAX_LATE_SHOW_MS,
  placementStyle,
  type HyperFramesVisualsOptions,
  SESSION_BUNDLE_PATH,
  type PackCard,
  type PackCards,
  type SessionVisualBundle,
  type VisualLogEntry,
} from "./HyperFramesVisuals";
import {
  AgentEventsEnum,
  SessionEvent,
  SessionState,
  type SessionPluginContext,
} from "@heygen/liveavatar-web-sdk";

/**
 * Stands in for <hyperframes-player>: becomes ready when given a srcdoc, applies data at once.
 * Like player 0.10.x, its frame starts with `allow-scripts allow-same-origin` and drops
 * `allow-same-origin` once connected with `sandbox-origin` set.
 */
class FakePlayer extends HTMLElement {
  /** While set, applied data is acknowledged only once it settles. */
  static applyGate: Promise<void> | null = null;
  /** While true, the frame keeps `allow-same-origin` (a player that no longer drops it). */
  static keepSameOrigin = false;
  /** How long each played range (enter, exit) takes to end. */
  static playMs = 0;
  readonly frame = document.createElement("iframe");
  readonly data: unknown[] = [];
  constructor() {
    super();
    this.frame.setAttribute("sandbox", "allow-scripts allow-same-origin");
  }
  get iframeElement(): HTMLIFrameElement {
    return this.frame;
  }
  connectedCallback(): void {
    if (this.hasAttribute("sandbox-origin") && !FakePlayer.keepSameOrigin) {
      this.frame.setAttribute("sandbox", "allow-scripts");
    }
  }
  static get observedAttributes(): string[] {
    return ["srcdoc"];
  }
  attributeChangedCallback(): void {
    setTimeout(() => this.dispatchEvent(new CustomEvent("ready")), 0);
  }
  setRuntimeData(channel: string, payload: unknown): void {
    this.data.push(payload);
    const gate = FakePlayer.applyGate ?? Promise.resolve();
    void gate.then(() =>
      setTimeout(
        () =>
          this.dispatchEvent(
            new CustomEvent("runtimedataapplied", { detail: { channel } }),
          ),
        0,
      ),
    );
  }
  seek(): void {}
  play(): void {
    setTimeout(
      () => this.dispatchEvent(new CustomEvent("ended")),
      FakePlayer.playMs,
    );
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

function setup(
  manifest: HostedManifest = compiled.manifest,
  cards: PackCards = CARDS,
) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const log: VisualLogEntry[] = [];
  const visuals = new HyperFramesVisuals({
    packUrl: "https://cdn.example/pack/1.0.0/",
    manifest,
    cards,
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
      detail: 'template "card" failed to load',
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

/** A stand-in for the session a plugin is attached to. */
function fakeContext(bundle?: SessionVisualBundle) {
  const target = new EventTarget();
  const sent: unknown[] = [];
  const handlers = new Map<string, (event: Event) => void>();
  const session = {
    state: SessionState.CONNECTED as SessionState,
    on: (name: string, fn: () => void) => {
      const wrapped = () => fn();
      handlers.set(name + String(fn), wrapped);
      target.addEventListener(name, wrapped);
    },
    off: (name: string, fn: () => void) => {
      const wrapped = handlers.get(name + String(fn));
      if (wrapped) target.removeEventListener(name, wrapped);
    },
  };
  let track: MediaStreamTrack | null = null;
  let sendError: Error | null = null;
  let bundleGate: Promise<void> | null = null;
  const apiGet = vi.fn(async (path: string) => {
    await bundleGate;
    if (path !== SESSION_BUNDLE_PATH || !bundle) throw new Error("404");
    return bundle;
  });
  const context = {
    session,
    onData: () => () => {},
    sendData: async (_topic: string, payload: unknown) => {
      // Fails after the call returns, the way a LiveKit publish does.
      await Promise.resolve();
      if (sendError) throw sendError;
      sent.push(payload);
    },
    apiGet,
    getAvatarAudioTrack: () => track,
  } as unknown as SessionPluginContext;
  return {
    context,
    sent,
    apiGet,
    emit: (name: string) => target.dispatchEvent(new Event(name)),
    setTrack: (value: MediaStreamTrack) => {
      track = value;
    },
    failSends: (error: Error | null) => {
      sendError = error;
    },
    /** Hold the session bundle's GET until the promise settles. */
    holdBundle: (gate: Promise<void>) => {
      bundleGate = gate;
    },
    session,
  };
}

const BUNDLE: SessionVisualBundle = {
  pack_id: "vp_test",
  version: "1.0.0",
  version_id: "00000000-0000-0000-0000-000000000001",
  base_url: "https://cdn.example/v1/vp_test/1.0.0/",
  manifest: compiled.manifest,
  cards: CARDS.cards,
};

describe("HyperFramesVisuals with the session's pack", () => {
  it("hands the stage the avatar's face from the bundle", async () => {
    const stage = document.createElement("div");
    stage.appendChild(document.createElement("video"));
    document.body.appendChild(stage);
    const setFace = vi.spyOn(VisualStage.prototype, "setAvatarFace");
    const face = { x: 0.59, y: 0.27, w: 0.09, h: 0.18, aspect: 16 / 9 };
    const visuals = new HyperFramesVisuals({
      stage,
      loader: { fetch: vi.fn<typeof fetch>(async () => new Response(HTML)) },
    });
    const fake = fakeContext({ ...BUNDLE, avatar_face: face });
    visuals.attach(fake.context);
    fake.emit(SessionEvent.SESSION_STREAM_READY);
    await visuals.loaded;

    expect(setFace).toHaveBeenCalledWith(face);
    visuals.destroy();
    setFace.mockRestore();
    stage.remove();
  });

  it("loads the pack from the session once the stream is ready, and never sends cards", async () => {
    const container = document.createElement("div");
    const log: VisualLogEntry[] = [];
    const fetchTemplate = vi.fn<typeof fetch>(async () => new Response(HTML));
    const visuals = new HyperFramesVisuals({
      container,
      onLog: (entry) => log.push(entry),
      loader: { fetch: fetchTemplate },
    });
    const fake = fakeContext(BUNDLE);
    visuals.attach(fake.context);
    expect(fake.apiGet).not.toHaveBeenCalled();

    fake.emit(SessionEvent.SESSION_STREAM_READY);
    await visuals.loaded;

    expect(fake.apiGet).toHaveBeenCalledWith(SESSION_BUNDLE_PATH);
    expect(String(fetchTemplate.mock.calls[0]![0])).toBe(
      "https://cdn.example/v1/vp_test/1.0.0/templates/card.html",
    );
    expect(visuals.cardIds).toEqual(["hello"]);
    expect(log.at(-1)).toMatchObject({
      event: "loaded",
      detail: "vp_test@1.0.0",
    });
    expect(
      fake.sent.filter(
        (m) => (m as { type?: string }).type === "visual.attach",
      ),
    ).toEqual([]);
    visuals.destroy();
  });

  it("logs a session without a pack and keeps going", async () => {
    const log: VisualLogEntry[] = [];
    const visuals = new HyperFramesVisuals({
      container: document.createElement("div"),
      onLog: (entry) => log.push(entry),
    });
    const fake = fakeContext();
    visuals.attach(fake.context);
    fake.emit(SessionEvent.SESSION_STREAM_READY);
    await visuals.loaded;

    expect(log.at(-1)).toMatchObject({ id: "pack", event: "failed" });
    expect(visuals.cardIds).toEqual([]);
  });

  it("refuses load() without a packUrl", async () => {
    const visuals = new HyperFramesVisuals({
      container: document.createElement("div"),
    });
    await expect(visuals.load()).rejects.toThrow(/no packUrl/);
  });
});

describe("HyperFramesVisuals messages to the agent", () => {
  it("logs an acknowledgement that fails to send, with no unhandled rejection", async () => {
    const { visuals, log } = setup();
    await visuals.load();
    const fake = fakeContext();
    visuals.attach(fake.context);
    fake.failSends(new Error("room gone"));

    visuals.handleCommand({ type: "visual.prepare", id: "a", card: "hello" });

    await vi.waitFor(() =>
      expect(
        log.find((e) => e.detail?.startsWith("visual.prepared not sent")),
      ).toMatchObject({ id: "a", source: "client", event: "failed" }),
    );
    expect(log.find((e) => e.detail?.includes("room gone"))).toBeDefined();
    expect(fake.sent).toEqual([]);
    visuals.destroy();
  });

  it("logs the first failed visual.attach and keeps trying", async () => {
    const { visuals, log } = setup();
    await visuals.load();
    const fake = fakeContext();
    fake.failSends(new Error("not connected"));
    const announce = () =>
      (visuals as unknown as { announce: () => void }).announce();
    visuals.attach(fake.context); // first try
    announce(); // the timer's next try
    await new Promise((r) => setTimeout(r, 0));
    expect(
      log.filter((e) => e.detail?.startsWith("visual.attach not sent")),
    ).toHaveLength(1);

    fake.failSends(null);
    announce();
    await new Promise((r) => setTimeout(r, 0));
    expect(
      fake.sent.some((m) => (m as { type?: string }).type === "visual.attach"),
    ).toBe(true);
    visuals.destroy();
  });
});

describe("HyperFramesVisuals show timing", () => {
  async function attached(
    options: Partial<ConstructorParameters<typeof HyperFramesVisuals>[0]> = {},
  ) {
    const { visuals, log } = setup();
    Object.assign((visuals as unknown as { options: object }).options, options);
    await visuals.load();
    const fake = fakeContext();
    visuals.attach(fake.context);
    return { visuals, log, fake };
  }

  it("falls back to the fixed delay when the reply's onset is unknown", async () => {
    const { visuals, log } = await attached({ showDelayMs: 40 });
    visuals.handleCommand({
      type: "visual.show",
      id: "a",
      card: "hello",
      anchor_s: 1.2,
    });
    await vi.waitFor(() =>
      expect(log.some((e) => e.event === "shown")).toBe(true),
    );
    expect(log.find((e) => e.event === "shown")).toMatchObject({
      timing: "fixed",
      delay_ms: 40,
    });
    visuals.destroy();
  });

  it("times a show from the viewer's audio onset plus the anchor, minus the lead", async () => {
    const { visuals, log, fake } = await attached({ showLeadMs: 100 });
    const onset = (
      visuals as unknown as {
        onset: {
          start: (r: () => number) => void;
          sample: () => void;
          arm: () => void;
        };
      }
    ).onset;
    let level = 0;
    onset.start(() => level);
    fake.emit(AgentEventsEnum.AVATAR_SPEAK_STARTED);
    await new Promise((r) => setTimeout(r, 300));
    level = 0.5;
    onset.sample(); // the viewer starts hearing the reply now
    const heardAt = performance.now();

    visuals.handleCommand({
      type: "visual.show",
      id: "a",
      card: "hello",
      anchor_s: 0.4,
    });

    await vi.waitFor(
      () => expect(log.some((e) => e.event === "shown")).toBe(true),
      { timeout: 4000 },
    );
    const shown = log.find((e) => e.event === "shown")!;
    expect(shown.timing).toBe("audio");
    // due = onset + 400 - 100 = onset + 300
    expect(shown.delay_ms).toBeGreaterThan(250);
    expect(shown.delay_ms).toBeLessThanOrEqual(300);
    expect(performance.now() - heardAt).toBeGreaterThanOrEqual(290);
    visuals.destroy();
  });

  it("waits for the onset when the show arrives before the viewer hears the reply", async () => {
    const { visuals, log, fake } = await attached({ showLeadMs: 100 });
    const onset = (
      visuals as unknown as {
        onset: { start: (r: () => number) => void; sample: () => void };
      }
    ).onset;
    let level = 0;
    onset.start(() => level);
    await new Promise((r) => setTimeout(r, 300));
    fake.emit(AgentEventsEnum.AVATAR_SPEAK_STARTED);
    visuals.handleCommand({
      type: "visual.show",
      id: "a",
      card: "hello",
      anchor_s: 0.3,
    });
    await new Promise((r) => setTimeout(r, 200));
    expect(log.some((e) => e.event === "shown")).toBe(false);
    level = 0.5;
    onset.sample(); // the viewer starts hearing the reply, 200 ms after the show arrived
    const heardAt = performance.now();

    await vi.waitFor(
      () => expect(log.some((e) => e.event === "shown")).toBe(true),
      { timeout: 4000 },
    );
    const shown = log.find((e) => e.event === "shown")!;
    expect(shown.timing).toBe("audio");
    // due = onset + 300 - 100 = onset + 200
    expect(performance.now() - heardAt).toBeGreaterThanOrEqual(190);
    visuals.destroy();
  });

  it("counts the anchor from the reply's first word, not its leading silence", async () => {
    const { visuals, log, fake } = await attached({ showLeadMs: 100 });
    const onset = (
      visuals as unknown as {
        onset: { start: (r: () => number) => void; sample: () => void };
      }
    ).onset;
    let level = 0;
    onset.start(() => level);
    await new Promise((r) => setTimeout(r, 300));
    fake.emit(AgentEventsEnum.AVATAR_SPEAK_STARTED);
    level = 0.5;
    onset.sample(); // first word heard now
    const heardAt = performance.now();

    // Anchor 0.6 s into the audio, first word at 0.3 s: the word is heard 300 ms after onset.
    visuals.handleCommand({
      type: "visual.show",
      id: "a",
      card: "hello",
      anchor_s: 0.6,
      speech_start_s: 0.3,
    });

    await vi.waitFor(
      () => expect(log.some((e) => e.event === "shown")).toBe(true),
      { timeout: 4000 },
    );
    const shownAfter = performance.now() - heardAt;
    expect(shownAfter).toBeGreaterThanOrEqual(190); // due = onset + 300 - 100
    expect(shownAfter).toBeLessThan(450);
    visuals.destroy();
  });

  it("drops a show cancelled while it waits for the onset", async () => {
    const { visuals, log, fake } = await attached();
    const onset = (
      visuals as unknown as { onset: { start: (r: () => number) => void } }
    ).onset;
    onset.start(() => 0);
    await new Promise((r) => setTimeout(r, 300));
    fake.emit(AgentEventsEnum.AVATAR_SPEAK_STARTED);
    visuals.handleCommand({
      type: "visual.show",
      id: "a",
      card: "hello",
      anchor_s: 0.3,
    });
    visuals.handleCommand({ type: "visual.cancel", id: "a" });
    await new Promise((r) => setTimeout(r, 1000));
    expect(log.some((e) => e.event === "shown")).toBe(false);
    visuals.destroy();
  });

  it("shows at once when the anchor has already passed", async () => {
    const { visuals, log, fake } = await attached();
    const onset = (
      visuals as unknown as {
        onset: { start: (r: () => number) => void; sample: () => void };
      }
    ).onset;
    let level = 0;
    onset.start(() => level);
    fake.emit(AgentEventsEnum.AVATAR_SPEAK_STARTED);
    await new Promise((r) => setTimeout(r, 300));
    level = 0.5;
    onset.sample();
    await new Promise((r) => setTimeout(r, 200));

    visuals.handleCommand({
      type: "visual.show",
      id: "a",
      card: "hello",
      anchor_s: 0.1,
    });

    await vi.waitFor(() =>
      expect(log.some((e) => e.event === "shown")).toBe(true),
    );
    expect(log.find((e) => e.event === "shown")).toMatchObject({
      timing: "audio",
      delay_ms: 0,
    });
    visuals.destroy();
  });

  it("uses the fixed delay when told to", async () => {
    const { visuals, log, fake } = await attached({
      timing: "fixed",
      showDelayMs: 30,
    });
    const onset = (
      visuals as unknown as {
        onset: { start: (r: () => number) => void; sample: () => void };
      }
    ).onset;
    onset.start(() => 0.5);
    fake.emit(AgentEventsEnum.AVATAR_SPEAK_STARTED);
    visuals.handleCommand({
      type: "visual.show",
      id: "a",
      card: "hello",
      anchor_s: 2,
    });
    await vi.waitFor(() =>
      expect(log.some((e) => e.event === "shown")).toBe(true),
    );
    expect(log.find((e) => e.event === "shown")).toMatchObject({
      timing: "fixed",
      delay_ms: 30,
    });
    visuals.destroy();
  });
});

describe("HyperFramesVisuals card lifetime", () => {
  async function agentShown(
    manifest: HostedManifest = compiled.manifest,
    cards: PackCards = CARDS,
  ) {
    const { visuals, log } = setup(manifest, cards);
    await visuals.load();
    const fake = fakeContext();
    visuals.attach(fake.context);
    Object.assign((visuals as unknown as { options: object }).options, {
      timing: "fixed",
      showDelayMs: 0,
    });
    visuals.handleCommand({ type: "visual.show", id: "a", card: "hello" });
    await vi.waitFor(() =>
      expect(log.some((e) => e.event === "shown")).toBe(true),
    );
    return { visuals, log, fake };
  }

  it("keeps an agent card up while the avatar speaks, until the agent hides it", async () => {
    const { visuals, log, fake } = await agentShown();
    fake.emit(AgentEventsEnum.AVATAR_SPEAK_STARTED);
    await new Promise((r) => setTimeout(r, 50));
    expect(log.some((e) => e.event === "hidden")).toBe(false);
    visuals.handleCommand({ type: "visual.hide" });
    await vi.waitFor(() =>
      expect(log.some((e) => e.event === "hidden")).toBe(true),
    );
    visuals.destroy();
  });

  it("keeps a card in place when the agent shows it again", async () => {
    const { visuals, log, fake } = await agentShown();
    const player = document.querySelector("hyperframes-player") as FakePlayer;
    const applied = player.data.length;
    visuals.handleCommand({ type: "visual.prepare", id: "b", card: "hello" });
    fake.emit(AgentEventsEnum.AVATAR_SPEAK_STARTED);
    visuals.handleCommand({ type: "visual.show", id: "b", card: "hello" });
    await vi.waitFor(() =>
      expect(log.filter((e) => e.event === "shown")).toHaveLength(2),
    );
    expect(log.at(-1)).toMatchObject({
      id: "b",
      event: "shown",
      detail: "kept",
    });
    expect(log.some((e) => e.event === "hidden")).toBe(false);
    expect(player.style.visibility).toBe("visible");
    expect(player.data.length).toBe(applied); // same card: nothing re-applied
    visuals.destroy();
  });

  it("leaves cards the page showed itself", async () => {
    const { visuals, log } = setup();
    await visuals.load();
    const fake = fakeContext();
    visuals.attach(fake.context);
    await visuals.show("hello");
    fake.emit(AgentEventsEnum.AVATAR_SPEAK_STARTED);
    await new Promise((r) => setTimeout(r, 50));
    expect(log.some((e) => e.event === "hidden")).toBe(false);
    visuals.destroy();
  });

  const withCardClear = (clear: PackCard["clear"]): PackCards => ({
    ...CARDS,
    cards: { hello: { ...CARDS.cards.hello!, clear } },
  });
  const sentHidden = (fake: ReturnType<typeof fakeContext>) =>
    fake.sent.filter((m) => (m as { type?: string }).type === "visual.hidden");

  it("clears a card after silence by its rule, and tells the agent", async () => {
    const { visuals, log, fake } = await agentShown(
      compiled.manifest,
      withCardClear({ after: "silence", ms: 2500 }),
    );
    fake.emit(AgentEventsEnum.AVATAR_SPEAK_STARTED);
    await new Promise((r) => setTimeout(r, 2700));
    expect(log.some((e) => e.event === "hidden")).toBe(false);

    fake.emit(AgentEventsEnum.AVATAR_SPEAK_ENDED);
    await vi.waitFor(
      () =>
        expect(log.find((e) => e.event === "hidden")).toMatchObject({
          id: "a",
          card: "hello",
          source: "client",
          detail: "cleared: 2500 ms of silence",
        }),
      { timeout: 4000 },
    );
    await vi.waitFor(() =>
      expect(sentHidden(fake)).toEqual([
        expect.objectContaining({ id: "a", card: "hello" }),
      ]),
    );
    visuals.destroy();
  }, 10_000);

  it("holds a silence clear while the user speaks", async () => {
    const { visuals, log, fake } = await agentShown(
      compiled.manifest,
      withCardClear({ after: "silence", ms: 2500 }),
    );
    fake.emit(AgentEventsEnum.USER_SPEAK_STARTED);
    await new Promise((r) => setTimeout(r, 2700));
    expect(log.some((e) => e.event === "hidden")).toBe(false);
    fake.emit(AgentEventsEnum.USER_SPEAK_ENDED);
    await vi.waitFor(
      () => expect(log.some((e) => e.event === "hidden")).toBe(true),
      { timeout: 4000 },
    );
    visuals.destroy();
  }, 10_000);

  it("with an agent, times a reply card from its reply_ended mark, not a pause", async () => {
    const { visuals, log, fake } = await agentShown(
      compiled.manifest,
      withCardClear({ after: "reply", ms: 0 }),
    );
    visuals.handleCommand({ type: "visual.attached" });
    fake.emit(AgentEventsEnum.AVATAR_SPEAK_STARTED);
    fake.emit(AgentEventsEnum.AVATAR_SPEAK_ENDED); // the audio ran short mid-reply
    await new Promise((r) => setTimeout(r, 100));
    expect(log.some((e) => e.event === "hidden")).toBe(false);

    visuals.handleCommand({ type: "visual.reply_ended" });
    await vi.waitFor(() =>
      expect(log.find((e) => e.event === "hidden")?.detail).toBe(
        "cleared: 0 ms after the avatar's reply",
      ),
    );
    visuals.destroy();
  });

  it("follows the pack's rule from the manifest, and the card's over it", async () => {
    const packReply: HostedManifest = {
      ...compiled.manifest,
      clear: { after: "reply", ms: 0 },
    };
    const first = await agentShown(packReply);
    first.fake.emit(AgentEventsEnum.AVATAR_SPEAK_STARTED);
    first.fake.emit(AgentEventsEnum.AVATAR_SPEAK_ENDED);
    await vi.waitFor(() =>
      expect(first.log.find((e) => e.event === "hidden")?.detail).toBe(
        "cleared: 0 ms after the avatar's reply",
      ),
    );
    first.visuals.destroy();

    const second = await agentShown(
      packReply,
      withCardClear({ after: "shown", ms: 60_000 }),
    );
    second.fake.emit(AgentEventsEnum.AVATAR_SPEAK_STARTED);
    second.fake.emit(AgentEventsEnum.AVATAR_SPEAK_ENDED);
    await new Promise((r) => setTimeout(r, 100));
    expect(second.log.some((e) => e.event === "hidden")).toBe(false);
    second.visuals.destroy();
  });

  it("forgets the rule of a card the agent hid", async () => {
    const { visuals, log, fake } = await agentShown(
      compiled.manifest,
      withCardClear({ after: "reply", ms: 0 }),
    );
    visuals.handleCommand({ type: "visual.hide" });
    await vi.waitFor(() =>
      expect(log.filter((e) => e.event === "hidden")).toHaveLength(1),
    );
    fake.emit(AgentEventsEnum.AVATAR_SPEAK_STARTED);
    fake.emit(AgentEventsEnum.AVATAR_SPEAK_ENDED);
    await new Promise((r) => setTimeout(r, 100));
    expect(log.filter((e) => e.event === "hidden")).toHaveLength(1);
    // Only the acknowledgement of the agent's own hide.
    expect(sentHidden(fake)).toEqual([
      expect.objectContaining({ source: "agent" }),
    ]);
    visuals.destroy();
  });

  it("tells the agent a card cleared before a card shown during its exit", async () => {
    const { visuals, fake } = await agentShown(
      compiled.manifest,
      withCardClear({ after: "reply", ms: 0 }),
    );
    FakePlayer.playMs = 400;
    try {
      fake.emit(AgentEventsEnum.AVATAR_SPEAK_STARTED);
      fake.emit(AgentEventsEnum.AVATAR_SPEAK_ENDED);
      await new Promise((r) => setTimeout(r, 100)); // A is mid-exit
      visuals.handleCommand({ type: "visual.show", id: "b", card: "hello" });
      const order = () =>
        fake.sent
          .map((m) => m as { type?: string; id?: string })
          .filter(
            (m) => m.type === "visual.shown" || m.type === "visual.hidden",
          )
          .map((m) => `${m.type}:${m.id}`);
      await vi.waitFor(() => expect(order()).toContain("visual.shown:b"), {
        timeout: 3000,
      });
      expect(order()).toEqual([
        "visual.shown:a",
        "visual.hidden:a",
        "visual.shown:b",
      ]);
    } finally {
      FakePlayer.playMs = 0;
      visuals.destroy();
    }
  });

  it("names the card in the hidden it sends for an agent hide", async () => {
    const { visuals, fake } = await agentShown();
    visuals.handleCommand({ type: "visual.hide" });
    await vi.waitFor(() =>
      expect(sentHidden(fake)).toEqual([
        expect.objectContaining({ id: "a", card: "hello", source: "agent" }),
      ]),
    );
    visuals.destroy();
  });

  it("does not send the clear rule to the agent", async () => {
    const { visuals } = setup(
      compiled.manifest,
      withCardClear({ after: "shown", ms: 5000 }),
    );
    await visuals.load();
    const fake = fakeContext();
    visuals.attach(fake.context);
    await vi.waitFor(() =>
      expect(
        fake.sent.find(
          (m) => (m as { type?: string }).type === "visual.attach",
        ),
      ).toBeDefined(),
    );
    const attach = fake.sent.find(
      (m) => (m as { type?: string }).type === "visual.attach",
    ) as { cards: PackCards };
    expect(attach.cards.cards.hello).toEqual({
      template: "card",
      when: "always",
      props: { title: "Hello" },
    });
    visuals.destroy();
  });
});

describe("placementStyle", () => {
  const side = {
    ...compiled.manifest.templates.card!,
    width: 720,
    height: 960,
    layouts: ["side"],
  };
  const band = { ...side, width: 1280, height: 220, layouts: ["lower_third"] };

  it("fills the container by default", () => {
    expect(placementStyle(undefined, side)).toMatchObject({
      inset: "0",
      width: "100%",
    });
  });

  it("puts side cards in a right-hand column over the video", () => {
    expect(placementStyle("overlay", side)).toMatchObject({
      right: "3%",
      height: "92%",
      aspectRatio: "720 / 960",
    });
  });

  it("puts lower thirds in a bottom band", () => {
    expect(placementStyle("overlay", band)).toMatchObject({
      bottom: "5%",
      width: "92%",
      aspectRatio: "1280 / 220",
    });
  });
});

describe("HyperFramesVisuals on the avatar stage", () => {
  it("moves the avatar for the shown card's layout and back on hide", async () => {
    const stage = document.createElement("div");
    const video = document.createElement("video");
    stage.appendChild(video);
    document.body.appendChild(stage);
    const layouts: (string | null)[] = [];
    const full = {
      ...compiled.manifest,
      templates: {
        card: { ...compiled.manifest.templates.card!, layouts: ["full"] },
      },
    };
    const visuals = new HyperFramesVisuals({
      packUrl: "https://cdn.example/pack/1.0.0/",
      manifest: full,
      cards: CARDS,
      stage,
      onLayoutChange: (layout) => layouts.push(layout),
      loader: { fetch: vi.fn(async () => new Response(HTML)) },
    });
    await visuals.load();
    expect(
      stage.querySelector("hyperframes-player")?.parentElement?.dataset
        .liveavatarVisuals,
    ).toBe("layer");

    await visuals.show("hello");
    expect(visuals.currentLayout).toBe("full");
    expect(video.style.transform).toMatch(/scale\(0\.28\)/);

    await visuals.hide();
    expect(visuals.currentLayout).toBeNull();
    expect(video.style.transform).toBe("");
    expect(layouts).toEqual(["full", null]);

    visuals.destroy();
    expect(stage.children).toHaveLength(1);
  });

  it("skips a card that fits none of its layouts, and logs why", async () => {
    const stage = document.createElement("div");
    stage.appendChild(document.createElement("video"));
    stage.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 900, height: 1600 }) as DOMRect;
    document.body.appendChild(stage);
    const log: VisualLogEntry[] = [];
    // A portrait stage has no room beside a centred avatar for a side card.
    const sideOnly = {
      ...compiled.manifest,
      templates: {
        card: {
          ...compiled.manifest.templates.card!,
          width: 720,
          height: 960,
          layouts: ["side"],
        },
      },
    };
    const visuals = new HyperFramesVisuals({
      packUrl: "https://cdn.example/pack/1.0.0/",
      manifest: sideOnly,
      cards: CARDS,
      stage,
      onLog: (entry) => log.push(entry),
      loader: { fetch: vi.fn(async () => new Response(HTML)) },
    });
    await visuals.load();
    await visuals.show("hello");
    expect(visuals.currentLayout).toBeNull();
    const skipped = log.find((e) => e.event === "skipped");
    expect(skipped?.card).toBe("hello");
    expect(skipped?.detail).toMatch(/no room for side/);
    expect(skipped?.detail).toMatch(
      /\(stage \d+x\d+, avatar x [\d.]+-[\d.]+, y [\d.]+-[\d.]+, \d+ controls?\)/,
    );
    expect(log.some((e) => e.event === "shown")).toBe(false);
    visuals.destroy();
  });

  it("needs a stage or a container", () => {
    expect(() => new HyperFramesVisuals({} as never)).toThrow(
      /stage or a container/,
    );
  });
});

/** A promise the test opens by hand. */
function gate() {
  let open: () => void = () => {};
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

const FILL_CARDS: PackCards = {
  pack: "test-pack",
  version: "1.0.0",
  cards: {
    hello: { template: "card", when: "always", props: { title: "Hello" } },
    other: { template: "card", when: "other", props: { title: "Other" } },
    headline: {
      template: "card",
      when: "news",
      props: { badge: "NEW" },
      fill: ["title", "badge"],
    },
    titled: {
      template: "card",
      when: "titled",
      props: { title: "Default" },
      fill: ["title"],
    },
  },
};

/** An attached plugin with agent shows timed at once, its pack loading (or loaded). */
async function cues(
  opts: {
    cards?: PackCards;
    fetch?: typeof fetch;
    options?: Partial<HyperFramesVisualsOptions>;
    wait?: boolean;
  } = {},
) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const log: VisualLogEntry[] = [];
  const visuals = new HyperFramesVisuals({
    packUrl: "https://cdn.example/pack/1.0.0/",
    manifest: compiled.manifest,
    cards: opts.cards ?? FILL_CARDS,
    container,
    onLog: (entry) => log.push(entry),
    loader: { fetch: opts.fetch ?? vi.fn(async () => new Response(HTML)) },
    timing: "fixed",
    showDelayMs: 0,
    ...opts.options,
  });
  const fake = fakeContext();
  visuals.attach(fake.context);
  const loading = visuals.load().catch(() => {});
  if (opts.wait !== false) {
    await loading;
  }
  const events = (id: string) =>
    log.filter((e) => e.id === id).map((e) => e.event);
  const entry = (id: string, event: VisualLogEntry["event"]) =>
    log.find((e) => e.id === id && e.event === event);
  const player = () =>
    container.querySelector("hyperframes-player") as FakePlayer;
  return { visuals, log, fake, loading, events, entry, player };
}

/** Template fetches that wait for the test to let them through. */
function gatedFetch(body = HTML) {
  const held = gate();
  const fetch = vi.fn(async () => {
    await held.promise;
    return new Response(body);
  });
  return {
    fetch: fetch as unknown as typeof globalThis.fetch,
    open: held.open,
  };
}

describe("HyperFramesVisuals cues while the template loads", () => {
  it("keeps a cue whose template is still loading and shows it once ready", async () => {
    const templates = gatedFetch();
    const { visuals, events, loading, player } = await cues({
      fetch: templates.fetch,
      wait: false,
    });
    visuals.handleCommand({ type: "visual.prepare", id: "a", card: "hello" });
    visuals.handleCommand({ type: "visual.show", id: "a", card: "hello" });
    await tick(20);
    expect(events("a")).toEqual([]);

    templates.open();
    await loading;
    await vi.waitFor(() => expect(events("a")).toContain("shown"));
    expect(events("a")).toEqual(["prepared", "shown"]);
    expect(player().data.at(-1)).toEqual({ title: "Hello" });
    visuals.destroy();
  });

  it("keeps a cue that arrives before the session's pack does", async () => {
    const log: VisualLogEntry[] = [];
    const visuals = new HyperFramesVisuals({
      container: document.body.appendChild(document.createElement("div")),
      onLog: (entry) => log.push(entry),
      loader: { fetch: vi.fn(async () => new Response(HTML)) },
      timing: "fixed",
      showDelayMs: 0,
    });
    const fake = fakeContext(BUNDLE);
    visuals.attach(fake.context);
    visuals.handleCommand({ type: "visual.show", id: "a", card: "hello" });
    await tick(10);
    expect(log.filter((e) => e.id === "a")).toEqual([]);

    fake.emit(SessionEvent.SESSION_STREAM_READY);
    await visuals.loaded;
    await vi.waitFor(() =>
      expect(log.some((e) => e.id === "a" && e.event === "shown")).toBe(true),
    );
    visuals.destroy();
  });

  it(`skips a show whose template is ready more than ${MAX_LATE_SHOW_MS} ms after it was due`, async () => {
    const templates = gatedFetch();
    const { visuals, events, entry, loading } = await cues({
      fetch: templates.fetch,
      wait: false,
    });
    const realNow = performance.now.bind(performance);
    let offset = 0;
    const now = vi
      .spyOn(performance, "now")
      .mockImplementation(() => realNow() + offset);
    try {
      visuals.handleCommand({ type: "visual.show", id: "a", card: "hello" });
      await tick(10);
      offset = MAX_LATE_SHOW_MS + 500;
      templates.open();
      await loading;
      await vi.waitFor(() => expect(events("a")).toContain("skipped"));
      expect(entry("a", "skipped")?.detail).toMatch(/^expired/);
      expect(events("a")).not.toContain("shown");
    } finally {
      now.mockRestore();
    }
    visuals.destroy();
  });

  it("drops a waiting cue when a hide comes first", async () => {
    const templates = gatedFetch();
    const { visuals, events, entry, loading } = await cues({
      fetch: templates.fetch,
      wait: false,
    });
    visuals.handleCommand({ type: "visual.show", id: "a", card: "hello" });
    visuals.handleCommand({ type: "visual.hide" });
    templates.open();
    await loading;
    await tick(20);
    expect(events("a")).toEqual(["cancelled"]);
    expect(entry("a", "cancelled")?.detail).toBe("hidden before it was shown");
    visuals.destroy();
  });

  it("drops a waiting show when a newer show comes", async () => {
    const templates = gatedFetch();
    const { visuals, events, entry, loading, player } = await cues({
      fetch: templates.fetch,
      wait: false,
    });
    visuals.handleCommand({ type: "visual.show", id: "a", card: "hello" });
    visuals.handleCommand({ type: "visual.show", id: "b", card: "other" });
    expect(entry("a", "cancelled")?.detail).toBe("superseded by b");
    templates.open();
    await loading;
    await vi.waitFor(() => expect(events("b")).toContain("shown"));
    expect(events("a")).toEqual(["cancelled"]);
    expect(player().data.at(-1)).toEqual({ title: "Other" });
    visuals.destroy();
  });

  it("drops a waiting cue with a clear detail when its template fails", async () => {
    const templates = gatedFetch("<html>tampered</html>");
    const { visuals, events, entry, loading } = await cues({
      fetch: templates.fetch,
      wait: false,
    });
    visuals.handleCommand({ type: "visual.show", id: "a", card: "hello" });
    templates.open();
    await loading;
    await vi.waitFor(() => expect(events("a")).toEqual(["failed"]));
    expect(entry("a", "failed")?.detail).toBe('template "card" failed to load');
    visuals.destroy();
  });

  it("drops an unknown card at once", async () => {
    const templates = gatedFetch();
    const { visuals, log, loading } = await cues({
      fetch: templates.fetch,
      wait: false,
    });
    await vi.waitFor(() => expect(visuals.cardIds).toContain("hello"));
    visuals.handleCommand({ type: "visual.show", id: "a", card: "nope" });
    expect(log.at(-1)).toMatchObject({
      id: "a",
      event: "failed",
      detail: "unknown card",
    });
    templates.open();
    await loading;
    visuals.destroy();
  });
});

describe("HyperFramesVisuals cue order", () => {
  it("cancels a show waiting on its delay when a hide comes", async () => {
    const { visuals, events, entry } = await cues({
      options: { showDelayMs: 80 },
    });
    visuals.handleCommand({ type: "visual.show", id: "a", card: "hello" });
    await tick(20);
    visuals.handleCommand({ type: "visual.hide" });
    await tick(150);
    expect(events("a")).toEqual(["prepared", "cancelled"]);
    expect(entry("a", "cancelled")?.detail).toBe("hidden before it was shown");
    visuals.destroy();
  });

  it("cancels a show whose props are being applied when a hide comes", async () => {
    const { visuals, events, player } = await cues();
    await visuals.show("hello");
    const applying = gate();
    FakePlayer.applyGate = applying.promise;
    try {
      // Same template: its props go in when it shows, after the first card is taken down.
      visuals.handleCommand({ type: "visual.show", id: "b", card: "other" });
      await vi.waitFor(() =>
        expect(player().data.at(-1)).toEqual({ title: "Other" }),
      );
      await visuals.hide();
    } finally {
      FakePlayer.applyGate = null;
      applying.open();
    }
    await tick(30);
    expect(events("b")).toEqual(["prepared", "cancelled"]);
    expect(player().style.visibility).toBe("hidden");
    expect(visuals.currentLayout).toBeNull();
    visuals.destroy();
  });

  it("lets a newer show supersede an older one still waiting on its delay", async () => {
    const { visuals, events, entry, player } = await cues({
      options: { showDelayMs: 60 },
    });
    visuals.handleCommand({ type: "visual.show", id: "a", card: "hello" });
    await tick(10);
    visuals.handleCommand({ type: "visual.show", id: "b", card: "other" });
    await vi.waitFor(() => expect(events("b")).toContain("shown"));
    await tick(80);
    expect(events("a")).toEqual(["prepared", "cancelled"]);
    expect(entry("a", "cancelled")?.detail).toBe("superseded by b");
    expect(player().data.at(-1)).toEqual({ title: "Other" });
    visuals.destroy();
  });

  it("cancels a page show still applying when a newer page show comes", async () => {
    const { visuals, events, player } = await cues();
    const applying = gate();
    FakePlayer.applyGate = applying.promise;
    const first = visuals.show("hello");
    await tick(5);
    FakePlayer.applyGate = null;
    const second = visuals.show("other");
    applying.open();
    await Promise.all([first, second]);
    expect(events("client-1")).toEqual(["cancelled"]);
    expect(events("client-2")).toEqual(["prepared", "shown"]);
    expect(player().data.at(-1)).toEqual({ title: "Other" });
    visuals.destroy();
  });
});

describe("HyperFramesVisuals fillable props", () => {
  it("shows a card with the agent's fill values over the card's props", async () => {
    const { visuals, events, player } = await cues();
    visuals.handleCommand({
      type: "visual.show",
      id: "a",
      card: "headline",
      props: { title: "Rates cut" },
    });
    await vi.waitFor(() => expect(events("a")).toContain("shown"));
    expect(player().data.at(-1)).toEqual({ badge: "NEW", title: "Rates cut" });
    visuals.destroy();
  });

  it("uses the card's value as the fallback for a fill prop", async () => {
    const { visuals, events, player } = await cues();
    visuals.handleCommand({ type: "visual.show", id: "a", card: "titled" });
    await vi.waitFor(() => expect(events("a")).toContain("shown"));
    expect(player().data.at(-1)).toEqual({ title: "Default" });
    visuals.handleCommand({
      type: "visual.show",
      id: "b",
      card: "titled",
      props: { title: "Custom" },
    });
    await vi.waitFor(() => expect(events("b")).toContain("shown"));
    expect(player().data.at(-1)).toEqual({ title: "Custom" });
    visuals.destroy();
  });

  it("uses the prepare's props when the show has none, and the show's when it does", async () => {
    const { visuals, events, player } = await cues();
    visuals.handleCommand({
      type: "visual.prepare",
      id: "a",
      card: "headline",
      props: { title: "From prepare" },
    });
    visuals.handleCommand({ type: "visual.show", id: "a", card: "headline" });
    await vi.waitFor(() => expect(events("a")).toContain("shown"));
    expect(player().data.at(-1)).toMatchObject({ title: "From prepare" });

    visuals.handleCommand({
      type: "visual.prepare",
      id: "b",
      card: "headline",
      props: { title: "From prepare" },
    });
    visuals.handleCommand({
      type: "visual.show",
      id: "b",
      card: "headline",
      props: { title: "From show" },
    });
    await vi.waitFor(() => expect(events("b")).toContain("shown"));
    expect(player().data.at(-1)).toMatchObject({ title: "From show" });
    visuals.destroy();
  });

  it.each([
    [
      "a prop that isn't in fill",
      { title: "x", items: "y" },
      /"items" is not a fill prop/,
    ],
    ["a value that isn't a string", { title: 3 }, /"title" must be a string/],
    [
      "a value over max_length",
      { title: "x".repeat(41) },
      /"title" is longer than 40/,
    ],
    [
      "no value for a required fill prop",
      { badge: "HOT" },
      /missing required "title"/,
    ],
    ["props that aren't an object", ["x"], /props must be an object/],
  ])("drops an agent cue with %s", async (_what, props, detail) => {
    const { visuals, events, entry } = await cues();
    visuals.handleCommand({
      type: "visual.show",
      id: "a",
      card: "headline",
      props,
    } as never);
    expect(events("a")).toEqual(["failed"]);
    expect(entry("a", "failed")?.detail).toMatch(/^bad props: /);
    expect(entry("a", "failed")?.detail).toMatch(detail);
    await tick(20);
    expect(events("a")).toEqual(["failed"]);
    visuals.destroy();
  });

  it("drops a prepare with bad props, and the show for it then needs good ones", async () => {
    const { visuals, events, fake } = await cues();
    visuals.handleCommand({
      type: "visual.prepare",
      id: "a",
      card: "headline",
    });
    expect(events("a")).toEqual(["failed"]);
    await tick(5);
    expect(fake.sent).toContainEqual(
      expect.objectContaining({ type: "visual.failed", id: "a" }),
    );
    visuals.destroy();
  });

  it("counts max_length in code points", async () => {
    const { visuals, events } = await cues();
    visuals.handleCommand({
      type: "visual.show",
      id: "a",
      card: "headline",
      props: { title: "😀".repeat(40) },
    });
    await vi.waitFor(() => expect(events("a")).toContain("shown"));
    visuals.handleCommand({
      type: "visual.show",
      id: "b",
      card: "headline",
      props: { title: "😀".repeat(41) },
    });
    expect(events("b")).toEqual(["failed"]);
    visuals.destroy();
  });

  it("lets the page set any declared prop within its limits", async () => {
    const { visuals, events, player } = await cues();
    await visuals.show("hello", { items: ["one", "two"], badge: "NEW" });
    expect(events("client-1")).toEqual(["prepared", "shown"]);
    expect(player().data.at(-1)).toEqual({
      title: "Hello",
      items: ["one", "two"],
      badge: "NEW",
    });
    visuals.destroy();
  });

  it.each([
    ["an undeclared prop", { subtitle: "x" }, /"subtitle" is not a prop/],
    ["a list for a string", { badge: ["x"] }, /"badge" must be a string/],
    ["a string for a list", { items: "x" }, /"items" must be a list/],
    ["too many items", { items: ["a", "b", "c", "d"] }, /more than 3 items/],
    ["an item over max_length", { items: ["x".repeat(61)] }, /longer than 60/],
    ["a string over max_length", { badge: "x".repeat(21) }, /longer than 20/],
  ])("refuses page props with %s", async (_what, props, detail) => {
    const { visuals, events, entry } = await cues();
    await visuals.show("hello", props as never);
    expect(events("client-1")).toEqual(["failed"]);
    expect(entry("client-1", "failed")?.detail).toMatch(/^bad props: /);
    expect(entry("client-1", "failed")?.detail).toMatch(detail);
    visuals.destroy();
  });

  it("needs the page to fill a required fill prop the card has no value for", async () => {
    const { visuals, events, entry } = await cues();
    await visuals.show("headline");
    expect(entry("client-1", "failed")?.detail).toBe(
      'bad props: missing required "title"',
    );
    await visuals.show("headline", { title: "From the page" });
    expect(events("client-2")).toEqual(["prepared", "shown"]);
    visuals.destroy();
  });

  it("replaces a card shown again with new props, and keeps it with the same ones", async () => {
    const { visuals, events, entry, player } = await cues();
    const show = (id: string, title: string) =>
      visuals.handleCommand({
        type: "visual.show",
        id,
        card: "headline",
        props: { title },
      });
    show("a", "First");
    await vi.waitFor(() => expect(events("a")).toContain("shown"));
    show("b", "Second");
    await vi.waitFor(() => expect(events("b")).toContain("shown"));
    expect(entry("b", "shown")?.detail).toBeUndefined();
    expect(player().data.at(-1)).toEqual({ badge: "NEW", title: "Second" });
    expect(player().style.visibility).toBe("visible");

    const applied = player().data.length;
    show("c", "Second");
    await vi.waitFor(() => expect(events("c")).toContain("shown"));
    expect(entry("c", "shown")?.detail).toBe("kept");
    expect(player().data.length).toBe(applied);
    visuals.destroy();
  });

  it("tells the agent each card's fill props, and nothing for cards without", async () => {
    const { visuals, fake } = await cues();
    await tick(5);
    const attach = fake.sent.find(
      (m) => (m as { type?: string }).type === "visual.attach",
    ) as { cards: { cards: Record<string, Record<string, unknown>> } };
    expect(attach.cards.cards.headline).toEqual({
      template: "card",
      when: "news",
      props: { badge: "NEW" },
      fill: {
        title: { max_length: 40, required: true },
        badge: { max_length: 20, required: false },
      },
    });
    expect(attach.cards.cards.titled!.fill).toEqual({
      title: { max_length: 40, required: false },
    });
    expect(attach.cards.cards.hello).not.toHaveProperty("fill");
    visuals.destroy();
  });

  it.each([
    ["a list prop", ["items"]],
    ["an undeclared prop", ["subtitle"]],
    ["a repeated name", ["title", "title"]],
    ["more than four names", ["title", "badge", "title", "badge", "title"]],
  ])("refuses a card whose fill names %s", async (_what, fill) => {
    const cards: PackCards = {
      ...FILL_CARDS,
      cards: {
        ...FILL_CARDS.cards,
        broken: { template: "card", when: "x", props: {}, fill },
      },
    };
    const { visuals, log, fake, events, entry } = await cues({ cards });
    expect(log.find((e) => e.id === "card:broken")).toMatchObject({
      event: "failed",
      detail: expect.stringMatching(/^fill: /),
    });
    await tick(5);
    const attach = fake.sent.find(
      (m) => (m as { type?: string }).type === "visual.attach",
    ) as { cards: { cards: Record<string, unknown> } };
    expect(attach.cards.cards).not.toHaveProperty("broken");
    expect(attach.cards.cards).toHaveProperty("headline");
    visuals.handleCommand({ type: "visual.show", id: "a", card: "broken" });
    expect(events("a")).toEqual(["failed"]);
    expect(entry("a", "failed")?.detail).toMatch(/^bad card: fill: /);
    visuals.destroy();
  });
});

describe("HyperFramesVisuals visual.update", () => {
  async function shownHeadline() {
    const ctx = await cues();
    ctx.visuals.handleCommand({
      type: "visual.show",
      id: "a",
      card: "headline",
      props: { title: "Rates cut" },
    });
    await vi.waitFor(() => expect(ctx.events("a")).toContain("shown"));
    return ctx;
  }

  it("merges the update into the visible card's props", async () => {
    const { visuals, player } = await shownHeadline();
    visuals.handleCommand({
      type: "visual.update",
      id: "a",
      props: { badge: "HOT" },
    });
    expect(player().data.at(-1)).toEqual({ title: "Rates cut", badge: "HOT" });
    visuals.handleCommand({
      type: "visual.update",
      id: "a",
      props: { title: "Rates held" },
    });
    expect(player().data.at(-1)).toEqual({ title: "Rates held", badge: "HOT" });
    visuals.destroy();
  });

  it.each([
    ["a prop that isn't in fill", { items: "y" }, /"items" is not a fill prop/],
    [
      "a value over max_length",
      { title: "x".repeat(5000) },
      /"title" is longer than 40/,
    ],
    ["a bare string", "PWNED", /props must be an object/],
    ["a value that isn't a string", { title: 3 }, /"title" must be a string/],
  ])("refuses an update with %s", async (_what, props, detail) => {
    const { visuals, player, entry } = await shownHeadline();
    const applied = player().data.length;
    visuals.handleCommand({ type: "visual.update", id: "a", props } as never);
    expect(player().data).toHaveLength(applied);
    expect(entry("a", "failed")?.detail).toMatch(/^bad update: /);
    expect(entry("a", "failed")?.detail).toMatch(detail);
    visuals.destroy();
  });

  it("refuses a non-fill prop on a card shown by the agent with none", async () => {
    const { visuals, events, player, entry } = await cues();
    visuals.handleCommand({ type: "visual.show", id: "a", card: "hello" });
    await vi.waitFor(() => expect(events("a")).toContain("shown"));
    visuals.handleCommand({
      type: "visual.update",
      id: "a",
      props: { title: "PWNED" },
    });
    expect(player().data.at(-1)).toEqual({ title: "Hello" });
    expect(entry("a", "failed")?.detail).toMatch(/"title" is not a fill prop/);
    visuals.destroy();
  });
});

describe("HyperFramesVisuals lifecycle", () => {
  it("adds no player when destroyed while a template loads", async () => {
    const templates = gatedFetch();
    const { visuals, loading } = await cues({
      fetch: templates.fetch,
      wait: false,
    });
    const container = (visuals as unknown as { container: HTMLElement })
      .container;
    await tick(5);
    visuals.destroy();
    templates.open();
    await loading;
    await tick(20);

    expect(container.querySelectorAll("hyperframes-player")).toHaveLength(0);
    expect(
      (visuals as unknown as { slots: Map<string, unknown> }).slots.size,
    ).toBe(0);
  });

  it("adds no player when detached while the session's pack is fetched", async () => {
    const container = document.body.appendChild(document.createElement("div"));
    const fetchTemplate = vi.fn<typeof fetch>(async () => new Response(HTML));
    const visuals = new HyperFramesVisuals({
      container,
      loader: { fetch: fetchTemplate },
    });
    const fake = fakeContext(BUNDLE);
    const bundle = gate();
    fake.holdBundle(bundle.promise);
    visuals.attach(fake.context);
    fake.emit(SessionEvent.SESSION_STREAM_READY);
    const loaded = visuals.loaded;
    visuals.detach();
    bundle.open();
    await loaded;
    await tick(20);

    expect(fetchTemplate).not.toHaveBeenCalled();
    expect(container.querySelectorAll("hyperframes-player")).toHaveLength(0);
    expect(
      (visuals as unknown as { slots: Map<string, unknown> }).slots.size,
    ).toBe(0);
    visuals.destroy();
  });

  it("settles a show waiting for the session's pack when detached", async () => {
    const log: VisualLogEntry[] = [];
    const visuals = new HyperFramesVisuals({
      container: document.body.appendChild(document.createElement("div")),
      onLog: (entry) => log.push(entry),
    });
    const fake = fakeContext(BUNDLE);
    visuals.attach(fake.context);
    const shown = visuals.show("hello");
    await tick(5);

    visuals.detach();

    await expect(
      Promise.race([shown.then(() => "settled"), tick(200).then(() => "hung")]),
    ).resolves.toBe("settled");
    expect(log.at(-1)).toMatchObject({
      card: "hello",
      event: "cancelled",
      detail: "detached",
    });
    visuals.destroy();
  });

  it("loads the next session's own pack when re-attached", async () => {
    const log: VisualLogEntry[] = [];
    const container = document.body.appendChild(document.createElement("div"));
    const visuals = new HyperFramesVisuals({
      container,
      onLog: (entry) => log.push(entry),
      loader: { fetch: async () => new Response(HTML) },
    });
    const first = fakeContext(BUNDLE);
    visuals.attach(first.context);
    first.emit(SessionEvent.SESSION_STREAM_READY);
    await visuals.loaded;
    expect(visuals.cardIds).toEqual(["hello"]);

    visuals.detach();
    // The first session's cards and players are gone with it.
    expect(visuals.cardIds).toEqual([]);
    expect(container.querySelectorAll("hyperframes-player")).toHaveLength(0);

    const second = fakeContext({
      ...BUNDLE,
      pack_id: "vp_other",
      cards: { other: CARDS.cards.hello! },
    });
    visuals.attach(second.context);
    second.emit(SessionEvent.SESSION_STREAM_READY);
    await visuals.loaded;

    expect(second.apiGet).toHaveBeenCalledWith(SESSION_BUNDLE_PATH);
    expect(visuals.cardIds).toEqual(["other"]);
    expect(log.at(-1)).toMatchObject({
      event: "loaded",
      detail: "vp_other@1.0.0",
    });
    visuals.destroy();
  });

  it("loads the next session's pack after the last one failed to load", async () => {
    const visuals = new HyperFramesVisuals({
      container: document.body.appendChild(document.createElement("div")),
      loader: { fetch: async () => new Response(HTML) },
    });
    const first = fakeContext();
    visuals.attach(first.context);
    first.emit(SessionEvent.SESSION_STREAM_READY);
    await visuals.loaded;
    visuals.detach();

    const second = fakeContext(BUNDLE);
    visuals.attach(second.context);
    // A show before the new pack arrives waits for it instead of hanging or failing.
    const shown = visuals.show("hello");
    second.emit(SessionEvent.SESSION_STREAM_READY);
    await visuals.loaded;

    expect(second.apiGet).toHaveBeenCalledWith(SESSION_BUNDLE_PATH);
    expect(visuals.cardIds).toEqual(["hello"]);
    await expect(
      Promise.race([shown.then(() => "settled"), tick(500).then(() => "hung")]),
    ).resolves.toBe("settled");
    visuals.destroy();
  });

  it("refuses to load a template into a frame that keeps allow-same-origin", async () => {
    FakePlayer.keepSameOrigin = true;
    try {
      const { visuals, container, log } = setup();
      await visuals.load();
      expect(container.querySelector("hyperframes-player")).toBeNull();
      expect(log.at(-1)).toMatchObject({
        id: "template:card",
        event: "failed",
        detail: expect.stringMatching(
          /not sandboxed without allow-same-origin/,
        ),
      });
      visuals.destroy();
    } finally {
      FakePlayer.keepSameOrigin = false;
    }
  });

  it("logs hidden even when the exit never ends", async () => {
    const { visuals, events } = await cues();
    visuals.handleCommand({ type: "visual.show", id: "a", card: "hello" });
    await vi.waitFor(() => expect(events("a")).toContain("shown"));
    vi.spyOn(
      visuals as unknown as { playExit: () => Promise<void> },
      "playExit",
    ).mockRejectedValue(new Error("timed out waiting for ended"));

    visuals.handleCommand({ type: "visual.hide" });

    await vi.waitFor(() => expect(events("a")).toContain("hidden"));
    visuals.destroy();
  });

  it("doesn't send its card list to a session that has stopped", async () => {
    const { visuals } = setup();
    await visuals.load();
    const fake = fakeContext();
    fake.session.state = SessionState.DISCONNECTED;
    visuals.attach(fake.context);
    await tick(5);

    expect(fake.sent).toEqual([]);
    expect(
      (visuals as unknown as { announceTimer: unknown }).announceTimer,
    ).toBeNull();
    visuals.destroy();
  });
});
