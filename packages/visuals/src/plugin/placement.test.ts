import { describe, expect, it } from "vitest";
import {
  type Box,
  DEFAULT_SUBJECT_LANDSCAPE,
  DEFAULT_SUBJECT_PORTRAIT,
  LANDSCAPE_MARGINS,
  PORTRAIT_MARGINS,
  pipBox,
  placeCard,
  subjectFromFace,
  videoBoxToStage,
} from "./placement";

const SIDE_CARD = { width: 720, height: 960, layouts: ["side"] };
const RIBBON = { width: 1280, height: 220, layouts: ["lower_third"] };

function intersects(a: Box, b: Box): boolean {
  return (
    a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
  );
}

function inside(box: Box, margins: typeof LANDSCAPE_MARGINS): boolean {
  const eps = 1e-9;
  return (
    box.x >= margins.left - eps &&
    box.y >= margins.top - eps &&
    box.x + box.w <= 1 - margins.right + eps &&
    box.y + box.h <= 1 - margins.bottom + eps
  );
}

describe("subjectFromFace", () => {
  it("widens the face to head and shoulders", () => {
    const subject = subjectFromFace({ x: 0.4, y: 0.2, w: 0.2, h: 0.2 });
    expect(subject.x).toBeCloseTo(0.34);
    expect(subject.w).toBeCloseTo(0.32);
    expect(subject.y).toBeCloseTo(0.15);
    // A quarter of a face above it to two face heights below its top.
    expect(subject.h).toBeCloseTo(0.45);
  });

  it("leaves room for a lower third below the Fireplace Santa", () => {
    // LA-2601: protecting down to three face heights left a 1280x220 ribbon too little room
    // above the playground's controls (bottom centre, 110px of a 720px stage); it was skipped.
    const subject = subjectFromFace({ x: 0.579, y: 0.26, w: 0.112, h: 0.183 });
    expect(subject.y + subject.h).toBeLessThan(0.63);
    const controls = { x: 0.4, y: 610 / 720, w: 0.2, h: 110 / 720 };
    const placement = placeCard({
      stageW: 1280,
      stageH: 720,
      margins: LANDSCAPE_MARGINS,
      card: RIBBON,
      subject,
      avoid: [controls],
    });
    expect(placement?.layout).toBe("lower_third");
    expect(placement!.scale).toBeGreaterThan(0.7);
    expect(intersects(placement!.box, subject)).toBe(false);
    expect(intersects(placement!.box, controls)).toBe(false);
  });

  it("stays inside the frame", () => {
    const subject = subjectFromFace({ x: 0.9, y: 0.7, w: 0.2, h: 0.2 });
    expect(subject.x + subject.w).toBeLessThanOrEqual(1);
    expect(subject.y + subject.h).toBeLessThanOrEqual(1);
  });
});

describe("videoBoxToStage", () => {
  it("accounts for the bars of a contained video", () => {
    // A 16:9 video contained in a square stage: bars above and below.
    const box = videoBoxToStage(
      { x: 0, y: 0, w: 1, h: 1 },
      { stageW: 1000, stageH: 1000, videoW: 1600, videoH: 900, fit: "contain" },
    );
    expect(box.x).toBeCloseTo(0);
    expect(box.w).toBeCloseTo(1);
    expect(box.y).toBeCloseTo(0.21875);
    expect(box.h).toBeCloseTo(0.5625);
  });

  it("crops a covering video", () => {
    const box = videoBoxToStage(
      { x: 0.25, y: 0, w: 0.5, h: 1 },
      { stageW: 1000, stageH: 1000, videoW: 1600, videoH: 900, fit: "cover" },
    );
    expect(box.y).toBeCloseTo(0);
    expect(box.h).toBeCloseTo(1);
    // The video is 1777.8px wide on the stage, centred: its middle half maps to the middle.
    expect(box.x + box.w / 2).toBeCloseTo(0.5);
  });

  it("treats a video with no frames as filling the stage", () => {
    const box = videoBoxToStage(
      { x: 0.1, y: 0.2, w: 0.3, h: 0.4 },
      { stageW: 1600, stageH: 900, videoW: 0, videoH: 0, fit: "contain" },
    );
    expect(box.x).toBeCloseTo(0.1);
    expect(box.y).toBeCloseTo(0.2);
    expect(box.w).toBeCloseTo(0.3);
    expect(box.h).toBeCloseTo(0.4);
  });
});

describe("placeCard", () => {
  const landscape = {
    stageW: 1600,
    stageH: 900,
    margins: LANDSCAPE_MARGINS,
    avoid: [] as Box[],
  };

  it("puts a side card on the left of an avatar who sits right of centre", () => {
    // The Fireplace Santa: the face is at about two thirds of the frame's width.
    const subject = subjectFromFace({ x: 0.6, y: 0.26, w: 0.13, h: 0.15 });
    const placement = placeCard({ ...landscape, card: SIDE_CARD, subject });
    expect(placement?.layout).toBe("side");
    expect(placement!.box.x + placement!.box.w).toBeLessThan(subject.x);
    expect(intersects(placement!.box, subject)).toBe(false);
    expect(inside(placement!.box, LANDSCAPE_MARGINS)).toBe(true);
    expect(placement!.scale).toBeGreaterThan(0.9);
  });

  it("puts a side card on the right of a centred avatar", () => {
    const subject = DEFAULT_SUBJECT_LANDSCAPE;
    const placement = placeCard({ ...landscape, card: SIDE_CARD, subject });
    expect(placement?.layout).toBe("side");
    expect(placement!.box.x).toBeGreaterThan(subject.x + subject.w);
    expect(placement!.scale).toBeGreaterThanOrEqual(0.6);
  });

  it("goes to the other side when the page's controls block one", () => {
    const subject = DEFAULT_SUBJECT_LANDSCAPE;
    const controls = { x: 0.7, y: 0, w: 0.3, h: 1 };
    const placement = placeCard({
      ...landscape,
      card: SIDE_CARD,
      subject,
      avoid: [controls],
    });
    expect(placement!.box.x + placement!.box.w).toBeLessThan(subject.x);
  });

  it("puts a lower third below the shoulders and above the controls", () => {
    const subject = subjectFromFace({ x: 0.6, y: 0.26, w: 0.13, h: 0.15 });
    const controls = { x: 0.3, y: 0.9, w: 0.4, h: 0.1 };
    const placement = placeCard({
      ...landscape,
      card: RIBBON,
      subject,
      avoid: [controls],
    });
    expect(placement?.layout).toBe("lower_third");
    expect(placement!.box.y).toBeGreaterThan(subject.y + subject.h);
    expect(intersects(placement!.box, controls)).toBe(false);
    expect(intersects(placement!.box, subject)).toBe(false);
  });

  it("falls back to the next layout on a portrait stage", () => {
    const portrait = {
      stageW: 900,
      stageH: 1600,
      margins: PORTRAIT_MARGINS,
      avoid: [] as Box[],
      subject: DEFAULT_SUBJECT_PORTRAIT,
    };
    expect(placeCard({ ...portrait, card: SIDE_CARD })).toBeNull();
    const placement = placeCard({
      ...portrait,
      card: { width: 720, height: 960, layouts: ["side", "full"] },
    });
    expect(placement?.layout).toBe("full");
    const ribbon = placeCard({ ...portrait, card: RIBBON });
    expect(ribbon?.layout).toBe("lower_third");
    expect(inside(ribbon!.box, PORTRAIT_MARGINS)).toBe(true);
  });

  it("shrinks the avatar into a corner the page's controls leave free", () => {
    const controls = { x: 0.6, y: 0.8, w: 0.4, h: 0.2 };
    const placement = placeCard({
      ...landscape,
      card: { width: 1280, height: 720, layouts: ["full"] },
      subject: DEFAULT_SUBJECT_LANDSCAPE,
      avoid: [controls],
    });
    expect(placement?.layout).toBe("full");
    expect(placement?.pipCorner).toBe("bottom-left");
    expect(intersects(pipBox("bottom-left", 0.28), controls)).toBe(false);
  });

  it("skips layouts it does not know", () => {
    expect(
      placeCard({
        ...landscape,
        card: { width: 100, height: 100, layouts: ["corner_badge"] },
        subject: DEFAULT_SUBJECT_LANDSCAPE,
      }),
    ).toBeNull();
  });

  it("never covers the avatar or the controls, wherever the face is", () => {
    const controls = { x: 0.35, y: 0.88, w: 0.3, h: 0.12 };
    for (let fx = 0.05; fx <= 0.8; fx += 0.05) {
      const subject = subjectFromFace({ x: fx, y: 0.2, w: 0.15, h: 0.18 });
      for (const card of [SIDE_CARD, RIBBON]) {
        const placement = placeCard({
          ...landscape,
          card,
          subject,
          avoid: [controls],
        });
        if (!placement) {
          continue;
        }
        expect(intersects(placement.box, subject)).toBe(false);
        expect(intersects(placement.box, controls)).toBe(false);
        expect(inside(placement.box, LANDSCAPE_MARGINS)).toBe(true);
      }
    }
  });
});
