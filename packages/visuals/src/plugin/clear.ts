/**
 * When a shown card clears itself. A pack sets a default rule in `pack.json` (the compiler copies
 * it to the manifest) and a card may set its own in `cards.json`; the card's wins. With neither,
 * the card clears after 3 s of silence.
 *
 * - `silence`: once nobody (avatar or user) has spoken for `ms`.
 * - `reply`: `ms` after the avatar finishes speaking (the reply the card is shown in).
 * - `shown`: `ms` after the card appears, whatever is said.
 *
 * A card also goes when another replaces it, when the agent or the page hides it, and when the
 * agent starts a reply that has no card of its own. Keep the bounds in step with the publish API
 * (`live_avatar_utils/visual_packs/limits.py`, `CLEAR_*_MS`).
 */

export type ClearAfter = "silence" | "reply" | "shown";

export interface ClearRule {
  after: ClearAfter;
  ms: number;
}

/** Bounds and default of `ms` for each rule. */
export const CLEAR_RULES: Record<
  ClearAfter,
  { min: number; max: number; default: number }
> = {
  silence: { min: 500, max: 60_000, default: 3_000 },
  reply: { min: 0, max: 60_000, default: 0 },
  shown: { min: 1_000, max: 600_000, default: 8_000 },
};

export const DEFAULT_CLEAR_RULE: ClearRule = {
  after: "silence",
  ms: CLEAR_RULES.silence.default,
};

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
  if (!Object.prototype.hasOwnProperty.call(CLEAR_RULES, after)) {
    return null;
  }
  const bounds = CLEAR_RULES[after as ClearAfter];
  if (ms === undefined) {
    return { after: after as ClearAfter, ms: bounds.default };
  }
  if (
    typeof ms !== "number" ||
    !Number.isInteger(ms) ||
    ms < bounds.min ||
    ms > bounds.max
  ) {
    return null;
  }
  return { after: after as ClearAfter, ms };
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
  return rule.after === "shown"
    ? `${rule.ms} ms after it was shown`
    : rule.after === "reply"
      ? `${rule.ms} ms after the avatar's reply`
      : `${rule.ms} ms of silence`;
}

/**
 * Times the visible card's rule from the session's speech events and calls `onClear` once the
 * card should go. A timer that is waiting stops whenever someone starts speaking (silence and
 * reply), and starts again when the speech ends. Without speech events (a page that doesn't
 * forward them), `silence` counts from when the card appears and `reply` waits for the avatar.
 */
export class CardClearTimer {
  private avatarSpeaking = false;
  private userSpeaking = false;
  private current: { id: string; rule: ClearRule } | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly onClear: (id: string, rule: ClearRule) => void,
  ) {}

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
    this.pauseForSpeech();
  }

  avatarEnded(): void {
    this.avatarSpeaking = false;
    const rule = this.current?.rule;
    if (rule?.after === "reply" || (rule?.after === "silence" && this.silent)) {
      this.arm();
    }
  }

  userStarted(): void {
    this.userSpeaking = true;
    this.pauseForSpeech();
  }

  userEnded(): void {
    this.userSpeaking = false;
    if (this.current?.rule.after === "silence" && this.silent) {
      this.arm();
    }
  }

  private get silent(): boolean {
    return !this.avatarSpeaking && !this.userSpeaking;
  }

  /** Speech holds a silence or reply clear; a `shown` clear runs regardless. */
  private pauseForSpeech(): void {
    if (this.current && this.current.rule.after !== "shown") {
      this.disarm();
    }
  }

  private arm(): void {
    const current = this.current;
    if (!current) {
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
