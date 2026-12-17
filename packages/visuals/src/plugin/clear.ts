/**
 * When a shown card clears itself. A pack sets a default rule in `pack.json` (the compiler copies
 * it to the manifest) and a card may set its own in `cards.json`; the card's wins. With neither,
 * the card clears after 3 s of silence.
 *
 * - `silence`: once nobody (avatar or user) has spoken for `ms`.
 * - `reply`: `ms` after the avatar finishes the reply. With an agent (a FULL session), the reply's
 *   end is the agent's `visual.reply_ended`; the avatar's speech can pause mid-reply when its audio
 *   runs short, and that pause is not the end. Without one (LITE), it is the avatar's
 *   `avatar.speak_ended`.
 * - `shown`: `ms` after the card appears, whatever is said.
 * - `never`: no timer; the card stays until something below takes it down.
 *
 * A card also goes when another replaces it, when the agent or the page hides it, and when the
 * agent starts a reply that has no card of its own. Keep the bounds in step with the publish API
 * (`live_avatar_utils/visual_packs/limits.py`, `CLEAR_*_MS`).
 */

/** The rules that clear a card after `ms`. */
export type TimedClearAfter = "silence" | "reply" | "shown";
export type ClearAfter = TimedClearAfter | "never";

export type ClearRule =
  | { after: TimedClearAfter; ms: number }
  | { after: "never" };

/**
 * Bounds and default of `ms` for each timed rule. The silence floor sits above the pauses in an
 * avatar's speech when its audio runs short mid-reply (1.1-2.2 s seen).
 */
export const CLEAR_RULES: Record<
  TimedClearAfter,
  { min: number; max: number; default: number }
> = {
  silence: { min: 2_500, max: 60_000, default: 3_000 },
  reply: { min: 0, max: 60_000, default: 0 },
  shown: { min: 1_000, max: 600_000, default: 8_000 },
};

export const DEFAULT_CLEAR_RULE: ClearRule = {
  after: "silence",
  ms: CLEAR_RULES.silence.default,
};

const isTimed = (after: string): after is TimedClearAfter =>
  Object.prototype.hasOwnProperty.call(CLEAR_RULES, after);

/**
 * A `clear` value as a rule, with `ms` defaulted; null if it isn't a valid rule. Published packs
 * are checked by the API, so this matters only for a pack the page supplies itself.
 */
export function parseClearRule(raw: unknown): ClearRule | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return null;
  }
  const { after, ms, ...rest } = raw as Record<string, unknown>;
  if (Object.keys(rest).length > 0 || typeof after !== "string") {
    return null;
  }
  if (after === "never") {
    return ms === undefined ? { after } : null;
  }
  if (!isTimed(after)) {
    return null;
  }
  const bounds = CLEAR_RULES[after];
  if (ms === undefined) {
    return { after, ms: bounds.default };
  }
  if (
    typeof ms !== "number" ||
    !Number.isInteger(ms) ||
    ms < bounds.min ||
    ms > bounds.max
  ) {
    return null;
  }
  return { after, ms };
}

/** The rule a card follows: its own, else the pack's, else the default. Invalid rules are skipped. */
export function clearRuleFor(
  cardClear: unknown,
  packClear: unknown,
): ClearRule {
  return (
    parseClearRule(cardClear) ?? parseClearRule(packClear) ?? DEFAULT_CLEAR_RULE
  );
}

/** How the trigger log describes a rule. */
export function describeClearRule(rule: ClearRule): string {
  switch (rule.after) {
    case "never":
      return "never";
    case "shown":
      return `${rule.ms} ms after it was shown`;
    case "reply":
      return `${rule.ms} ms after the avatar's reply`;
    case "silence":
      return `${rule.ms} ms of silence`;
  }
}

/**
 * Times the visible card's rule and calls `onClear` once the card should go.
 *
 * - `silence` waits while anyone speaks and starts again when both have stopped. Without speech
 *   events (a page that doesn't forward them), it counts from when the card appears.
 * - `reply` starts when the reply ends: the agent's mark once `useReplyMarks()` is on, otherwise
 *   the avatar's `speak_ended`. The avatar starting to speak again holds it; the user does not.
 *   A `reply` card shown while the avatar is silent waits for the end of its next reply.
 * - `shown` runs from when the card appears, whatever is said.
 * - `never` sets no timer.
 */
export class CardClearTimer {
  private avatarSpeaking = false;
  private userSpeaking = false;
  private replyMarks = false;
  private current: { id: string; rule: ClearRule } | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly onClear: (id: string, rule: ClearRule) => void,
  ) {}

  /**
   * Time `reply` rules from the agent's `visual.reply_ended` instead of the avatar's
   * `speak_ended`, which can also mark a pause mid-reply.
   */
  useReplyMarks(): void {
    this.replyMarks = true;
  }

  /** The card shown as `id` is on screen and follows `rule`. */
  start(id: string, rule: ClearRule): void {
    this.stop();
    this.current = { id, rule };
    if (rule.after === "shown" || (rule.after === "silence" && this.silent)) {
      this.arm();
    }
  }

  /** No card is on screen (or it went some other way). */
  stop(): void {
    this.disarm();
    this.current = null;
  }

  avatarStarted(): void {
    this.avatarSpeaking = true;
    const after = this.current?.rule.after;
    if (after === "silence" || after === "reply") {
      this.disarm();
    }
  }

  avatarEnded(): void {
    this.avatarSpeaking = false;
    const after = this.current?.rule.after;
    if ((after === "reply" && !this.replyMarks) || this.silenceDue()) {
      this.arm();
    }
  }

  /** The agent's mark: the avatar has finished the reply. */
  replyEnded(): void {
    if (this.current?.rule.after === "reply") {
      this.arm();
    }
  }

  userStarted(): void {
    this.userSpeaking = true;
    if (this.current?.rule.after === "silence") {
      this.disarm();
    }
  }

  userEnded(): void {
    this.userSpeaking = false;
    if (this.silenceDue()) {
      this.arm();
    }
  }

  private get silent(): boolean {
    return !this.avatarSpeaking && !this.userSpeaking;
  }

  private silenceDue(): boolean {
    return this.current?.rule.after === "silence" && this.silent;
  }

  private arm(): void {
    const current = this.current;
    if (!current || current.rule.after === "never") {
      return;
    }
    this.disarm();
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.current === current) {
        this.current = null;
        this.onClear(current.id, current.rule);
      }
    }, current.rule.ms);
  }

  private disarm(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
}
