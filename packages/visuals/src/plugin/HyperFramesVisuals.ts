/**
 * Visual Packs session plugin. Loads a compiled pack (format v1), keeps one preloaded player
 * per template, and shows cards when the agent (FULL) or the page (LITE) asks. Each template
 * is fetched, checked against the manifest's SHA-256, sealed with the CSP and the visuals
 * runtime, and shown as `srcdoc` in an opaque-origin `hyperframes-player`.
 */
import {
  AgentEventsEnum,
  SessionEvent,
  type SessionPlugin,
  type SessionPluginContext,
} from "@heygen/liveavatar-web-sdk";
import type { HyperframesPlayer } from "@hyperframes/player";
import {
  type FetchTemplateOptions,
  loadTemplate,
  watchTemplateFrame,
} from "../loader/loader";
import { AudioOnsetTracker, type AudioOnsetOptions } from "./audioOnset";
import type { Box, CardPlacement, PipCorner } from "./placement";
import { VisualStage, type VisualStageOptions } from "./stage";
import {
  type HostedManifest,
  type HostedTemplate,
  RUNTIME_VERSION,
} from "../types";

export const VISUAL_TOPIC = "agent-visual";

type Props = Record<string, unknown>;

export interface PackCard {
  template: string;
  when: string;
  props: Props;
}

export interface PackCards {
  pack: string;
  version: string;
  cards: Record<string, PackCard>;
}

/** Messages the agent publishes on the visual topic. */
export type VisualCommand =
  | { type: "visual.attached" }
  | { type: "visual.prepare"; id: string; card: string; sent_at?: number }
  | {
      type: "visual.show";
      id: string;
      card: string;
      sent_at?: number;
      anchor_s?: number;
      /** Where the reply's first word starts in its audio; anchors count from the audio start. */
      speech_start_s?: number;
    }
  | { type: "visual.update"; id: string; props: Props }
  | { type: "visual.hide"; id?: string }
  | { type: "visual.cancel"; id: string };

export type VisualSource = "agent" | "client";

/** How an agent show was timed: from the viewer's audio onset, or by the fixed delay. */
export type VisualTiming = "audio" | "fixed";

/** What `GET /v1/visual-packs/session-bundle` returns for a session started with a pack. */
export interface SessionVisualBundle {
  pack_id: string;
  version: string;
  version_id: string;
  base_url: string;
  manifest: HostedManifest;
  cards: Record<string, PackCard>;
}

export const SESSION_BUNDLE_PATH = "/v1/visual-packs/session-bundle";

/** One entry in the trigger log, also sent back to the agent as an acknowledgement. */
export interface VisualLogEntry {
  id: string;
  card: string | null;
  source: VisualSource;
  event:
    | "attached"
    | "loaded"
    | "prepared"
    | "shown"
    | "hidden"
    | "cancelled"
    | "failed"
    | "ignored"
    | "skipped"
    | "violation";
  /** ms since the plugin loaded (performance clock), for local timing. */
  at_ms: number;
  /** Wall-clock time (Date.now), to line up with agent-side logs. */
  wall_ms: number;
  /** Time from the command arriving to this event. */
  latency_ms?: number;
  /** Agent's send time, if it included one. */
  agent_sent_at?: number;
  /** Seconds into the reply's audio where the card's anchor word starts (agent shows). */
  anchor_s?: number;
  /** How an agent show was timed, and how long it waited after arriving. */
  timing?: VisualTiming;
  delay_ms?: number;
  detail?: string;
}

export interface HyperFramesVisualsOptions {
  /**
   * Base URL of a pack version: the compiled templates (and, by default, manifest.json and
   * cards.json) live there. Omit it to show the pack the session was started with: the plugin
   * then loads that pack itself, from the LiveAvatar API, once the session is connected.
   */
  packUrl?: string;
  /**
   * The manifest to check template hashes against. Pass the copy the LiveAvatar API returned
   * with the session; if omitted, `manifest.json` is fetched from `packUrl` (prototype only).
   */
  manifest?: HostedManifest;
  /** Cards for `visual.attach`; if omitted, `cards.json` is fetched from `packUrl`. */
  cards?: PackCards;
  /** Overrides for the loader (GSAP / runtime sources, fetch); for tests and tools. */
  loader?: FetchTemplateOptions;
  /**
   * The element that holds the avatar video, or its options (the avatar's face box, the page's
   * controls). The plugin adds a card layer to it and places each card clear of the avatar's
   * head and shoulders and the page's controls; a `full` card shrinks the avatar into a free
   * corner. A card that fits none of its layouts is skipped. This is all a page needs.
   */
  stage?: HTMLElement | VisualStageOptions;
  /**
   * Instead of `stage`: an element that only holds the players, for showing cards outside the
   * video (the avatar is never moved). The plugin manages its children.
   */
  container?: HTMLElement;
  /** Called when the layout changes: the shown card's layout, or null when none is shown. */
  onLayoutChange?: (layout: string | null) => void;
  /**
   * `fill` (default): each card fills the container, scaled to fit. `overlay`: the container
   * covers the avatar video and each card is placed by its template's first layout hint:
   * `side` in a column on the right, `lower_third` in a band along the bottom; any other
   * layout fills the container.
   */
  placement?: "fill" | "overlay";
  onLog?: (entry: VisualLogEntry) => void;
  /**
   * `audio` (default): show an agent card when the viewer hears its word, measured from when
   * the viewer starts hearing the reply. `fixed`: wait `showDelayMs` after the agent's show.
   */
  timing?: VisualTiming;
  /**
   * Wait before an agent show when it can't be timed from the audio (and always with
   * `timing: "fixed"`), in ms. The agent sends a show when the avatar reaches the word on
   * the server; the viewer hears it a little later. Default 250.
   */
  showDelayMs?: number;
  /** With audio timing, how far ahead of its word a card starts to enter, in ms. Default 100. */
  showLeadMs?: number;
  /** Tuning for finding the reply's onset in the avatar's audio. */
  onset?: AudioOnsetOptions;
}

interface Slot {
  name: string;
  template: HostedTemplate;
  player: HyperframesPlayer;
  ready: Promise<void>;
  unwatch: () => void;
}

interface Pending {
  id: string;
  card: string;
  source: VisualSource;
  receivedAt: number;
  agentSentAt?: number;
  anchorS?: number;
  timing?: VisualTiming;
  delayMs?: number;
  applied: Promise<void>;
  /** The template was on screen with another card when this one was prepared. */
  deferred: boolean;
}

const APPLY_TIMEOUT_MS = 2000;
const READY_TIMEOUT_MS = 30_000;
const ANNOUNCE_INTERVAL_MS = 1500;
const ANNOUNCE_MAX_TRIES = 40;
const DEFAULT_SHOW_DELAY_MS = 250;
const DEFAULT_SHOW_LEAD_MS = 100;
/** Never hold a show longer than this, whatever the anchor says. */
const MAX_SHOW_WAIT_MS = 15_000;
/**
 * The agent can send a show before the viewer hears the reply start (its clock runs ahead
 * of the viewer's audio). Wait this long for the onset before falling back to the fixed delay.
 */
const ONSET_WAIT_MS = 800;

/** A player's style for a box on the stage (fractions of the stage). */
export function boxStyle(box: Box): Partial<CSSStyleDeclaration> {
  const pct = (n: number): string => `${Math.round(n * 100000) / 1000}%`;
  return {
    inset: "auto",
    left: pct(box.x),
    top: pct(box.y),
    width: pct(box.w),
    height: pct(box.h),
    right: "auto",
    bottom: "auto",
    maxWidth: "none",
    aspectRatio: "auto",
  };
}

/** Where a card sits in the container; see `HyperFramesVisualsOptions.placement`. */
export function placementStyle(
  placement: HyperFramesVisualsOptions["placement"],
  template: HostedTemplate,
): Partial<CSSStyleDeclaration> {
  const aspectRatio = `${template.width} / ${template.height}`;
  if (placement === "overlay" && template.layouts[0] === "side") {
    return {
      top: "4%",
      bottom: "4%",
      right: "3%",
      left: "auto",
      height: "92%",
      width: "auto",
      maxWidth: "45%",
      aspectRatio,
    };
  }
  if (placement === "overlay" && template.layouts[0] === "lower_third") {
    return {
      left: "4%",
      right: "4%",
      bottom: "5%",
      top: "auto",
      width: "92%",
      height: "auto",
      aspectRatio,
    };
  }
  return { inset: "0", width: "100%", height: "100%" };
}

function withSlash(url: string): string {
  return url.endsWith("/") ? url : `${url}/`;
}

async function fetchJson<T>(url: string): Promise<T> {
  const response = await fetch(url, { credentials: "omit" });
  if (!response.ok) {
    throw new Error(`fetch ${url}: HTTP ${response.status}`);
  }
  return (await response.json()) as T;
}

function once(
  target: EventTarget,
  name: string,
  timeoutMs: number,
): Promise<Event> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      target.removeEventListener(name, onEvent);
      reject(new Error(`timed out waiting for ${name}`));
    }, timeoutMs);
    const onEvent = (event: Event): void => {
      clearTimeout(timer);
      target.removeEventListener(name, onEvent);
      resolve(event);
    };
    target.addEventListener(name, onEvent);
  });
}

export class HyperFramesVisuals implements SessionPlugin {
  readonly name = "hyperframes-visuals";

  private context: SessionPluginContext | null = null;
  private unsubscribe: (() => void) | null = null;
  private manifest: HostedManifest | null = null;
  private cards: PackCards | null = null;
  private slots = new Map<string, Slot>();
  private pending = new Map<string, Pending>();
  private visible: {
    id: string;
    slot: Slot;
    source: VisualSource;
    card: string;
  } | null = null;
  private readonly t0 = performance.now();
  private counter = 0;
  private announced = false;
  private announceTimer: ReturnType<typeof setInterval> | null = null;
  private announceTries = 0;
  private announceFailureLogged = false;
  private readonly onset: AudioOnsetTracker;
  private sessionLoad: Promise<void> | null = null;

  private readonly stage: VisualStage | null = null;
  private readonly container: HTMLElement;
  private layout: string | null = null;

  constructor(private readonly options: HyperFramesVisualsOptions) {
    this.onset = new AudioOnsetTracker(options.onset);
    if (options.stage) {
      this.stage = new VisualStage(
        options.stage instanceof HTMLElement
          ? { stage: options.stage }
          : options.stage,
      );
      this.container = this.stage.layer;
    } else if (options.container) {
      this.container = options.container;
    } else {
      throw new Error("HyperFramesVisuals needs a stage or a container");
    }
  }

  /** The layout of the card on screen, or null. */
  get currentLayout(): string | null {
    return this.layout;
  }

  private pipCorner: PipCorner | undefined;

  private setLayout(layout: string | null, pipCorner?: PipCorner): void {
    if (layout === this.layout && pipCorner === this.pipCorner) {
      return;
    }
    const changed = layout !== this.layout;
    this.layout = layout;
    this.pipCorner = pipCorner;
    this.stage?.apply(layout, pipCorner);
    if (changed) {
      this.options.onLayoutChange?.(layout);
    }
  }

  /** True when the pack comes from the session (no `packUrl`). */
  get fromSession(): boolean {
    return !this.options.packUrl;
  }

  /** In session mode, settles once the session's pack has loaded (or failed to). */
  get loaded(): Promise<void> | null {
    return this.sessionLoad;
  }

  /** The manifest the pack was verified against (after `load()`). */
  get packManifest(): HostedManifest | null {
    return this.manifest;
  }

  get cardIds(): string[] {
    return Object.keys(this.cards?.cards ?? {});
  }

  getCard(id: string): PackCard | undefined {
    return this.cards?.cards[id];
  }

  /**
   * Fetch the pack and preload one hidden player per template. Call before showing. A template
   * that fails to load or verify is left out (and logged); its cards then fail to show.
   */
  async load(): Promise<void> {
    if (!this.options.packUrl) {
      throw new Error(
        "no packUrl: the session's pack loads by itself once the plugin is attached",
      );
    }
    const base = this.options.packUrl;
    const [manifest, cards] = await Promise.all([
      this.options.manifest ??
        fetchJson<HostedManifest>(`${withSlash(base)}manifest.json`),
      this.options.cards ??
        fetchJson<PackCards>(`${withSlash(base)}cards.json`),
    ]);
    await this.loadPack(base, manifest, cards);
  }

  /** Fetch the pack the session was started with and load it (session mode). */
  private loadFromSession(): void {
    if (this.sessionLoad || !this.context) {
      return;
    }
    const context = this.context;
    this.sessionLoad = (async () => {
      try {
        const bundle =
          await context.apiGet<SessionVisualBundle>(SESSION_BUNDLE_PATH);
        await this.loadPack(bundle.base_url, bundle.manifest, {
          pack: bundle.pack_id,
          version: bundle.version,
          cards: bundle.cards,
        });
        this.log({
          id: "pack",
          card: null,
          source: "client",
          event: "loaded",
          detail: `${bundle.pack_id}@${bundle.version}`,
        });
      } catch (error) {
        this.log({
          id: "pack",
          card: null,
          source: "client",
          event: "failed",
          detail: `session pack: ${String(error)}`,
        });
      }
    })();
  }

  private async loadPack(
    packUrl: string,
    manifest: HostedManifest,
    cards: PackCards,
  ): Promise<void> {
    await import("@hyperframes/player");
    const base = withSlash(packUrl);
    if (manifest.schema !== 1 || manifest.runtime !== RUNTIME_VERSION) {
      throw new Error(
        `unsupported visual pack (schema ${manifest.schema}, runtime ${manifest.runtime})`,
      );
    }
    this.manifest = manifest;
    this.cards = cards;
    const loads = Object.entries(manifest.templates).map(
      async ([name, template]) => {
        try {
          const html = await loadTemplate(base, template, this.options.loader);
          this.createSlot(name, template, html);
        } catch (error) {
          this.log({
            id: `template:${name}`,
            card: null,
            source: "client",
            event: "failed",
            detail: String(error),
          });
        }
      },
    );
    await Promise.all(loads);
    await Promise.all(
      [...this.slots.values()].map((slot) =>
        slot.ready.catch((error: unknown) => {
          this.log({
            id: `template:${slot.name}`,
            card: null,
            source: "client",
            event: "failed",
            detail: String(error),
          });
          this.removeSlot(slot);
        }),
      ),
    );
    this.announce();
  }

  private createSlot(
    name: string,
    template: HostedTemplate,
    html: string,
  ): void {
    const player = document.createElement(
      "hyperframes-player",
    ) as HyperframesPlayer;
    player.setAttribute("sandbox-origin", "opaque");
    player.setAttribute("width", String(template.width));
    player.setAttribute("height", String(template.height));
    player.setAttribute("muted", "");
    player.setAttribute("disable-click-to-play", "");
    player.setAttribute("disable-fullscreen", "");
    player.setAttribute("assets-loading-ui", "none");
    player.dataset.template = name;
    // The player scales the composition to fit its box and keeps its shape.
    player.style.display = "block";
    // The player paints #000 by default; packs are transparent around the card.
    player.style.background = "transparent";
    player.style.visibility = "hidden";
    player.style.position = "absolute";
    Object.assign(
      player.style,
      placementStyle(this.stage ? "overlay" : this.options.placement, template),
    );
    const ready = Promise.race([
      once(player, "ready", READY_TIMEOUT_MS),
      once(player, "error", READY_TIMEOUT_MS + 1000).then((event) => {
        const detail = (event as CustomEvent<{ message?: string }>).detail;
        throw new Error(`player error: ${detail?.message ?? "unknown"}`);
      }),
    ]).then(() => {
      player.seek(template.segments.enter[0]);
    });
    this.container.appendChild(player);
    const slot: Slot = { name, template, player, ready, unwatch: () => {} };
    slot.unwatch = watchTemplateFrame(player.iframeElement, {
      onSecondDocument: () => this.onFrameNavigated(slot),
      onViolation: (violation) =>
        this.log({
          id: `template:${name}`,
          card: null,
          source: "client",
          event: "violation",
          detail: `${violation.directive} blocked ${violation.blocked || violation.sample}`,
        }),
      onRuntimeError: (message) =>
        this.log({
          id: `template:${name}`,
          card: null,
          source: "client",
          event: "failed",
          detail: message,
        }),
    });
    this.slots.set(name, slot);
    // Set last: the watcher has to see the frame's first load.
    player.setAttribute("srcdoc", html);
  }

  /** The template's frame loaded another document: take it off the page and report it. */
  private onFrameNavigated(slot: Slot): void {
    if (this.slots.get(slot.name) !== slot) {
      return;
    }
    if (this.visible?.slot === slot) {
      this.visible = null;
      this.setLayout(null);
    }
    this.removeSlot(slot);
    this.log(
      {
        id: `template:${slot.name}`,
        card: null,
        source: "client",
        event: "failed",
        detail: "template frame loaded a second document; player destroyed",
      },
      true,
    );
  }

  private removeSlot(slot: Slot): void {
    slot.unwatch();
    slot.player.remove();
    if (this.slots.get(slot.name) === slot) {
      this.slots.delete(slot.name);
    }
  }

  attach(context: SessionPluginContext): void {
    this.context = context;
    this.unsubscribe = context.onData(VISUAL_TOPIC, (payload) =>
      this.handleCommand(payload as VisualCommand),
    );
    context.session.on(SessionEvent.SESSION_STREAM_READY, this.onStreamReady);
    context.session.on(
      AgentEventsEnum.AVATAR_SPEAK_STARTED,
      this.onSpeakStarted,
    );
    if (context.getAvatarAudioTrack()) {
      this.onStreamReady();
    }
    this.announce();
  }

  private readonly onStreamReady = (): void => {
    const track = this.context?.getAvatarAudioTrack();
    if (track && !this.onset.listening && this.timing === "audio") {
      this.onset.listen(track);
    }
    if (this.fromSession) {
      this.loadFromSession();
    }
    this.announce();
  };

  private readonly onSpeakStarted = (): void => {
    // Card lifetime is the agent's call (it sends visual.hide when a reply has no card of its
    // own): it knows the whole reply, while this event can arrive before a later tag does.
    this.onset.arm();
  };

  private get timing(): VisualTiming {
    return this.options.timing ?? "audio";
  }

  /**
   * How long to hold an agent show after it arrives. With audio timing and a known onset, the
   * card enters `showLeadMs` before the viewer hears its word: onset + anchor - lead.
   */
  private async showDelay(
    anchorS: number | undefined,
    speechStartS: number | undefined,
    arrivedAt: number,
  ): Promise<{ timing: VisualTiming; delayMs: number }> {
    if (this.timing === "audio" && anchorS !== undefined) {
      const onset = await this.onset.whenOnset(ONSET_WAIT_MS);
      if (onset !== null) {
        // The onset is when the first word is heard; the anchor counts from the audio start.
        const fromFirstWordS = Math.max(0, anchorS - (speechStartS ?? 0));
        const due =
          onset +
          fromFirstWordS * 1000 -
          (this.options.showLeadMs ?? DEFAULT_SHOW_LEAD_MS);
        return {
          timing: "audio",
          delayMs: Math.min(Math.max(0, due - arrivedAt), MAX_SHOW_WAIT_MS),
        };
      }
    }
    return {
      timing: "fixed",
      delayMs: this.options.showDelayMs ?? DEFAULT_SHOW_DELAY_MS,
    };
  }

  /** Hold an agent show until its word is heard (see `showDelay`), then show it. */
  private async scheduleShow(
    id: string,
    anchorS: number | undefined,
    speechStartS: number | undefined,
  ): Promise<void> {
    const arrivedAt = performance.now();
    const { timing, delayMs } = await this.showDelay(
      anchorS,
      speechStartS,
      arrivedAt,
    );
    const pending = this.pending.get(id);
    if (!pending) {
      return; // cancelled while waiting for the onset
    }
    pending.timing = timing;
    pending.delayMs = Math.round(delayMs);
    const wait = arrivedAt + delayMs - performance.now();
    if (wait > 0) {
      setTimeout(() => void this.showPrepared(id), wait);
    } else {
      void this.showPrepared(id);
    }
  }

  /**
   * Send the card list to the agent (FULL sessions), which adds it to the LLM prompt. The
   * agent may join the room after us, so repeat until it answers with visual.attached.
   */
  private readonly announce = (): void => {
    // A session started with a pack: the agent already has its cards from the API.
    if (!this.context || !this.cards || this.announced || this.fromSession) {
      return;
    }
    if (this.announceTimer === null) {
      this.announceTries = 0;
      this.announceFailureLogged = false;
      this.announceTimer = setInterval(this.announce, ANNOUNCE_INTERVAL_MS);
    }
    if (++this.announceTries > ANNOUNCE_MAX_TRIES) {
      this.stopAnnouncing();
      return;
    }
    this.context
      .sendData(VISUAL_TOPIC, {
        type: "visual.attach",
        cards: this.cards,
      })
      .catch((error: unknown) => {
        // Usually not connected yet; the timer tries again. Log the first failure only.
        if (!this.announceFailureLogged) {
          this.announceFailureLogged = true;
          this.logSendFailure("attach", null, "visual.attach", error);
        }
      });
  };

  private stopAnnouncing(): void {
    if (this.announceTimer !== null) {
      clearInterval(this.announceTimer);
      this.announceTimer = null;
    }
  }

  detach(): void {
    this.stopAnnouncing();
    this.onset.stop();
    this.context?.session.off(
      SessionEvent.SESSION_STREAM_READY,
      this.onStreamReady,
    );
    this.context?.session.off(
      AgentEventsEnum.AVATAR_SPEAK_STARTED,
      this.onSpeakStarted,
    );
    this.announced = false;
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.context = null;
    this.pending.clear();
    this.visible = null;
    this.setLayout(null);
    for (const slot of this.slots.values()) {
      slot.player.pause();
      slot.player.style.visibility = "hidden";
    }
  }

  /** Remove the players from the page. */
  destroy(): void {
    this.detach();
    for (const slot of [...this.slots.values()]) {
      this.removeSlot(slot);
    }
    this.stage?.dispose();
  }

  /** Show a card now, from the page (LITE, or a custom agent's tool call). */
  async show(cardId: string): Promise<void> {
    const id = `client-${++this.counter}`;
    this.prepare(id, cardId, "client");
    await this.showPrepared(id);
  }

  /** Hide the visible card, playing its exit. */
  async hide(): Promise<void> {
    await this.hideVisible("client");
  }

  /** Apply an agent command. Called for each message on the visual topic; public for testing. */
  handleCommand(command: VisualCommand): void {
    switch (command.type) {
      case "visual.attached":
        if (!this.announced) {
          this.announced = true;
          this.stopAnnouncing();
          this.log({
            id: "attach",
            card: null,
            source: "agent",
            event: "attached",
          });
        }
        return;
      case "visual.prepare":
        this.prepare(command.id, command.card, "agent", command.sent_at);
        return;
      case "visual.show":
        if (!this.pending.has(command.id)) {
          this.prepare(command.id, command.card, "agent", command.sent_at);
        }
        {
          // Time the show from its own arrival, not from the earlier prepare.
          const pending = this.pending.get(command.id);
          if (pending) {
            pending.receivedAt = performance.now();
            pending.agentSentAt = command.sent_at;
            pending.anchorS = command.anchor_s;
          }
          void this.scheduleShow(
            command.id,
            command.anchor_s,
            command.speech_start_s,
          );
        }
        return;
      case "visual.update":
        this.update(command.id, command.props);
        return;
      case "visual.hide":
        void this.hideVisible("agent");
        return;
      case "visual.cancel":
        if (this.pending.delete(command.id)) {
          this.log({
            id: command.id,
            card: null,
            source: "agent",
            event: "cancelled",
          });
        }
        return;
      default:
        this.log({
          id: "unknown",
          card: null,
          source: "agent",
          event: "ignored",
          detail: JSON.stringify(command).slice(0, 200),
        });
    }
  }

  private prepare(
    id: string,
    cardId: string,
    source: VisualSource,
    agentSentAt?: number,
  ): void {
    const receivedAt = performance.now();
    const card = this.cards?.cards[cardId];
    const slot = card ? this.slots.get(card.template) : undefined;
    if (!card || !slot) {
      this.log({
        id,
        card: cardId,
        source,
        event: "failed",
        detail: "unknown card or template",
      });
      return;
    }
    // A template shows one card at a time; data goes in when it is shown if that slot is busy.
    const deferred = this.visible?.slot === slot;
    const applied = deferred
      ? Promise.resolve()
      : this.applyProps(slot, card.props);
    this.pending.set(id, {
      id,
      card: cardId,
      source,
      receivedAt,
      agentSentAt,
      applied,
      deferred,
    });
    void applied.then(
      () =>
        this.log({
          id,
          card: cardId,
          source,
          event: "prepared",
          latency_ms: performance.now() - receivedAt,
          agent_sent_at: agentSentAt,
        }),
      (error: unknown) =>
        this.log({
          id,
          card: cardId,
          source,
          event: "failed",
          detail: String(error),
        }),
    );
  }

  private async showPrepared(id: string): Promise<void> {
    const pending = this.pending.get(id);
    if (!pending) {
      return;
    }
    this.pending.delete(id);
    const card = this.cards?.cards[pending.card];
    const slot = card ? this.slots.get(card.template) : undefined;
    if (!card || !slot) {
      return;
    }
    if (this.visible?.card === pending.card && this.visible.slot === slot) {
      // The card is already up (the agent tagged it again for a follow-up): keep it in place
      // under the new id, with no second entrance.
      this.visible = { ...this.visible, id, source: pending.source };
      this.log({
        id,
        card: pending.card,
        source: pending.source,
        event: "shown",
        latency_ms: performance.now() - pending.receivedAt,
        detail: "kept",
      });
      return;
    }
    let placement: CardPlacement | null = null;
    if (this.stage) {
      placement = this.stage.place(slot.template);
      if (!placement) {
        this.log({
          id,
          card: pending.card,
          source: pending.source,
          event: "skipped",
          detail:
            `no room for ${slot.template.layouts.join("/")} clear of the avatar and the page's controls ` +
            `(${this.stage.describeLastAttempt()})`,
        });
        return;
      }
    }
    try {
      if (this.visible) {
        const previous = this.visible;
        this.visible = null;
        if (previous.slot === slot) {
          this.setHidden(previous.slot);
        } else {
          void this.playExit(previous.slot);
        }
      }
      await pending.applied;
      if (pending.deferred) {
        await this.applyProps(slot, card.props);
      }
      this.visible = { id, slot, source: pending.source, card: pending.card };
      if (placement) {
        Object.assign(slot.player.style, boxStyle(placement.box));
        this.setLayout(placement.layout, placement.pipCorner);
      } else {
        this.setLayout(slot.template.layouts[0] ?? null);
      }
      await this.playEnterThenHold(slot, () => {
        this.log({
          id,
          card: pending.card,
          source: pending.source,
          event: "shown",
          latency_ms: performance.now() - pending.receivedAt,
          agent_sent_at: pending.agentSentAt,
          anchor_s: pending.anchorS,
          timing: pending.timing,
          delay_ms: pending.delayMs,
        });
      });
    } catch (error) {
      this.log({
        id,
        card: pending.card,
        source: pending.source,
        event: "failed",
        detail: String(error),
      });
    }
  }

  private update(id: string, props: Props): void {
    if (this.visible?.id !== id) {
      return;
    }
    const template = this.visible.slot.template;
    this.visible.slot.player.setRuntimeData(template.data_channel, props);
  }

  private async hideVisible(source: VisualSource): Promise<void> {
    const visible = this.visible;
    if (!visible) {
      return;
    }
    this.visible = null;
    this.setLayout(null);
    await this.playExit(visible.slot);
    this.log({ id: visible.id, card: null, source, event: "hidden" });
  }

  private async applyProps(slot: Slot, props: Props): Promise<void> {
    await slot.ready;
    const applied = once(slot.player, "runtimedataapplied", APPLY_TIMEOUT_MS);
    slot.player.setRuntimeData(slot.template.data_channel, props);
    await applied;
  }

  private async playEnterThenHold(
    slot: Slot,
    onVisible: () => void,
  ): Promise<void> {
    const { player, template } = slot;
    const [enterStart, enterEnd] = template.segments.enter;
    player.loop = false;
    player.rangeStart = enterStart;
    player.rangeEnd = enterEnd;
    player.seek(enterStart);
    player.style.visibility = "visible";
    player.style.zIndex = "1";
    const ended = once(player, "ended", (enterEnd - enterStart) * 1000 + 3000);
    player.play();
    onVisible();
    await ended;
    if (this.visible?.slot !== slot) {
      return;
    }
    const [holdStart, holdEnd] = template.segments.hold;
    player.rangeStart = holdStart;
    player.rangeEnd = holdEnd;
    player.loop = true;
    player.seek(holdStart);
    player.play();
  }

  private async playExit(slot: Slot): Promise<void> {
    const { player, template } = slot;
    const [exitStart, exitEnd] = template.segments.exit;
    player.loop = false;
    player.rangeStart = exitStart;
    player.rangeEnd = exitEnd;
    player.seek(exitStart);
    const ended = once(player, "ended", (exitEnd - exitStart) * 1000 + 3000);
    player.play();
    try {
      await ended;
    } finally {
      if (this.visible?.slot !== slot) {
        this.setHidden(slot);
      }
    }
  }

  private setHidden(slot: Slot): void {
    slot.player.pause();
    slot.player.style.visibility = "hidden";
    slot.player.style.zIndex = "0";
  }

  /** Record a log entry; agent-sourced entries (or `notifyAgent`) also go to the agent. */
  private log(
    entry: Omit<VisualLogEntry, "at_ms" | "wall_ms">,
    notifyAgent = false,
  ): void {
    const full: VisualLogEntry = {
      ...entry,
      at_ms: Math.round(performance.now() - this.t0),
      wall_ms: Date.now(),
    };
    this.options.onLog?.(full);
    if ((full.source === "agent" || notifyAgent) && this.context) {
      const type = `visual.${full.event}`;
      this.context
        .sendData(VISUAL_TOPIC, { type, ...full })
        .catch((error: unknown) =>
          this.logSendFailure(full.id, full.card, type, error),
        );
    }
  }

  /** A message to the agent wasn't sent: record it locally only (never sent, so no loop). */
  private logSendFailure(
    id: string,
    card: string | null,
    type: string,
    error: unknown,
  ): void {
    this.options.onLog?.({
      id,
      card,
      source: "client",
      event: "failed",
      at_ms: Math.round(performance.now() - this.t0),
      wall_ms: Date.now(),
      detail: `${type} not sent to the agent: ${String(error)}`,
    });
  }
}
