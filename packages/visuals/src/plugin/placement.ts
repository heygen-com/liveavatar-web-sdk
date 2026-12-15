/**
 * Where a card may sit on the avatar's stage. A card never covers three areas:
 *
 * - the stage's edges (a safe margin that depends on the stage's shape),
 * - the page's own controls (boxes the page passes in), and
 * - the avatar's head and shoulders (from the avatar's face box, or a centred default).
 *
 * A template lists its layouts in order of preference. `placeCard` tries each one in what is
 * left of the stage and returns the first that fits at a usable size, or null when none does.
 *
 * Every box here is a fraction of its frame: `x`, `y`, `w` and `h` run from 0 to 1.
 */

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Margins {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export type PipCorner =
  | "bottom-right"
  | "bottom-left"
  | "top-right"
  | "top-left";

/** Broadcast title-safe: about 5% on each side of a landscape stage. */
export const LANDSCAPE_MARGINS: Margins = {
  top: 0.05,
  right: 0.05,
  bottom: 0.05,
  left: 0.05,
};

/**
 * Short-form vertical video keeps captions and buttons along the bottom and right edge, so a
 * portrait stage leaves more room there.
 */
export const PORTRAIT_MARGINS: Margins = {
  top: 0.07,
  right: 0.12,
  bottom: 0.18,
  left: 0.06,
};

/** Head and shoulders of a centred avatar, in the video's frame, when no face box is known. */
export const DEFAULT_SUBJECT_LANDSCAPE: Box = {
  x: 0.32,
  y: 0.05,
  w: 0.36,
  h: 0.7,
};
export const DEFAULT_SUBJECT_PORTRAIT: Box = {
  x: 0.2,
  y: 0.12,
  w: 0.6,
  h: 0.43,
};

/** A card below this fraction of its usual size is too small to read; try the next layout. */
export const DEFAULT_MIN_CARD_SCALE = 0.6;

/** Usual size of a side card: 92% of the stage's height, at most 45% of its width. */
const SIDE_HEIGHT = 0.92;
const SIDE_MAX_WIDTH = 0.45;
/** Usual width of a lower third: 92% of the stage. */
const LOWER_THIRD_WIDTH = 0.92;
/** Space kept between a card and the avatar's head and shoulders. */
const GAP = 0.02;

export function clipBox(box: Box): Box {
  const x = Math.max(0, box.x);
  const y = Math.max(0, box.y);
  const right = Math.min(1, box.x + box.w);
  const bottom = Math.min(1, box.y + box.h);
  return { x, y, w: Math.max(0, right - x), h: Math.max(0, bottom - y) };
}

/** How far below the top of the face the protected head and shoulders reach, in face heights. */
const SHOULDERS_BELOW_FACE_TOP = 2;

/**
 * Head and shoulders from a face box: 1.6 times the face's width, from a quarter of a face
 * above the face to two face heights below its top, which takes in the neck and shoulders. A
 * lower third may cross the chest below that, as on broadcast TV.
 */
export function subjectFromFace(face: Box): Box {
  const w = face.w * 1.6;
  const top = face.y - face.h * 0.25;
  const bottom = face.y + face.h * SHOULDERS_BELOW_FACE_TOP;
  return clipBox({
    x: face.x + face.w / 2 - w / 2,
    y: top,
    w,
    h: bottom - top,
  });
}

export interface VideoFrame {
  stageW: number;
  stageH: number;
  /** The video's own size; 0 when it has no frames yet (it is then taken to fill the stage). */
  videoW: number;
  videoH: number;
  /** The video element's `object-fit`. */
  fit: string;
}

/** Map a box in the video's frame to the stage, for a centred `contain`, `cover` or `fill`. */
export function videoBoxToStage(box: Box, frame: VideoFrame): Box {
  const { stageW, stageH, videoW, videoH } = frame;
  if (!(videoW > 0 && videoH > 0 && stageW > 0 && stageH > 0)) {
    return clipBox(box);
  }
  let contentW = stageW;
  let contentH = stageH;
  if (frame.fit === "contain" || frame.fit === "cover") {
    const pick = frame.fit === "contain" ? Math.min : Math.max;
    const scale = pick(stageW / videoW, stageH / videoH);
    contentW = videoW * scale;
    contentH = videoH * scale;
  }
  const offsetX = (stageW - contentW) / 2;
  const offsetY = (stageH - contentH) / 2;
  return clipBox({
    x: (offsetX + box.x * contentW) / stageW,
    y: (offsetY + box.y * contentH) / stageH,
    w: (box.w * contentW) / stageW,
    h: (box.h * contentH) / stageH,
  });
}

/** The default head-and-shoulders box for a video of this shape, in the video's frame. */
export function defaultSubject(videoW: number, videoH: number): Box {
  return videoH > videoW ? DEFAULT_SUBJECT_PORTRAIT : DEFAULT_SUBJECT_LANDSCAPE;
}

export function defaultMargins(stageW: number, stageH: number): Margins {
  return stageH > stageW ? PORTRAIT_MARGINS : LANDSCAPE_MARGINS;
}

export interface PlaceInput {
  stageW: number;
  stageH: number;
  card: { width: number; height: number; layouts: readonly string[] };
  /** The avatar's head and shoulders, on the stage. */
  subject: Box;
  /** The page's controls, on the stage. */
  avoid: readonly Box[];
  margins: Margins;
  minScale?: number;
  /** Preferred corner for the shrunk avatar under a `full` card. */
  pipCorner?: PipCorner;
  /** Size of the shrunk avatar, as a fraction of the stage. */
  pipScale?: number;
}

export interface CardPlacement {
  layout: string;
  /** Where the card goes, on the stage. */
  box: Box;
  /** The card's size against its usual size for this layout (at most 1). */
  scale: number;
  /** For `full` cards: the corner the avatar shrinks into. */
  pipCorner?: PipCorner;
}

/** The free stretches of [lo, hi] once `blocks` are taken out, longest first. */
function freeSpans(
  lo: number,
  hi: number,
  blocks: ReadonlyArray<readonly [number, number]>,
): Array<[number, number]> {
  const sorted = [...blocks].sort((a, b) => a[0] - b[0]);
  const spans: Array<[number, number]> = [];
  let cursor = lo;
  for (const [start, end] of sorted) {
    if (end <= cursor) {
      continue;
    }
    if (start >= hi) {
      break;
    }
    if (start > cursor) {
      spans.push([cursor, Math.min(start, hi)]);
    }
    cursor = Math.max(cursor, end);
  }
  if (cursor < hi) {
    spans.push([cursor, hi]);
  }
  return spans.sort((a, b) => b[1] - b[0] - (a[1] - a[0]));
}

function overlaps(a0: number, a1: number, b0: number, b1: number): boolean {
  return a0 < b1 && b0 < a1;
}

function intersects(a: Box, b: Box): boolean {
  return (
    overlaps(a.x, a.x + a.w, b.x, b.x + b.w) &&
    overlaps(a.y, a.y + a.h, b.y, b.y + b.h)
  );
}

interface Region {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/**
 * Free rectangles of `region` with the boxes in `avoid` kept out, in two ways: the full width
 * with the blocked heights cut out (a bar along the bottom), and the full height with the
 * blocked widths cut out (a bar along a side).
 */
function freeRects(region: Region, avoid: readonly Box[]): Region[] {
  const hits = avoid.filter(
    (b) =>
      overlaps(region.left, region.right, b.x, b.x + b.w) &&
      overlaps(region.top, region.bottom, b.y, b.y + b.h),
  );
  if (hits.length === 0) {
    return [region];
  }
  const rects: Region[] = [];
  for (const [top, bottom] of freeSpans(
    region.top,
    region.bottom,
    hits.map((b) => [b.y, b.y + b.h] as const),
  )) {
    rects.push({ left: region.left, right: region.right, top, bottom });
  }
  for (const [left, right] of freeSpans(
    region.left,
    region.right,
    hits.map((b) => [b.x, b.x + b.w] as const),
  )) {
    rects.push({ left, right, top: region.top, bottom: region.bottom });
  }
  return rects;
}

function safeRegion(margins: Margins): Region {
  return {
    left: margins.left,
    right: 1 - margins.right,
    top: margins.top,
    bottom: 1 - margins.bottom,
  };
}

function placeSide(input: PlaceInput, minScale: number): CardPlacement | null {
  const { stageW, stageH, card, subject, avoid } = input;
  const ratio = card.width / card.height;
  // Usual size, in stage pixels.
  let usualH = SIDE_HEIGHT * stageH;
  let usualW = usualH * ratio;
  if (usualW > SIDE_MAX_WIDTH * stageW) {
    usualW = SIDE_MAX_WIDTH * stageW;
    usualH = usualW / ratio;
  }
  const safe = safeRegion(input.margins);
  const columns: Array<[number, number]> = [
    [subject.x + subject.w + GAP, safe.right], // right first: it wins a tie
    [safe.left, subject.x - GAP],
  ];
  let best: CardPlacement | null = null;
  for (const [left, right] of columns) {
    if (right - left <= 0) {
      continue;
    }
    const column = { left, right, top: safe.top, bottom: safe.bottom };
    for (const room of freeRects(column, avoid)) {
      const roomW = (room.right - room.left) * stageW;
      const roomH = (room.bottom - room.top) * stageH;
      const scale = Math.min(1, roomW / usualW, roomH / usualH);
      if (scale < minScale || (best && scale <= best.scale)) {
        continue;
      }
      const w = (usualW * scale) / stageW;
      const h = (usualH * scale) / stageH;
      best = {
        layout: "side",
        scale,
        box: {
          x: room.left + (room.right - room.left - w) / 2,
          y: room.top + (room.bottom - room.top - h) / 2,
          w,
          h,
        },
      };
    }
  }
  return best;
}

function placeLowerThird(
  input: PlaceInput,
  minScale: number,
): CardPlacement | null {
  const { stageW, stageH, card, subject, avoid } = input;
  const ratio = card.width / card.height;
  const usualW = LOWER_THIRD_WIDTH * stageW;
  const usualH = usualW / ratio;
  const safe = safeRegion(input.margins);
  const top = Math.max(safe.top, subject.y + subject.h + GAP);
  if (safe.bottom - top <= 0) {
    return null;
  }
  const band = { left: safe.left, right: safe.right, top, bottom: safe.bottom };
  let best: CardPlacement | null = null;
  for (const room of freeRects(band, avoid)) {
    const roomW = (room.right - room.left) * stageW;
    const roomH = (room.bottom - room.top) * stageH;
    const scale = Math.min(1, roomW / usualW, roomH / usualH);
    if (scale < minScale || (best && scale <= best.scale)) {
      continue;
    }
    const w = (usualW * scale) / stageW;
    const h = (usualH * scale) / stageH;
    best = {
      layout: "lower_third",
      scale,
      // Sits at the bottom of its room, centred across it.
      box: {
        x: room.left + (room.right - room.left - w) / 2,
        y: room.bottom - h,
        w,
        h,
      },
    };
  }
  return best;
}

const CORNERS: readonly PipCorner[] = [
  "bottom-right",
  "bottom-left",
  "top-right",
  "top-left",
];

/** The box the shrunk avatar takes in `corner`, ignoring its few pixels of margin. */
export function pipBox(corner: PipCorner, scale: number): Box {
  const [vertical, horizontal] = corner.split("-") as [string, string];
  return {
    x: horizontal === "right" ? 1 - scale : 0,
    y: vertical === "bottom" ? 1 - scale : 0,
    w: scale,
    h: scale,
  };
}

function placeFull(input: PlaceInput): CardPlacement {
  const scale = input.pipScale ?? 0.28;
  const preferred = input.pipCorner ?? "bottom-right";
  const order = [preferred, ...CORNERS.filter((c) => c !== preferred)];
  const corner =
    order.find(
      (c) => !input.avoid.some((b) => intersects(pipBox(c, scale), b)),
    ) ?? preferred;
  return {
    layout: "full",
    scale: 1,
    box: { x: 0, y: 0, w: 1, h: 1 },
    pipCorner: corner,
  };
}

/** The first of the card's layouts that fits, or null when none does. */
export function placeCard(input: PlaceInput): CardPlacement | null {
  const minScale = input.minScale ?? DEFAULT_MIN_CARD_SCALE;
  for (const layout of input.card.layouts) {
    const placement =
      layout === "side"
        ? placeSide(input, minScale)
        : layout === "lower_third"
          ? placeLowerThird(input, minScale)
          : layout === "full"
            ? placeFull(input)
            : null;
    if (placement) {
      return placement;
    }
  }
  return null;
}

/** What a stage knows when it places a card: its size, the avatar video and the page around it. */
export interface StageGeometry {
  stageW: number;
  stageH: number;
  /** The avatar video's own size; 0 or absent when it has no frames (it is then taken to fill the stage). */
  videoW?: number;
  videoH?: number;
  /** The video's `object-fit`. Default `fill`. */
  fit?: string;
  /** The avatar's face, as fractions of the video's frame; a centred default without it. */
  face?: Box | null;
  /** The page's controls, as fractions of the stage. */
  avoid?: readonly Box[];
  safeMargins?: Partial<Margins>;
  minScale?: number;
  pipCorner?: PipCorner;
  pipScale?: number;
}

export interface StagePlacement {
  /** Where the card goes, or null when none of its layouts fits. */
  placement: CardPlacement | null;
  /** The avatar's head and shoulders, on the stage. */
  subject: Box;
}

/**
 * Place a card on a stage of this geometry: the head-and-shoulders box from the face (or the
 * default for the video's shape), the safe margins for the stage's shape, then `placeCard`.
 * `VisualStage` calls it with measured values; `simulatePlacement` with standard stages.
 */
export function placeOnStage(
  card: PlaceInput["card"],
  geometry: StageGeometry,
): StagePlacement {
  const { stageW, stageH } = geometry;
  const videoW = geometry.videoW ?? 0;
  const videoH = geometry.videoH ?? 0;
  const frameBox = geometry.face
    ? subjectFromFace(geometry.face)
    : defaultSubject(videoW || stageW, videoH || stageH);
  const subject = videoBoxToStage(frameBox, {
    stageW,
    stageH,
    videoW,
    videoH,
    fit: geometry.fit ?? "fill",
  });
  const margins = {
    ...defaultMargins(stageW, stageH),
    ...geometry.safeMargins,
  };
  const placement = placeCard({
    stageW,
    stageH,
    card,
    subject,
    avoid: geometry.avoid ?? [],
    margins,
    minScale: geometry.minScale,
    pipCorner: geometry.pipCorner,
    pipScale: geometry.pipScale,
  });
  return { placement, subject };
}
