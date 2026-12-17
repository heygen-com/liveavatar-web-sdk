import { afterEach, describe, expect, it } from "vitest";
import { VisualStage } from "./stage";

function makeStage() {
  const stage = document.createElement("div");
  const video = document.createElement("video");
  video.style.transform = "rotate(0deg)";
  stage.appendChild(video);
  document.body.appendChild(stage);
  return { stage, video };
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("VisualStage", () => {
  it("adds a pointer-transparent card layer over the stage", () => {
    const { stage } = makeStage();
    const visual = new VisualStage({ stage });
    expect(visual.layer.parentElement).toBe(stage);
    expect(visual.layer.style.pointerEvents).toBe("none");
    expect(visual.layer.style.inset).toBe("0");
    expect(stage.style.position).toBe("relative");
  });

  it("shrinks the avatar into the corner, above the card, for full cards", () => {
    const { stage, video } = makeStage();
    const visual = new VisualStage({ stage, pipScale: 0.25 });
    visual.apply("full");
    expect(video.style.transform).toBe("translate(-16px, -16px) scale(0.25)");
    expect(video.style.transformOrigin).toBe("100% 100%");
    expect(Number(video.style.zIndex)).toBeGreaterThan(
      Number(visual.layer.style.zIndex),
    );
    expect(visual.currentLayout).toBe("full");
  });

  it("uses the chosen corner", () => {
    const { stage, video } = makeStage();
    new VisualStage({ stage, pipCorner: "top-left" }).apply("full");
    expect(video.style.transformOrigin).toBe("0% 0%");
    expect(video.style.transform).toMatch(/^translate\(16px, 16px\)/);
  });

  it("leaves the avatar in place for side cards and lower thirds", () => {
    const { stage, video } = makeStage();
    const visual = new VisualStage({ stage });
    visual.apply("side");
    expect(video.style.transform).toBe("rotate(0deg)");
    visual.apply("lower_third");
    expect(video.style.transform).toBe("rotate(0deg)");
  });

  it("shrinks the avatar into the corner it is given", () => {
    const { stage, video } = makeStage();
    new VisualStage({ stage }).apply("full", "bottom-left");
    expect(video.style.transformOrigin).toBe("0% 100%");
  });

  it("places a side card clear of the avatar's face and the page's controls", () => {
    const { stage } = makeStage();
    stage.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 1600, height: 900 }) as DOMRect;
    const controls = document.createElement("div");
    controls.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 200, height: 900 }) as DOMRect;
    const visual = new VisualStage({
      stage,
      face: { x: 0.6, y: 0.26, w: 0.13, h: 0.15 },
      avoid: [controls],
    });
    const placement = visual.place({
      width: 720,
      height: 960,
      layouts: ["side"],
    });
    expect(placement?.layout).toBe("side");
    // Left of the face, and right of the controls along the left edge.
    expect(placement!.box.x).toBeGreaterThanOrEqual(200 / 1600);
    expect(placement!.box.x + placement!.box.w).toBeLessThan(0.6);
  });

  describe("the avatar face from the session's pack bundle", () => {
    // Santa, right of centre in a 16:9 frame.
    const SANTA = { x: 0.593, y: 0.265, w: 0.093, h: 0.176, aspect: 16 / 9 };
    const SIDE = { width: 720, height: 960, layouts: ["side"] };

    function santaStage(videoW = 1280, videoH = 720) {
      const { stage, video } = makeStage();
      stage.getBoundingClientRect = () =>
        ({ left: 0, top: 0, width: 1600, height: 900 }) as DOMRect;
      Object.defineProperty(video, "videoWidth", { value: videoW });
      Object.defineProperty(video, "videoHeight", { value: videoH });
      return stage;
    }

    it("puts side cards in the empty half instead of a strip beside a centred avatar", () => {
      const visual = new VisualStage({ stage: santaStage() });
      const centred = visual.place(SIDE)!;
      expect(centred.box.x).toBeGreaterThan(0.6); // the right strip, over Santa's body
      expect(centred.scale).toBeLessThan(0.7);

      visual.setAvatarFace(SANTA);
      const placed = visual.place(SIDE)!;
      expect(placed.box.x + placed.box.w).toBeLessThan(SANTA.x);
      expect(placed.scale).toBeGreaterThan(0.9);
    });

    it("gives way to a face the page passed", () => {
      const page = { x: 0.1, y: 0.2, w: 0.1, h: 0.15 };
      const visual = new VisualStage({ stage: santaStage(), face: page });
      visual.setAvatarFace(SANTA);
      expect(visual.place(SIDE)!.box.x).toBeGreaterThan(0.2);
    });

    it("is not used on a video of another shape", () => {
      const visual = new VisualStage({ stage: santaStage(720, 1280) });
      const centred = visual.place(SIDE);
      visual.setAvatarFace(SANTA);
      expect(visual.place(SIDE)).toEqual(centred);
    });

    it("is used as found before the video has frames", () => {
      const visual = new VisualStage({ stage: santaStage(0, 0) });
      visual.setAvatarFace(SANTA);
      const placed = visual.place(SIDE)!;
      expect(placed.box.x + placed.box.w).toBeLessThan(SANTA.x);
    });
  });

  it("puts the avatar back when the card goes, and on dispose", () => {
    const { stage, video } = makeStage();
    const visual = new VisualStage({ stage });
    visual.apply("full");
    visual.apply(null);
    expect(video.style.transform).toBe("rotate(0deg)");
    expect(video.style.zIndex).toBe("");
    visual.apply("full");
    visual.dispose();
    expect(video.style.transform).toBe("rotate(0deg)");
    expect(video.style.transition).toBe("");
    expect(stage.querySelector("[data-liveavatar-visuals]")).toBeNull();
  });

  it("works without an avatar element", () => {
    const stage = document.createElement("div");
    const visual = new VisualStage({ stage });
    expect(() => visual.apply("full")).not.toThrow();
  });
});
