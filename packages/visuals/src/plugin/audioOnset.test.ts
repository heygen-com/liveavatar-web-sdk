import { describe, expect, it } from "vitest";
import { AudioOnsetTracker } from "./audioOnset";

/** A tracker on a manual clock, fed one level per `step` call. */
function harness(
  options: ConstructorParameters<typeof AudioOnsetTracker>[0] = {},
) {
  let now = 0;
  let level = 0;
  const tracker = new AudioOnsetTracker({
    now: () => now,
    pollMs: 1_000_000, // samples come from `step`, not the timer
    ...options,
  });
  tracker.start(() => level);
  const step = (ms: number, value: number) => {
    const end = now + ms;
    while (now < end) {
      now += 10;
      level = value;
      tracker.sample();
    }
  };
  return {
    tracker,
    step,
    at: () => now,
    set: (t: number) => {
      now = t;
    },
  };
}

describe("AudioOnsetTracker", () => {
  it("takes the first rise after arm() as the reply's onset", () => {
    const { tracker, step, at } = harness();
    step(500, 0);
    tracker.arm();
    step(200, 0);
    const before = at();
    step(300, 0.2);
    expect(tracker.replyOnset).toBe(before + 10);
  });

  it("keeps a rise that came shortly before arm() (audio beat the event)", () => {
    const { tracker, step, at } = harness();
    step(500, 0);
    const rise = at() + 10;
    step(150, 0.2);
    tracker.arm();
    expect(tracker.replyOnset).toBe(rise);
  });

  it("ignores a rise from long before arm()", () => {
    const { tracker, step } = harness({ lookbackMs: 400 });
    step(500, 0);
    step(1000, 0.2);
    tracker.arm();
    expect(tracker.replyOnset).toBeNull();
  });

  it("does not move the onset on a pause inside the reply", () => {
    const { tracker, step, at } = harness();
    step(500, 0);
    tracker.arm();
    const start = at() + 10;
    step(800, 0.2);
    step(400, 0); // pause between sentences
    step(500, 0.2);
    expect(tracker.replyOnset).toBe(start);
  });

  it("needs real silence before a rise counts", () => {
    const { tracker, step } = harness({ silenceMs: 250 });
    step(500, 0);
    step(1000, 0.2); // previous reply, still going
    tracker.arm();
    step(100, 0); // too short to be a gap
    step(200, 0.2);
    expect(tracker.replyOnset).toBeNull();
  });

  it("gives up on a rise long after arm()", () => {
    const { tracker, step } = harness({ maxDelayMs: 1500 });
    step(500, 0);
    tracker.arm();
    step(2000, 0);
    step(200, 0.2);
    expect(tracker.replyOnset).toBeNull();
  });

  it("starts fresh on each arm()", () => {
    const { tracker, step, at } = harness();
    step(500, 0);
    tracker.arm();
    step(300, 0.2);
    step(1000, 0);
    tracker.arm();
    expect(tracker.replyOnset).toBeNull();
    const second = at() + 10;
    step(200, 0.2);
    expect(tracker.replyOnset).toBe(second);
  });

  it("reports nothing without a source", () => {
    const tracker = new AudioOnsetTracker();
    tracker.arm();
    tracker.sample();
    expect(tracker.listening).toBe(false);
    expect(tracker.replyOnset).toBeNull();
  });
});
