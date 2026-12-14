import { describe, expect, it } from "vitest";
import { placeOnStage } from "./placement";
import {
  MIN_READABLE_TEXT_PX,
  STANDARD_STAGES,
  simulatePlacement,
} from "./simulate";

const SIDE_CARD = { width: 720, height: 960, layouts: ["side"] };
const WIDE_SIDE_OR_LOWER = {
  width: 1280,
  height: 220,
  layouts: ["side", "lower_third"],
};
const FULL_CARD = { width: 1920, height: 1080, layouts: ["full"] };
const DESKTOP = { name: "desktop", width: 1280, height: 720 };
const PHONE = { name: "phone", width: 390, height: 693 };

describe("simulatePlacement", () => {
  it("runs the stage's own placement on each standard stage", () => {
    const { stages } = simulatePlacement(SIDE_CARD);
    expect(stages.map((s) => s.stage)).toEqual(STANDARD_STAGES);
    for (const { stage, placement } of stages) {
      expect(placement).toEqual(
        placeOnStage(SIDE_CARD, { stageW: stage.width, stageH: stage.height })
          .placement,
      );
    }
  });

  it("scales the smallest text by the card's size on screen", () => {
    const { stages, issues } = simulatePlacement(SIDE_CARD, {
      stages: [DESKTOP],
      smallestTextPx: 40,
    });
    const [desktop] = stages;
    const box = desktop!.placement!.box;
    expect(desktop!.placement!.layout).toBe("side");
    expect(desktop!.scale).toBeCloseTo((box.h * DESKTOP.height) / 960);
    expect(desktop!.smallestTextPx).toBeCloseTo(40 * desktop!.scale!);
    expect(issues).toEqual([]);
  });

  it("reports text drawn under the readable size", () => {
    const { issues } = simulatePlacement(SIDE_CARD, {
      stages: [DESKTOP],
      smallestTextPx: 15,
    });
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({
      stage: "desktop",
      code: "text_too_small",
    });
    expect(issues[0]!.message).toMatch(
      /15px draws at \d+(\.\d)?px \(under 12px\)/,
    );
  });

  it("takes another readable size", () => {
    const options = { stages: [DESKTOP], smallestTextPx: 15 };
    expect(
      simulatePlacement(SIDE_CARD, { ...options, minReadablePx: 6 }).issues,
    ).toEqual([]);
    expect(MIN_READABLE_TEXT_PX).toBe(12);
  });

  it("reports a card with no room, and says nothing of its text", () => {
    const { stages, issues } = simulatePlacement(SIDE_CARD, {
      stages: [PHONE],
      smallestTextPx: 1,
    });
    expect(stages[0]).toMatchObject({
      placement: null,
      scale: null,
      smallestTextPx: null,
    });
    expect(issues).toEqual([
      {
        stage: "phone",
        code: "no_room",
        message: "no room for side clear of the avatar: the card is not shown",
      },
    ]);
  });

  it("falls back to the next layout, as the stage does", () => {
    const { stages, issues } = simulatePlacement(WIDE_SIDE_OR_LOWER, {
      stages: [PHONE],
    });
    expect(stages[0]!.placement!.layout).toBe("lower_third");
    expect(issues).toEqual([]);
  });

  it("fits a full card inside the stage, keeping its shape", () => {
    const { stages } = simulatePlacement(FULL_CARD, { stages: [PHONE] });
    expect(stages[0]!.placement!.layout).toBe("full");
    expect(stages[0]!.scale).toBeCloseTo(390 / 1920);
  });

  it("keeps clear of a given face", () => {
    // A face on the left leaves the right-hand column free: the card is bigger than beside a
    // centred avatar.
    const centred = simulatePlacement(SIDE_CARD, { stages: [DESKTOP] })
      .stages[0]!;
    const left = simulatePlacement(SIDE_CARD, {
      stages: [DESKTOP],
      face: { x: 0.1, y: 0.2, w: 0.12, h: 0.2 },
    }).stages[0]!;
    expect(left.placement!.box.x).toBeGreaterThan(0.4);
    expect(left.scale!).toBeGreaterThan(centred.scale!);
  });

  it("leaves the text size unknown when the template gives none", () => {
    const { stages, issues } = simulatePlacement(SIDE_CARD, {
      stages: [DESKTOP],
    });
    expect(stages[0]!.smallestTextPx).toBeNull();
    expect(issues).toEqual([]);
  });
});
