import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CardClearTimer,
  CLEAR_RULES,
  clearRuleFor,
  DEFAULT_CLEAR_RULE,
  describeClearRule,
  parseClearRule,
} from "./clear";

describe("parseClearRule", () => {
  it.each([
    [{ after: "silence" }, { after: "silence", ms: 3000 }],
    [{ after: "reply" }, { after: "reply", ms: 0 }],
    [{ after: "shown" }, { after: "shown", ms: 8000 }],
    [
      { after: "silence", ms: 2500 },
      { after: "silence", ms: 2500 },
    ],
    [{ after: "never" }, { after: "never" }],
    [
      { after: "shown", ms: 600_000 },
      { after: "shown", ms: 600_000 },
    ],
  ])("reads %j", (raw, rule) => {
    expect(parseClearRule(raw)).toEqual(rule);
  });

  it.each([
    [null],
    ["silence"],
    [[]],
    [{}],
    [{ after: "forever" }],
    [{ after: "toString" }],
    [{ after: "never", ms: 0 }],
    [{ after: "silence", ms: 2499 }],
    [{ after: "reply", ms: -1 }],
    [{ after: "shown", ms: 999 }],
    [{ after: "shown", ms: 600_001 }],
    [{ after: "silence", ms: 1.5 }],
    [{ after: "silence", ms: "3000" }],
    [{ after: "silence", ms: 3000, extra: true }],
  ])("refuses %j", (raw) => {
    expect(parseClearRule(raw)).toBeNull();
  });

  it("matches the bounds publish enforces", () => {
    // live_avatar_utils/visual_packs/limits.py: CLEAR_SILENCE_MS, CLEAR_REPLY_MS, CLEAR_SHOWN_MS.
    expect(CLEAR_RULES).toEqual({
      silence: { min: 2_500, max: 60_000, default: 3_000 },
      reply: { min: 0, max: 60_000, default: 0 },
      shown: { min: 1_000, max: 600_000, default: 8_000 },
    });
  });
});

describe("clearRuleFor", () => {
  it("prefers the card's rule, then the pack's, then 3 s of silence", () => {
    const card = { after: "shown", ms: 5000 };
    const pack = { after: "reply" };
    expect(clearRuleFor(card, pack)).toEqual({ after: "shown", ms: 5000 });
    expect(clearRuleFor(undefined, pack)).toEqual({ after: "reply", ms: 0 });
    expect(clearRuleFor(undefined, undefined)).toEqual(DEFAULT_CLEAR_RULE);
    expect(DEFAULT_CLEAR_RULE).toEqual({ after: "silence", ms: 3000 });
  });

  it("skips an invalid rule", () => {
    expect(clearRuleFor({ after: "forever" }, { after: "reply" })).toEqual({
      after: "reply",
      ms: 0,
    });
  });
});

describe("describeClearRule", () => {
  it("says what fired", () => {
    expect(describeClearRule({ after: "silence", ms: 3000 })).toBe(
      "3000 ms of silence",
    );
    expect(describeClearRule({ after: "reply", ms: 0 })).toBe(
      "0 ms after the avatar's reply",
    );
    expect(describeClearRule({ after: "shown", ms: 8000 })).toBe(
      "8000 ms after it was shown",
    );
    expect(describeClearRule({ after: "never" })).toBe("never");
  });
});

describe("CardClearTimer", () => {
  let cleared: string[];
  let timer: CardClearTimer;

  beforeEach(() => {
    vi.useFakeTimers();
    cleared = [];
    timer = new CardClearTimer((id) => cleared.push(id));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe("silence", () => {
    const rule = { after: "silence" as const, ms: 3000 };

    it("clears once nobody has spoken for ms after the avatar's reply", () => {
      timer.avatarStarted();
      timer.start("a", rule);
      vi.advanceTimersByTime(10_000);
      expect(cleared).toEqual([]);

      timer.avatarEnded();
      vi.advanceTimersByTime(2999);
      expect(cleared).toEqual([]);
      vi.advanceTimersByTime(1);
      expect(cleared).toEqual(["a"]);
    });

    it("starts over when anyone speaks, and waits for both to stop", () => {
      timer.start("a", rule);
      vi.advanceTimersByTime(2000);
      timer.userStarted();
      vi.advanceTimersByTime(5000);
      timer.avatarStarted();
      timer.userEnded();
      vi.advanceTimersByTime(5000);
      expect(cleared).toEqual([]);

      timer.avatarEnded();
      vi.advanceTimersByTime(3000);
      expect(cleared).toEqual(["a"]);
    });

    it("counts from when the card appears when nobody is speaking", () => {
      timer.start("a", rule);
      vi.advanceTimersByTime(3000);
      expect(cleared).toEqual(["a"]);
    });
  });

  describe("reply", () => {
    const rule = { after: "reply" as const, ms: 500 };

    it("clears ms after the avatar finishes speaking", () => {
      timer.avatarStarted();
      timer.start("a", rule);
      timer.avatarEnded();
      vi.advanceTimersByTime(499);
      expect(cleared).toEqual([]);
      vi.advanceTimersByTime(1);
      expect(cleared).toEqual(["a"]);
    });

    it("ignores the user, and waits for the avatar when it isn't speaking", () => {
      timer.start("a", rule);
      timer.userStarted();
      timer.userEnded();
      vi.advanceTimersByTime(60_000);
      expect(cleared).toEqual([]);

      timer.avatarStarted();
      timer.avatarEnded();
      vi.advanceTimersByTime(500);
      expect(cleared).toEqual(["a"]);
    });

    it("holds while the avatar speaks again within ms", () => {
      timer.avatarStarted();
      timer.start("a", rule);
      timer.avatarEnded();
      vi.advanceTimersByTime(300);
      timer.avatarStarted();
      vi.advanceTimersByTime(5000);
      expect(cleared).toEqual([]);
      timer.avatarEnded();
      vi.advanceTimersByTime(500);
      expect(cleared).toEqual(["a"]);
    });
  });

  describe("shown", () => {
    it("clears ms after the card appears, whatever is said", () => {
      timer.start("a", { after: "shown", ms: 8000 });
      timer.avatarStarted();
      vi.advanceTimersByTime(4000);
      timer.userStarted();
      timer.avatarEnded();
      vi.advanceTimersByTime(3999);
      expect(cleared).toEqual([]);
      vi.advanceTimersByTime(1);
      expect(cleared).toEqual(["a"]);
    });
  });

  it("forgets a card that went some other way", () => {
    timer.start("a", { after: "shown", ms: 1000 });
    timer.stop();
    vi.advanceTimersByTime(5000);
    expect(cleared).toEqual([]);
  });

  it("follows only the newest card", () => {
    timer.start("a", { after: "shown", ms: 1000 });
    vi.advanceTimersByTime(900);
    timer.start("b", { after: "shown", ms: 1000 });
    vi.advanceTimersByTime(900);
    expect(cleared).toEqual([]);
    vi.advanceTimersByTime(100);
    expect(cleared).toEqual(["b"]);
  });

  it("fires once", () => {
    timer.start("a", { after: "silence", ms: 2500 });
    vi.advanceTimersByTime(2500);
    timer.avatarStarted();
    timer.avatarEnded();
    vi.advanceTimersByTime(5000);
    expect(cleared).toEqual(["a"]);
  });

  describe("reply, with the agent's marks", () => {
    const rule = { after: "reply" as const, ms: 0 };

    it("ignores a pause in the avatar's speech and clears at the agent's mark", () => {
      timer.useReplyMarks();
      timer.avatarStarted();
      timer.start("a", rule);
      timer.avatarEnded(); // the audio ran short mid-reply
      vi.advanceTimersByTime(5000);
      expect(cleared).toEqual([]);
      timer.avatarStarted();
      timer.avatarEnded();
      timer.replyEnded();
      vi.advanceTimersByTime(0);
      expect(cleared).toEqual(["a"]);
    });

    it("holds a mark's countdown while the avatar starts the next reply", () => {
      timer.useReplyMarks();
      timer.start("a", { after: "reply", ms: 1000 });
      timer.replyEnded();
      vi.advanceTimersByTime(500);
      timer.avatarStarted();
      vi.advanceTimersByTime(5000);
      expect(cleared).toEqual([]);
      timer.avatarEnded();
      timer.replyEnded();
      vi.advanceTimersByTime(1000);
      expect(cleared).toEqual(["a"]);
    });
  });

  it("does not let the user hold a reply clear", () => {
    timer.avatarStarted();
    timer.start("a", { after: "reply", ms: 1000 });
    timer.avatarEnded();
    timer.userStarted();
    vi.advanceTimersByTime(1000);
    expect(cleared).toEqual(["a"]);
  });

  it("never clears a never card", () => {
    timer.start("a", { after: "never" });
    timer.avatarStarted();
    timer.avatarEnded();
    timer.replyEnded();
    timer.userStarted();
    timer.userEnded();
    vi.advanceTimersByTime(3_600_000);
    expect(cleared).toEqual([]);
  });
});
