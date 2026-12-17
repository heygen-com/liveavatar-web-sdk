/**
 * The avatar's stage: the element that holds the avatar video. The plugin draws cards on a
 * layer it adds to the stage, so a page gets fullscreen cards, side cards and lower thirds
 * without any layout code of its own.
 *
 * Cards stay clear of the avatar's head and shoulders, the page's controls and the stage's
 * edges (see `placement.ts`). Each template's layouts are tried in order:
 * - `side`: a column beside the avatar, on whichever side has more room.
 * - `lower_third`: a band below the avatar's shoulders.
 * - `full`: the card covers the stage; the avatar shrinks into a free corner, above the card.
 * A card that fits none of its layouts is not shown.
 */

import {
  type Box,
  type CardPlacement,
  type Margins,
  type PipCorner,
  placeOnStage,
} from "./placement";

export type { Box, CardPlacement, Margins, PipCorner } from "./placement";

export interface VisualStageOptions {
  /**
   * The element that holds the avatar video. It should clip its children (`overflow: hidden`).
   * The card layer uses z-index 2 and a shrunk avatar 3; give page controls inside the stage
   * a higher z-index to keep them on top of fullscreen cards.
   */
  stage: HTMLElement;
  /** The avatar element to move. Defaults to the stage's first `<video>`. */
  avatar?: HTMLElement | null;
  /**
   * The avatar's face, as fractions of the avatar video's own frame (`x`, `y`, `w`, `h` from 0
   * to 1). Cards keep clear of the head and shoulders around it. Without it, the stage uses the
   * face the session's pack bundle gives (see `setAvatarFace`), or else assumes a centred avatar.
   */
  face?: Box | null;
  /**
   * The page's controls over the stage: elements (measured each time a card is placed) or
   * boxes as fractions of the stage. Cards keep clear of them.
   */
  avoid?:
    | ReadonlyArray<HTMLElement | Box>
    | (() => ReadonlyArray<HTMLElement | Box>);
  /** Stage edges cards keep clear of, as fractions. Defaults depend on the stage's shape. */
  safeMargins?: Partial<Margins>;
  /** Smallest size, against its usual size, a card may shrink to before the next layout is tried. */
  minCardScale?: number;
  /** Preferred corner the avatar shrinks into for `full` cards. Default `bottom-right`. */
  pipCorner?: PipCorner;
  /** Size of the shrunk avatar, as a fraction of the stage. Default 0.28. */
  pipScale?: number;
  /** Length of the avatar's move, in ms. Default 450. */
  transitionMs?: number;
}

/** A face found on an image of another shape than the video is not used (it would be misplaced). */
const FACE_ASPECT_TOLERANCE = 0.03;

/** The avatar's face, found by the API on a frame of this aspect (width over height). */
export interface AvatarFace extends Box {
  aspect: number;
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
  private avatarFace: AvatarFace | null = null;
  private lastAttempt: {
    stageW: number;
    stageH: number;
    subject: Box;
    avoid: number;
  } | null = null;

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

  /**
   * The face the session's pack bundle gives, used when the page passed no `face`. It is used only
   * while the video's shape matches the frame it was found on.
   */
  setAvatarFace(face: AvatarFace | null): void {
    this.avatarFace = face;
  }

  private face(videoW: number, videoH: number): Box | null {
    if (this.options.face) {
      return this.options.face;
    }
    const face = this.avatarFace;
    if (!face) {
      return null;
    }
    // No frames yet: the video is taken to fill the stage, so the face is used as found.
    if (videoW > 0 && videoH > 0) {
      const aspect = videoW / videoH;
      if (
        Math.abs(aspect - face.aspect) >
        FACE_ASPECT_TOLERANCE * face.aspect
      ) {
        return null;
      }
    }
    return { x: face.x, y: face.y, w: face.w, h: face.h };
  }

  get currentLayout(): string | null {
    return this.layout;
  }

  /** Where a card of this size and these layouts goes now, or null when it fits nowhere. */
  place(card: {
    width: number;
    height: number;
    layouts: readonly string[];
  }): CardPlacement | null {
    const rect = this.stage.getBoundingClientRect();
    const video = this.avatar instanceof HTMLVideoElement ? this.avatar : null;
    const avoid = this.avoidBoxes(rect);
    const videoW = video?.videoWidth ?? 0;
    const videoH = video?.videoHeight ?? 0;
    const { placement, subject } = placeOnStage(card, {
      stageW: rect.width,
      stageH: rect.height,
      videoW,
      videoH,
      fit: this.avatar ? getComputedStyle(this.avatar).objectFit : "fill",
      face: this.face(videoW, videoH),
      avoid,
      safeMargins: this.options.safeMargins,
      minScale: this.options.minCardScale,
      pipCorner: this.options.pipCorner,
      pipScale: this.options.pipScale,
    });
    this.lastAttempt = {
      stageW: rect.width,
      stageH: rect.height,
      subject,
      avoid: avoid.length,
    };
    return placement;
  }

  /**
   * The geometry of the last `place()`, for logs: e.g. "stage 1280x720, avatar x 0.55-0.72,
   * y 0.21-0.66, 3 controls".
   */
  describeLastAttempt(): string {
    const last = this.lastAttempt;
    if (!last) {
      return "";
    }
    const { subject } = last;
    const range = (from: number, size: number): string =>
      `${from.toFixed(2)}-${(from + size).toFixed(2)}`;
    return (
      `stage ${Math.round(last.stageW)}x${Math.round(last.stageH)}, ` +
      `avatar x ${range(subject.x, subject.w)}, y ${range(subject.y, subject.h)}, ` +
      `${last.avoid} control${last.avoid === 1 ? "" : "s"}`
    );
  }

  private avoidBoxes(stage: DOMRect): Box[] {
    const option = this.options.avoid;
    const items = typeof option === "function" ? option() : (option ?? []);
    const boxes: Box[] = [];
    for (const item of items) {
      if (!(item instanceof HTMLElement)) {
        boxes.push(item);
        continue;
      }
      const r = item.getBoundingClientRect();
      if (
        r.width <= 0 ||
        r.height <= 0 ||
        stage.width <= 0 ||
        stage.height <= 0
      ) {
        continue;
      }
      boxes.push({
        x: (r.left - stage.left) / stage.width,
        y: (r.top - stage.top) / stage.height,
        w: r.width / stage.width,
        h: r.height / stage.height,
      });
    }
    return boxes;
  }

  /**
   * Move the avatar for a card of `layout` (null: no card). Only `full` moves it: into
   * `pipCorner`, or the preferred corner.
   */
  apply(layout: string | null, pipCorner?: PipCorner): void {
    this.layout = layout;
    const avatar = this.avatar;
    if (!avatar) {
      return;
    }
    if (layout === "full") {
      const scale = this.options.pipScale ?? 0.28;
      const corner = pipCorner ?? this.options.pipCorner ?? "bottom-right";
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
