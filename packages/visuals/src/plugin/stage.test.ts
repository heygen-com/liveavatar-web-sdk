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

  it("slides the avatar left for side cards and leaves it for lower thirds", () => {
    const { stage, video } = makeStage();
    const visual = new VisualStage({ stage });
    visual.apply("side");
    // Zoom 1.2 from the left edge, slide 20%: the right edge stays at 100% and the face moves left.
    expect(video.style.transform).toMatch(
      /^translateX\(-20(\.0+\d*)?%\) scale\(1\.2\)$/,
    );
    expect(video.style.transformOrigin).toBe("0% 30%");
    visual.apply("lower_third");
    expect(video.style.transform).toBe("rotate(0deg)");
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
