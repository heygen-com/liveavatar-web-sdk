/**
 * The avatar's stage: the element that holds the avatar video. The plugin draws cards on a
 * layer it adds to the stage and moves the avatar to suit each card's layout, so a page
 * gets fullscreen cards, side cards and lower thirds without any layout code of its own.
 *
 * Layouts (a template's first layout hint):
 * - `full`: the card covers the stage; the avatar shrinks into a corner, above the card.
 * - `side`: the card sits on the right; the avatar slides left to make room.
 * - `lower_third`, or anything else: the card overlays the avatar, which stays put.
 */

export type PipCorner =
  | "bottom-right"
  | "bottom-left"
  | "top-right"
  | "top-left";

export interface VisualStageOptions {
  /**
   * The element that holds the avatar video. It should clip its children (`overflow: hidden`).
   * The card layer uses z-index 2 and a shrunk avatar 3; give page controls inside the stage
   * a higher z-index to keep them on top of fullscreen cards.
   */
  stage: HTMLElement;
  /** The avatar element to move. Defaults to the stage's first `<video>`. */
  avatar?: HTMLElement | null;
  /** Corner the avatar shrinks into for `full` cards. Default `bottom-right`. */
  pipCorner?: PipCorner;
  /** Size of the shrunk avatar, as a fraction of the stage. Default 0.28. */
  pipScale?: number;
  /**
   * For `side` cards the avatar zooms in by this factor, anchored on its left edge, and slides
   * left by `sideZoom - 1` of its width: the frame stays filled and the face moves left by half
   * that. Default 1.2.
   */
  sideZoom?: number;
  /** Length of the avatar's move, in ms. Default 450. */
  transitionMs?: number;
}

const PIP_MARGIN_PX = 16;
const PIP_RADIUS_PX = 14;
/** Inline styles the stage changes on the avatar, restored on `dispose()`. */
const AVATAR_PROPS = [
  "transform",
  "transformOrigin",
  "transition",
  "borderRadius",
  "boxShadow",
  "position",
  "zIndex",
  "willChange",
] as const;

export class VisualStage {
  /** Layer the card players go in; it covers the stage and ignores the pointer. */
  readonly layer: HTMLDivElement;
  private readonly stage: HTMLElement;
  private readonly avatar: HTMLElement | null;
  private readonly saved: Partial<
    Record<(typeof AVATAR_PROPS)[number], string>
  > = {};
  private readonly savedStagePosition: string | null = null;
  private layout: string | null = null;

  constructor(private readonly options: VisualStageOptions) {
    this.stage = options.stage;
    this.avatar = options.avatar ?? this.stage.querySelector("video");
    if (["", "static"].includes(getComputedStyle(this.stage).position)) {
      this.savedStagePosition = this.stage.style.position;
      this.stage.style.position = "relative";
    }
    this.layer = document.createElement("div");
    this.layer.dataset.liveavatarVisuals = "layer";
    Object.assign(this.layer.style, {
      position: "absolute",
      inset: "0",
      pointerEvents: "none",
      zIndex: "2",
      overflow: "hidden",
    });
    this.stage.appendChild(this.layer);
    if (this.avatar) {
      for (const prop of AVATAR_PROPS) {
        this.saved[prop] = this.avatar.style[prop];
      }
      const ms = options.transitionMs ?? 450;
      this.avatar.style.transition = `transform ${ms}ms cubic-bezier(0.22, 1, 0.36, 1), border-radius ${ms}ms, box-shadow ${ms}ms`;
      this.avatar.style.willChange = "transform";
      if (["", "static"].includes(getComputedStyle(this.avatar).position)) {
        this.avatar.style.position = "relative";
      }
    }
  }

  get currentLayout(): string | null {
    return this.layout;
  }

  /** Move the avatar for a card of `layout` (null: no card). */
  apply(layout: string | null): void {
    this.layout = layout;
    const avatar = this.avatar;
    if (!avatar) {
      return;
    }
    if (layout === "full") {
      const scale = this.options.pipScale ?? 0.28;
      const corner = this.options.pipCorner ?? "bottom-right";
      const [vertical, horizontal] = corner.split("-") as [string, string];
      const dx = horizontal === "right" ? -PIP_MARGIN_PX : PIP_MARGIN_PX;
      const dy = vertical === "bottom" ? -PIP_MARGIN_PX : PIP_MARGIN_PX;
      avatar.style.transformOrigin = `${horizontal === "right" ? "100%" : "0%"} ${vertical === "bottom" ? "100%" : "0%"}`;
      avatar.style.transform = `translate(${dx}px, ${dy}px) scale(${scale})`;
      // Radius and shadow are scaled with the avatar, so size them up to look right small.
      avatar.style.borderRadius = `${Math.round(PIP_RADIUS_PX / scale)}px`;
      avatar.style.boxShadow = `0 ${Math.round(10 / scale)}px ${Math.round(30 / scale)}px rgba(0, 0, 0, 0.45)`;
      avatar.style.zIndex = "3"; // above the card layer
      return;
    }
    avatar.style.zIndex = this.saved.zIndex ?? "";
    avatar.style.borderRadius = this.saved.borderRadius ?? "";
    avatar.style.boxShadow = this.saved.boxShadow ?? "";
    if (layout === "side") {
      const zoom = Math.max(1, this.options.sideZoom ?? 1.2);
      // Anchored left, near head height, so the zoom crops mostly below the face.
      avatar.style.transformOrigin = "0% 30%";
      const slide = Math.round((zoom - 1) * 10000) / 100;
      avatar.style.transform = `translateX(-${slide}%) scale(${zoom})`;
      return;
    }
    avatar.style.transformOrigin = "50% 50%";
    avatar.style.transform = this.saved.transform ?? "";
  }

  /** Put the avatar back as it was and remove the card layer. */
  dispose(): void {
    if (this.avatar) {
      for (const prop of AVATAR_PROPS) {
        this.avatar.style[prop] = this.saved[prop] ?? "";
      }
    }
    if (this.savedStagePosition !== null) {
      this.stage.style.position = this.savedStagePosition;
    }
    this.layer.remove();
    this.layout = null;
  }
}
