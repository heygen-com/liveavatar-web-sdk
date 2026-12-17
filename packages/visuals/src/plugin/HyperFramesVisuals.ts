/**
 * Visual Packs session plugin. Loads a compiled pack (format v1), keeps one preloaded player
 * per template, and shows cards when the agent (FULL) or the page (LITE) asks. Each template
 * is fetched, checked against the manifest's SHA-256, sealed with the CSP and the visuals
 * runtime, and shown as `srcdoc` in an opaque-origin `hyperframes-player`.
 *
 * Cues. Each `visual.prepare` / `visual.show` from the agent, and each `show()` from the page,
 * is a cue with a sequence number. A cue for a card whose template is still loading is kept and
 * runs once the template is ready (see `MAX_LATE_SHOW_MS`). Ordering: a hide (agent or page)
 * cancels every cue issued before it that isn't on screen yet, and a newer show cancels every
 * older show that isn't on screen yet, wherever it is (waiting for its template, its timer, or
 * its props). Cancelled cues are logged as `cancelled`.
 *
 * Fillable props. A card can name up to four of its template's `string` props in `fill`. The
 * agent then writes those values per reply: `visual.prepare` and `visual.show` may carry
 * `props` with only fill names, each a string within the prop's `max_length` (counted in
 * Unicode code points). A fill prop the card leaves out and the template requires must be sent;
 * a value the card has is the fallback. The page's `show(cardId, props)` may set any prop the
 * template declares. Props that break these rules are logged as `failed` with a detail starting
 * `bad props` and the cue is dropped. The card is shown with its own props and the cue's on top.
 * `visual.update` changes fill props of the visible card under the agent's rules; its props are
 * merged into the card's, and a refused update is logged as `failed` (`bad update: ...`).
 *
 * Clearing. A card on screen clears itself by its rule (`clear` on the card, else on the manifest,
 * else 3 s of silence; see `./clear`), timed from the session's speech events and, with an agent,
 * its `visual.reply_ended` marks. The plugin then plays the card's exit, logs `hidden` with the
 * rule as `detail`, and tells the agent.
 *
 * Sandbox. Templates run in an opaque origin: before a template's `srcdoc` is set, its player's
 * frame must be sandboxed without `allow-same-origin` (the `@hyperframes/player` peer drops it
 * when `sandbox-origin` is set), or the template is refused.
 */
import {
  AgentEventsEnum,
  SessionEvent,
  SessionState,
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
import {
  CardClearTimer,
  type ClearRule,
  clearRuleFor,
  describeClearRule,
} from "./clear";
import type { Box, CardPlacement, PipCorner } from "./placement";
import { type AvatarFace, VisualStage, type VisualStageOptions } from "./stage";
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
  /**
   * Up to four of the template's `string` props whose values the agent writes per reply (sent
   * as `props` on `visual.prepare` / `visual.show`). A fill prop may be left out of `props` even
   * if the template requires it; a value in `props` is the fallback when the agent sends none.
   */
  fill?: string[];
  /** When the card clears itself once shown; overrides the manifest's `clear`. */
  clear?: ClearRule;
}

export interface PackCards {
  pack: string;
  version: string;
  cards: Record<string, PackCard>;
}

/** Messages the agent publishes on the visual topic. */
export type VisualCommand =
  | { type: "visual.attached" }
  | {
      type: "visual.prepare";
      id: string;
      card: string;
      sent_at?: number;
      /** Values for the card's `fill` props (only those). */
      props?: Record<string, string>;
    }
  | {
      type: "visual.show";
      id: string;
      card: string;
      sent_at?: number;
      /** Values for the card's `fill` props (only those); if omitted, the prepare's are used. */
      props?: Record<string, string>;
      anchor_s?: number;
      /** Where the reply's first word starts in its audio; anchors count from the audio start. */
      speech_start_s?: number;
    }
  | { type: "visual.update"; id: string; props?: Props }
  | { type: "visual.hide"; id?: string }
  | { type: "visual.cancel"; id: string }
  /** The avatar has finished the reply (not a pause in it): `reply` clear rules start. */
  | { type: "visual.reply_ended"; sent_at?: number };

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
  /**
   * Where the session avatar's face is, found by the API on its preview image. The stage keeps
   * cards clear of it unless the page passed its own `face`. Absent or null when unknown.
   */
  avatar_face?: AvatarFace | null;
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

/** A card as `visual.attach` sends it to the agent: `fill` describes each fillable prop. */
export interface AttachedCard extends Omit<PackCard, "fill" | "clear"> {
  /** Omitted when the card has no fill props, so agents that predate them see no change. */
  fill?: Record<string, { max_length: number; required: boolean }>;
}

interface Slot {
  name: string;
  template: HostedTemplate;
  player: HyperframesPlayer;
  ready: Promise<void>;
  unwatch: () => void;
  /** The cue whose props the player holds (or is applying), by sequence number. */
  appliedSeq: number;
}

/** A template's load: `settled` resolves true once its player is ready, false if it failed. */
interface TemplateLoad {
  state: "loading" | "ready" | "failed";
  settled: Promise<boolean>;
}

/** One prepare or show, from the agent or the page, until it is on screen or dropped. */
interface Cue {
  /** Issue order: higher is newer. */
  seq: number;
  /** When its show was asked for (a newer show cancels older ones); unset for a prepare. */
  showSeq?: number;
  id: string;
  card: string;
  source: VisualSource;
  receivedAt: number;
  agentSentAt?: number;
  anchorS?: number;
  timing?: VisualTiming;
  delayMs?: number;
  /** The props sent with the cue, before they are checked. */
  input?: Props;
  /** Set once the card is known: its template, and its props with the cue's on top. */
  resolved?: { template: string; props: Props };
  /** Settles true when the cue can be shown: card known, props valid, template ready. */
  ready: Promise<boolean>;
  dropped: boolean;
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
/**
 * A show that came due while its pack or template was still loading is shown once the template
 * is ready, if that is at most this long after it was due. Later than that, the avatar has
 * moved past the words the card goes with, so the cue is skipped (logged as `skipped`).
 */
export const MAX_LATE_SHOW_MS = 2000;
/** Most fill props a card can have. */
export const MAX_FILL_PROPS = 4;

/** A load that was overtaken by `detach()` or `destroy()`; it stops without touching the page. */
class LoadAbortedError extends Error {
  constructor() {
    super("the visuals were detached while the pack loaded");
  }
}

function hasOwn(object: object | undefined, key: string): boolean {
  return !!object && Object.prototype.hasOwnProperty.call(object, key);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Length in Unicode code points, the unit `max_length` counts in. */
function codePoints(text: string): number {
  return Array.from(text).length;
}

/** The card's fill prop names, or why they are invalid for its template. */
function cardFill(
  card: PackCard,
  template: HostedTemplate,
): string[] | { error: string } {
  const fill: unknown = card.fill ?? [];
  if (!Array.isArray(fill) || fill.length > MAX_FILL_PROPS) {
    return { error: `fill: a list of at most ${MAX_FILL_PROPS} prop names` };
  }
  if (new Set(fill).size !== fill.length) {
    return { error: "fill: names must be unique" };
  }
  for (const name of fill) {
    if (
      typeof name !== "string" ||
      !hasOwn(template.props, name) ||
      template.props[name]?.type !== "string"
    ) {
      return {
        error: `fill: "${String(name)}" is not a string prop of template "${card.template}"`,
      };
    }
  }
  return fill as string[];
}

/** True when a fill prop must come with the cue: the template requires it and the card has none. */
function fillRequired(
  card: PackCard,
  template: HostedTemplate,
  name: string,
): boolean {
  const spec = template.props[name];
  return (
    spec?.type === "string" &&
    spec.required === true &&
    (!hasOwn(card.props, name) || card.props[name] === undefined)
  );
}

/** What `visual.attach` tells the agent about a card's fill props (null when it has none). */
function attachedFill(
  card: PackCard,
  template: HostedTemplate,
  fill: string[],
): AttachedCard["fill"] | null {
  if (fill.length === 0) {
    return null;
  }
  return Object.fromEntries(
    fill.map((name) => [
      name,
      {
        max_length: template.props[name]?.max_length ?? 0,
        required: fillRequired(card, template, name),
      },
    ]),
  );
}

type PropsCheck = { props: Props } | { error: string };

function checkString(
  name: string,
  value: unknown,
  maxLength: number,
): string | null {
  if (typeof value !== "string") {
    return `"${name}" must be a string`;
  }
  if (codePoints(value) > maxLength) {
    return `"${name}" is longer than ${maxLength} characters`;
  }
  return null;
}

function missingFill(
  card: PackCard,
  template: HostedTemplate,
  fill: string[],
  input: Record<string, unknown>,
): string | null {
  const missing = fill.find(
    (name) => fillRequired(card, template, name) && !hasOwn(input, name),
  );
  return missing ? `missing required "${missing}"` : null;
}

/** Check the props the agent sent: only the card's fill props, each a string within its `max_length`. */
function checkAgentInput(
  template: HostedTemplate,
  fill: string[],
  input: unknown,
): PropsCheck {
  const props = input ?? {};
  if (!isPlainObject(props)) {
    return { error: "props must be an object" };
  }
  for (const [name, value] of Object.entries(props)) {
    if (!fill.includes(name)) {
      return { error: `"${name}" is not a fill prop of the card` };
    }
    const maxLength = template.props[name]?.max_length ?? 0;
    const error = checkString(name, value, maxLength);
    if (error) {
      return { error };
    }
  }
  return { props };
}

/**
 * Check props the agent sent with a cue: only the card's fill props, each a string within its
 * `max_length`, and every required fill prop the card has no value for.
 */
function checkAgentProps(
  card: PackCard,
  template: HostedTemplate,
  fill: string[],
  input: unknown,
): PropsCheck {
  const checked = checkAgentInput(template, fill, input);
  if ("error" in checked) {
    return checked;
  }
  const missing = missingFill(card, template, fill, checked.props);
  if (missing) {
    return { error: missing };
  }
  return { props: { ...card.props, ...checked.props } };
}

/**
 * Check props the page passed to `show()`: any prop the template declares, within its limits,
 * and every required fill prop the card has no value for.
 */
function checkPageProps(
  card: PackCard,
  template: HostedTemplate,
  fill: string[],
  input: unknown,
): PropsCheck {
  const props = input ?? {};
  if (!isPlainObject(props)) {
    return { error: "props must be an object" };
  }
  for (const [name, value] of Object.entries(props)) {
    const spec = hasOwn(template.props, name) ? template.props[name] : null;
    if (!spec) {
      return {
        error: `"${name}" is not a prop of template "${card.template}"`,
      };
    }
    if (spec.type === "string") {
      const error = checkString(name, value, spec.max_length);
      if (error) {
        return { error };
      }
      continue;
    }
    if (!Array.isArray(value)) {
      return { error: `"${name}" must be a list of strings` };
    }
    if (value.length > spec.max_items) {
      return { error: `"${name}" has more than ${spec.max_items} items` };
    }
    for (const item of value) {
      const error = checkString(name, item, spec.max_length);
      if (error) {
        return { error: `item of ${error}` };
      }
    }
  }
  const missing = missingFill(card, template, fill, props);
  if (missing) {
    return { error: missing };
  }
  return { props: { ...card.props, ...props } };
}

function sameProps(a: Props | undefined, b: Props | undefined): boolean {
  const left = a ?? {};
  const right = b ?? {};
  const keys = Object.keys(left);
  return (
    keys.length === Object.keys(right).length &&
    keys.every(
      (key) =>
        hasOwn(right, key) &&
        JSON.stringify(left[key]) === JSON.stringify(right[key]),
    )
  );
}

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
  private templates = new Map<string, TemplateLoad>();
  /** Cues not on screen yet, by id. */
  private pending = new Map<string, Cue>();
  private visible: {
    cue: Cue;
    id: string;
    slot: Slot;
    source: VisualSource;
    card: string;
    props: Props;
  } | null = null;
  private readonly t0 = performance.now();
  private counter = 0;
  /** Last sequence number given to a cue, show or hide. */
  private seq = 0;
  /** Settles once a pack that is loading has its cards (or failed to load). */
  private cardsKnown: Promise<void> | null = null;
  private resolveCardsKnown: (() => void) | null = null;
  private announceFailureLogged = false;
  private announced = false;
  private announceTimer: ReturnType<typeof setInterval> | null = null;
  private announceTries = 0;
  private readonly onset: AudioOnsetTracker;
  private readonly clearTimer = new CardClearTimer((id, rule) => {
    this.clearVisible(id, rule).catch(() => {});
  });
  private sessionLoad: Promise<void> | null = null;
  /** Bumped by `detach()`/`destroy()`: loads started under an older value stop at their next step. */
  private generation = 0;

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
   * that fails to load or verify is left out (and logged); its cards then fail to show. If
   * `destroy()` is called meanwhile, the load stops, adds no players and resolves.
   */
  async load(): Promise<void> {
    if (!this.options.packUrl) {
      throw new Error(
        "no packUrl: the session's pack loads by itself once the plugin is attached",
      );
    }
    const base = this.options.packUrl;
    const generation = this.generation;
    this.expectCards();
    try {
      const [manifest, cards] = await Promise.all([
        this.options.manifest ??
          fetchJson<HostedManifest>(`${withSlash(base)}manifest.json`),
        this.options.cards ??
          fetchJson<PackCards>(`${withSlash(base)}cards.json`),
      ]);
      this.assertCurrent(generation);
      await this.loadPack(base, manifest, cards, generation);
    } catch (error) {
      if (!(error instanceof LoadAbortedError)) {
        throw error;
      }
    } finally {
      if (generation === this.generation) {
        this.resolveCardsKnown?.();
      }
    }
  }

  private assertCurrent(generation: number): void {
    if (generation !== this.generation) {
      throw new LoadAbortedError();
    }
  }

  /** A pack is on its way: cues that arrive before its cards wait for them. */
  private expectCards(): void {
    if (this.cards || this.cardsKnown) {
      return;
    }
    this.cardsKnown = new Promise((resolve) => {
      this.resolveCardsKnown = resolve;
    });
  }

  /** Fetch the pack the session was started with and load it (session mode). */
  private loadFromSession(): void {
    if (this.sessionLoad || !this.context) {
      return;
    }
    const context = this.context;
    const generation = this.generation;
    this.expectCards();
    this.sessionLoad = (async () => {
      try {
        const bundle =
          await context.apiGet<SessionVisualBundle>(SESSION_BUNDLE_PATH);
        this.assertCurrent(generation);
        this.stage?.setAvatarFace(bundle.avatar_face ?? null);
        await this.loadPack(
          bundle.base_url,
          bundle.manifest,
          {
            pack: bundle.pack_id,
            version: bundle.version,
            cards: bundle.cards,
          },
          generation,
        );
        this.log({
          id: "pack",
          card: null,
          source: "client",
          event: "loaded",
          detail: `${bundle.pack_id}@${bundle.version}`,
        });
      } catch (error) {
        if (error instanceof LoadAbortedError) {
          return;
        }
        this.log({
          id: "pack",
          card: null,
          source: "client",
          event: "failed",
          detail: `session pack: ${String(error)}`,
        });
      } finally {
        if (generation === this.generation) {
          this.resolveCardsKnown?.();
        }
      }
    })();
  }

  private async loadPack(
    packUrl: string,
    manifest: HostedManifest,
    cards: PackCards,
    generation: number,
  ): Promise<void> {
    await import("@hyperframes/player");
    this.assertCurrent(generation);
    const base = withSlash(packUrl);
    if (manifest.schema !== 1 || manifest.runtime !== RUNTIME_VERSION) {
      throw new Error(
        `unsupported visual pack (schema ${manifest.schema}, runtime ${manifest.runtime})`,
      );
    }
    // A new pack replaces the players of an earlier one.
    for (const slot of [...this.slots.values()]) {
      this.removeSlot(slot);
    }
    if (this.visible) {
      this.visible = null;
      this.clearTimer.stop();
      this.setLayout(null);
    }
    this.manifest = manifest;
    this.cards = cards;
    this.templates.clear();
    const loads = Object.entries(manifest.templates).map(([name, template]) => {
      const load: TemplateLoad = {
        state: "loading",
        settled: this.loadSlot(base, name, template, generation).then((ok) => {
          load.state = ok ? "ready" : "failed";
          return ok;
        }),
      };
      this.templates.set(name, load);
      return load.settled;
    });
    this.resolveCardsKnown?.();
    this.checkCards();
    await Promise.all(loads);
    this.assertCurrent(generation);
    this.announce();
  }

  /** Fetch, verify and preload one template. Resolves false (and logs why) if it fails. */
  private async loadSlot(
    base: string,
    name: string,
    template: HostedTemplate,
    generation: number,
  ): Promise<boolean> {
    let slot: Slot | undefined;
    try {
      const html = await loadTemplate(base, template, this.options.loader);
      if (generation !== this.generation) {
        return false;
      }
      slot = this.createSlot(name, template, html);
      await slot.ready;
      if (generation !== this.generation) {
        this.removeSlot(slot);
        return false;
      }
      return this.slots.get(name) === slot;
    } catch (error) {
      if (generation !== this.generation) {
        if (slot) {
          this.removeSlot(slot);
        }
        return false;
      }
      this.log({
        id: `template:${name}`,
        card: null,
        source: "client",
        event: "failed",
        detail: String(error),
      });
      if (slot) {
        this.removeSlot(slot);
      }
      return false;
    }
  }

  /** Log cards whose fill doesn't fit their template; those cards can't be shown. */
  private checkCards(): void {
    for (const [id, card] of Object.entries(this.cards?.cards ?? {})) {
      const template = this.manifest?.templates[card.template];
      const fill = template ? cardFill(card, template) : [];
      if (!Array.isArray(fill)) {
        this.log({
          id: `card:${id}`,
          card: id,
          source: "client",
          event: "failed",
          detail: fill.error,
        });
      }
    }
  }

  private createSlot(
    name: string,
    template: HostedTemplate,
    html: string,
  ): Slot {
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
    // The template must run in an opaque origin: the player drops `allow-same-origin` once it is
    // connected with `sandbox-origin` set. Refuse to load into a frame that kept it.
    const frame = player.iframeElement;
    if (
      !frame?.hasAttribute("sandbox") ||
      frame.sandbox.contains("allow-same-origin")
    ) {
      // Nothing will await `ready` now; keep its timeout from surfacing as an unhandled rejection.
      ready.catch(() => {});
      player.remove();
      throw new Error(
        "the player's frame is not sandboxed without allow-same-origin; template not loaded",
      );
    }
    const slot: Slot = {
      name,
      template,
      player,
      ready,
      unwatch: () => {},
      appliedSeq: 0,
    };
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
    return slot;
  }

  /** The template's frame loaded another document: take it off the page and report it. */
  private onFrameNavigated(slot: Slot): void {
    if (this.slots.get(slot.name) !== slot) {
      return;
    }
    if (this.visible?.slot === slot) {
      this.visible = null;
      this.clearTimer.stop();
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
      const load = this.templates.get(slot.name);
      if (load) {
        load.state = "failed";
      }
    }
  }

  attach(context: SessionPluginContext): void {
    this.context = context;
    if (this.fromSession) {
      // The session's pack loads once the stream is up; cues that come first wait for it.
      this.expectCards();
      // A session pinned to a pack is FULL: its agent marks where each reply ends.
      this.clearTimer.useReplyMarks();
    }
    this.unsubscribe = context.onData(VISUAL_TOPIC, (payload) =>
      this.handleCommand(payload as VisualCommand),
    );
    context.session.on(SessionEvent.SESSION_STREAM_READY, this.onStreamReady);
    context.session.on(
      AgentEventsEnum.AVATAR_SPEAK_STARTED,
      this.onSpeakStarted,
    );
    context.session.on(AgentEventsEnum.AVATAR_SPEAK_ENDED, this.onSpeakEnded);
    context.session.on(
      AgentEventsEnum.USER_SPEAK_STARTED,
      this.onUserSpeakStarted,
    );
    context.session.on(AgentEventsEnum.USER_SPEAK_ENDED, this.onUserSpeakEnded);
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
    // The agent still hides a card when a reply has no card of its own (it knows the whole reply,
    // while this event can arrive before a later tag does); here speech only pauses a clear rule.
    this.onset.arm();
    this.clearTimer.avatarStarted();
  };

  private readonly onSpeakEnded = (): void => {
    this.clearTimer.avatarEnded();
  };

  private readonly onUserSpeakStarted = (): void => {
    this.clearTimer.userStarted();
  };

  private readonly onUserSpeakEnded = (): void => {
    this.clearTimer.userEnded();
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
    cue: Cue,
    speechStartS: number | undefined,
  ): Promise<void> {
    const arrivedAt = cue.receivedAt;
    const { timing, delayMs } = await this.showDelay(
      cue.anchorS,
      speechStartS,
      arrivedAt,
    );
    if (cue.dropped) {
      return; // cancelled while waiting for the onset
    }
    cue.timing = timing;
    cue.delayMs = Math.round(delayMs);
    const wait = arrivedAt + delayMs - performance.now();
    if (wait > 0) {
      setTimeout(() => void this.showCue(cue), wait);
    } else {
      void this.showCue(cue);
    }
  }

  /**
   * Send the card list to the agent (FULL sessions), which adds it to the LLM prompt. The
   * agent may join the room after us, so repeat until it answers with visual.attached.
   */
  private readonly announce = (): void => {
    // A session started with a pack: the agent already has its cards from the API.
    const pack = this.cards;
    if (!this.context || !pack || this.announced || this.fromSession) {
      return;
    }
    if (this.sessionEnded()) {
      // Nothing will answer from a room that is gone.
      this.stopAnnouncing();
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
        cards: this.attachedCards(pack),
      })
      .catch((error: unknown) => {
        // Usually not connected yet; the timer tries again. Log the first failure only.
        if (!this.announceFailureLogged) {
          this.announceFailureLogged = true;
          this.logSendFailure("attach", null, "visual.attach", error);
        }
      });
  };

  /** The cards as `visual.attach` sends them; cards whose fill is invalid are left out. */
  private attachedCards(pack: PackCards): Omit<PackCards, "cards"> & {
    cards: Record<string, AttachedCard>;
  } {
    const cards: Record<string, AttachedCard> = {};
    for (const [id, card] of Object.entries(pack.cards)) {
      const template = this.manifest?.templates[card.template];
      const fill = template ? cardFill(card, template) : [];
      if (!Array.isArray(fill)) {
        continue;
      }
      // The clear rule is the plugin's to apply; the agent doesn't use it.
      const { fill: _names, clear: _clear, ...rest } = card;
      const described = template ? attachedFill(card, template, fill) : null;
      cards[id] = described ? { ...rest, fill: described } : rest;
    }
    return { ...pack, cards };
  }

  private sessionEnded(): boolean {
    const state = this.context?.session.state;
    return (
      state === SessionState.DISCONNECTING ||
      state === SessionState.DISCONNECTED
    );
  }

  private stopAnnouncing(): void {
    if (this.announceTimer !== null) {
      clearInterval(this.announceTimer);
      this.announceTimer = null;
    }
  }

  detach(): void {
    if (this.fromSession) {
      // The pack belongs to this session: a load in flight stops at its next step and adds no
      // players, and its cards and players go, so a later attach fetches its own session's
      // pack and cues wait for it rather than use this one.
      this.generation++;
      this.sessionLoad = null;
      this.manifest = null;
      this.cards = null;
      this.templates.clear();
      for (const slot of [...this.slots.values()]) {
        this.removeSlot(slot);
      }
    }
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
    this.context?.session.off(
      AgentEventsEnum.AVATAR_SPEAK_ENDED,
      this.onSpeakEnded,
    );
    this.context?.session.off(
      AgentEventsEnum.USER_SPEAK_STARTED,
      this.onUserSpeakStarted,
    );
    this.context?.session.off(
      AgentEventsEnum.USER_SPEAK_ENDED,
      this.onUserSpeakEnded,
    );
    this.clearTimer.stop();
    this.announced = false;
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.context = null;
    for (const cue of [...this.pending.values()]) {
      this.drop(cue, "cancelled", "detached");
    }
    // Cues waiting for the pack's cards stop waiting (they were just dropped), so show() settles.
    this.resolveCardsKnown?.();
    this.cardsKnown = null;
    this.resolveCardsKnown = null;
    this.visible = null;
    this.setLayout(null);
    for (const slot of this.slots.values()) {
      slot.player.pause();
      slot.player.style.visibility = "hidden";
    }
  }

  /** Remove the players from the page. A load still in flight stops and adds none. */
  destroy(): void {
    this.generation++;
    this.detach();
    for (const slot of [...this.slots.values()]) {
      this.removeSlot(slot);
    }
    this.stage?.dispose();
  }

  /**
   * Show a card now, from the page (LITE, or a custom agent's tool call). `props` may set any
   * prop the card's template declares (strings within `max_length`; lists within `max_items`,
   * each item within `max_length`), on top of the card's own. Settles once the card is shown or
   * dropped; invalid props are logged as `failed` (`bad props: ...`) and nothing is shown.
   */
  async show(
    cardId: string,
    props?: Record<string, string | string[]>,
  ): Promise<void> {
    const cue = this.prepare(`client-${++this.counter}`, cardId, "client", {
      props,
    });
    if (!cue) {
      return;
    }
    this.requestShow(cue);
    await this.showCue(cue);
  }

  /** Hide the visible card, playing its exit, and cancel cues that haven't shown yet. */
  async hide(): Promise<void> {
    await this.hideVisible("client");
  }

  /** Apply an agent command. Called for each message on the visual topic; public for testing. */
  handleCommand(command: VisualCommand): void {
    switch (command.type) {
      case "visual.attached":
        // An agent drives the cards, so it marks where each reply ends.
        this.clearTimer.useReplyMarks();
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
        this.prepare(command.id, command.card, "agent", {
          agentSentAt: command.sent_at,
          props: command.props,
        });
        return;
      case "visual.show":
        this.agentShow(command);
        return;
      case "visual.update":
        this.update(command.id, command.props);
        return;
      case "visual.hide":
        this.hideVisible("agent").catch(() => {});
        return;
      case "visual.reply_ended":
        this.clearTimer.replyEnded();
        return;
      case "visual.cancel": {
        const cue = this.pending.get(command.id);
        if (cue) {
          this.drop(cue, "cancelled");
        }
        return;
      }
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

  private agentShow(
    command: Extract<VisualCommand, { type: "visual.show" }>,
  ): void {
    let cue: Cue | null | undefined = this.pending.get(command.id);
    const reuse =
      cue &&
      cue.showSeq === undefined &&
      cue.card === command.card &&
      (command.props === undefined || sameProps(cue.input, command.props));
    if (!reuse) {
      cue = this.prepare(command.id, command.card, "agent", {
        agentSentAt: command.sent_at,
        props: command.props,
      });
    }
    if (!cue) {
      return;
    }
    // Time the show from its own arrival, not from the earlier prepare.
    cue.receivedAt = performance.now();
    cue.agentSentAt = command.sent_at;
    cue.anchorS = command.anchor_s;
    this.requestShow(cue);
    void this.scheduleShow(cue, command.speech_start_s);
  }

  /**
   * Start a cue: check its card and props, then put the props into the template's player (when
   * the template is ready and not showing another card). Returns null if it was dropped at once.
   */
  private prepare(
    id: string,
    cardId: string,
    source: VisualSource,
    options: { agentSentAt?: number; props?: Props } = {},
  ): Cue | null {
    const previous = this.pending.get(id);
    if (previous) {
      // The same id again replaces the earlier cue.
      previous.dropped = true;
      this.pending.delete(id);
    }
    const cue: Cue = {
      seq: ++this.seq,
      id,
      card: cardId,
      source,
      receivedAt: performance.now(),
      agentSentAt: options.agentSentAt,
      input: options.props,
      ready: Promise.resolve(false),
      dropped: false,
    };
    if (this.cards || !this.cardsKnown) {
      const problem = this.resolveCue(cue);
      if (problem) {
        this.logCue(cue, "failed", problem);
        return null;
      }
    }
    this.pending.set(id, cue);
    cue.ready = this.readyCue(cue);
    return cue;
  }

  /** Find the cue's card and template and check its props; returns why it can't show, or null. */
  private resolveCue(cue: Cue): string | null {
    const card = this.cards?.cards[cue.card];
    if (!card || !hasOwn(this.cards?.cards, cue.card)) {
      return this.cards ? "unknown card" : "unknown card: no pack loaded";
    }
    const template = this.manifest?.templates[card.template];
    const load = this.templates.get(card.template);
    if (!template || !load) {
      return `unknown template "${card.template}"`;
    }
    if (load.state === "failed") {
      return `template "${card.template}" failed to load`;
    }
    const fill = cardFill(card, template);
    if (!Array.isArray(fill)) {
      return `bad card: ${fill.error}`;
    }
    const checked =
      cue.source === "agent"
        ? checkAgentProps(card, template, fill, cue.input)
        : checkPageProps(card, template, fill, cue.input);
    if ("error" in checked) {
      return `bad props: ${checked.error}`;
    }
    cue.resolved = { template: card.template, props: checked.props };
    return null;
  }

  /** Wait for the cue's pack and template, then apply its props if the player is free. */
  private async readyCue(cue: Cue): Promise<boolean> {
    if (!cue.resolved) {
      await this.cardsKnown;
      if (cue.dropped) {
        return false;
      }
      const problem = this.resolveCue(cue);
      if (problem || !cue.resolved) {
        this.drop(cue, "failed", problem ?? "unknown card");
        return false;
      }
    }
    const { template, props } = cue.resolved;
    const load = this.templates.get(template);
    const ready = load ? await load.settled : false;
    if (cue.dropped) {
      return false;
    }
    const slot = this.slots.get(template);
    if (!ready || !slot) {
      this.drop(cue, "failed", `template "${template}" failed to load`);
      return false;
    }
    // A template shows one card at a time: a busy player gets the props when the cue shows.
    if (this.visible?.slot !== slot) {
      try {
        await this.applyCue(slot, cue, props);
      } catch (error) {
        this.drop(cue, "failed", String(error));
        return false;
      }
    }
    if (cue.dropped) {
      return false;
    }
    this.logCue(cue, "prepared", undefined, {
      latency_ms: performance.now() - cue.receivedAt,
    });
    return true;
  }

  /** Ask for a cue to be shown. A newer show cancels every older one not on screen yet. */
  private requestShow(cue: Cue): void {
    cue.showSeq = ++this.seq;
    for (const other of [...this.pending.values()]) {
      if (other !== cue && other.showSeq !== undefined) {
        this.drop(other, "cancelled", `superseded by ${cue.id}`);
      }
    }
  }

  /** Drop a cue that isn't on screen yet, and log why. */
  private drop(
    cue: Cue,
    event: VisualLogEntry["event"],
    detail?: string,
  ): void {
    if (cue.dropped) {
      return;
    }
    cue.dropped = true;
    this.release(cue);
    this.logCue(cue, event, detail);
  }

  /** Take a cue off the pending list (it is on screen, or dropped). */
  private release(cue: Cue): void {
    if (this.pending.get(cue.id) === cue) {
      this.pending.delete(cue.id);
    }
  }

  private logCue(
    cue: Cue,
    event: VisualLogEntry["event"],
    detail?: string,
    extra: Partial<VisualLogEntry> = {},
  ): void {
    this.log({
      id: cue.id,
      card: cue.card,
      source: cue.source,
      event,
      ...(detail === undefined ? {} : { detail }),
      ...extra,
    });
  }

  /**
   * Show a cue once it is ready. It is checked again after every wait: if a hide or a newer show
   * dropped it meanwhile, the display is left alone.
   */
  private async showCue(cue: Cue): Promise<void> {
    if (cue.dropped) {
      return;
    }
    const dueAt = performance.now();
    const waited =
      !cue.resolved ||
      this.templates.get(cue.resolved.template)?.state !== "ready";
    if (!(await cue.ready) || cue.dropped || !cue.resolved) {
      return;
    }
    const { template, props } = cue.resolved;
    const lateMs = performance.now() - dueAt;
    if (waited && lateMs > MAX_LATE_SHOW_MS) {
      this.drop(
        cue,
        "skipped",
        `expired: its template was ready ${Math.round(lateMs)} ms after the card was due`,
      );
      return;
    }
    const slot = this.slots.get(template);
    if (!slot) {
      this.drop(cue, "failed", `template "${template}" failed to load`);
      return;
    }
    const visible = this.visible;
    if (
      visible?.card === cue.card &&
      visible.slot === slot &&
      sameProps(visible.props, props)
    ) {
      // The same card with the same props is already up (the agent tagged it again for a
      // follow-up): keep it in place under the new id, with no second entrance.
      this.release(cue);
      this.visible = { ...visible, cue, id: cue.id, source: cue.source };
      // Shown again: its clear rule starts over.
      this.clearTimer.start(cue.id, this.clearRule(cue.card));
      this.logCue(cue, "shown", "kept", {
        latency_ms: performance.now() - cue.receivedAt,
      });
      return;
    }
    let placement: CardPlacement | null = null;
    if (this.stage) {
      placement = this.stage.place(slot.template);
      if (!placement) {
        this.drop(
          cue,
          "skipped",
          `no room for ${slot.template.layouts.join("/")} clear of the avatar and the page's controls ` +
            `(${this.stage.describeLastAttempt()})`,
        );
        return;
      }
    }
    try {
      if (this.visible) {
        const previous = this.visible;
        this.visible = null;
        if (previous.slot === slot) {
          // Same player (another card, or this card with new props): cut, then enter again.
          this.setHidden(previous.slot);
        } else {
          this.playExit(previous.slot).catch(() => {});
        }
      }
      while (slot.appliedSeq !== cue.seq) {
        await this.applyCue(slot, cue, props);
        if (cue.dropped) {
          return;
        }
      }
      this.release(cue);
      this.visible = {
        cue,
        id: cue.id,
        slot,
        source: cue.source,
        card: cue.card,
        props,
      };
      if (placement) {
        Object.assign(slot.player.style, boxStyle(placement.box));
        this.setLayout(placement.layout, placement.pipCorner);
      } else {
        this.setLayout(slot.template.layouts[0] ?? null);
      }
      await this.playEnterThenHold(slot, cue, () => {
        this.clearTimer.start(cue.id, this.clearRule(cue.card));
        this.logCue(cue, "shown", undefined, {
          latency_ms: performance.now() - cue.receivedAt,
          agent_sent_at: cue.agentSentAt,
          anchor_s: cue.anchorS,
          timing: cue.timing,
          delay_ms: cue.delayMs,
        });
      });
    } catch (error) {
      if (this.visible?.cue === cue) {
        this.logCue(cue, "failed", String(error));
      } else {
        this.drop(cue, "failed", String(error));
      }
    }
  }

  /**
   * Change fill props of the visible card (agent `visual.update`). The props are checked like a
   * show's (fill props only, strings within `max_length`) and merged into the card's current
   * props; props left out keep their values.
   */
  private update(id: string, input: unknown): void {
    const visible = this.visible;
    if (visible?.id !== id) {
      return;
    }
    const template = visible.slot.template;
    const card = hasOwn(this.cards?.cards, visible.card)
      ? this.cards?.cards[visible.card]
      : undefined;
    const fill = card ? cardFill(card, template) : { error: "unknown card" };
    const checked = Array.isArray(fill)
      ? checkAgentInput(template, fill, input)
      : { error: `bad card: ${fill.error}` };
    if ("error" in checked) {
      this.log({
        id,
        card: visible.card,
        source: "agent",
        event: "failed",
        detail: `bad update: ${checked.error}`,
      });
      return;
    }
    visible.props = { ...visible.props, ...checked.props };
    visible.slot.player.setRuntimeData(template.data_channel, visible.props);
  }

  /** Cancel every cue not on screen yet, then hide the visible card. */
  private async hideVisible(source: VisualSource): Promise<void> {
    for (const cue of [...this.pending.values()]) {
      this.drop(cue, "cancelled", "hidden before it was shown");
    }
    // Also when nothing is up: a cancelled show may have taken the last card down already.
    this.setLayout(null);
    this.clearTimer.stop();
    const visible = this.visible;
    if (!visible) {
      return;
    }
    this.visible = null;
    // Logged (and acknowledged to the agent) as the exit starts: a card the agent shows during
    // the exit must not be followed by this card's `hidden`.
    this.log({ id: visible.id, card: visible.card, source, event: "hidden" });
    try {
      await this.playExit(visible.slot);
    } catch {
      // The exit's `ended` never came: playExit hid the player anyway.
    }
  }

  /** The rule a card follows once shown: its own, else the manifest's, else the default. */
  private clearRule(cardId: string): ClearRule {
    const card = hasOwn(this.cards?.cards, cardId)
      ? this.cards?.cards[cardId]
      : undefined;
    return clearRuleFor(card?.clear, this.manifest?.clear);
  }

  /**
   * The visible card's clear rule fired: play its exit. Cues still waiting for their word are
   * left alone (unlike a hide), and the agent is told, so it can show the card again.
   */
  private async clearVisible(id: string, rule: ClearRule): Promise<void> {
    const visible = this.visible;
    if (visible?.id !== id) {
      return;
    }
    this.visible = null;
    this.setLayout(null);
    // Sent as the exit starts, so it reaches the agent before any card shown during the exit.
    this.log(
      {
        id,
        card: visible.card,
        source: "client",
        event: "hidden",
        detail: `cleared: ${describeClearRule(rule)}`,
      },
      true,
    );
    try {
      await this.playExit(visible.slot);
    } catch {
      // The exit's `ended` never came: playExit hid the player anyway.
    }
  }

  private async applyCue(slot: Slot, cue: Cue, props: Props): Promise<void> {
    slot.appliedSeq = cue.seq;
    await this.applyProps(slot, props);
  }

  private async applyProps(slot: Slot, props: Props): Promise<void> {
    await slot.ready;
    const applied = once(slot.player, "runtimedataapplied", APPLY_TIMEOUT_MS);
    slot.player.setRuntimeData(slot.template.data_channel, props);
    await applied;
  }

  private async playEnterThenHold(
    slot: Slot,
    cue: Cue,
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
    if (this.visible?.cue !== cue) {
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
