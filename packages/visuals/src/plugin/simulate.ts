/**
 * Where a card would land on common stages, and how big its text would be there, worked out
 * before the card is ever shown. The compiler CLI prints it for each template; a pack builder
 * can call it too. It runs the same `placeOnStage` as `VisualStage`.
 *
 * The avatar video is taken to fill each stage, with a centred avatar unless `face` is given.
 */

import {
  type Box,
  type CardPlacement,
  type Margins,
  placeOnStage,
} from "./placement";

export interface SimulatedStage {
  name: string;
  /** In CSS pixels. */
  width: number;
  height: number;
}

/** A landscape player, a phone held upright and a small square widget. */
export const STANDARD_STAGES: readonly SimulatedStage[] = [
  { name: "desktop 16:9", width: 1280, height: 720 },
  { name: "phone 9:16", width: 390, height: 693 },
  { name: "square widget", width: 400, height: 400 },
];

/** Text drawn smaller than this many CSS pixels is hard to read. */
export const MIN_READABLE_TEXT_PX = 12;

export interface SimulateOptions {
  stages?: readonly SimulatedStage[];
  /** The avatar's face, as fractions of the video's frame. */
  face?: Box | null;
  /** The page's controls, as fractions of the stage. */
  avoid?: readonly Box[];
  safeMargins?: Partial<Margins>;
  minCardScale?: number;
  /** The smallest text the template draws, in its own pixels (`CompiledPack.textPx`). */
  smallestTextPx?: number | null;
  minReadablePx?: number;
}

export interface StageSimulation {
  stage: SimulatedStage;
  placement: CardPlacement | null;
  /** Screen pixels per template pixel; null when the card is not shown. */
  scale: number | null;
  /** The smallest text on screen, in CSS pixels; null when unknown or not shown. */
  smallestTextPx: number | null;
}

export type PlacementIssueCode = "no_room" | "text_too_small";

export interface PlacementIssue {
  stage: string;
  code: PlacementIssueCode;
  message: string;
}

export interface PlacementSimulation {
  stages: StageSimulation[];
  issues: PlacementIssue[];
}

const round = (value: number): number => Math.round(value * 10) / 10;

/** Place a card of this size and these layouts on each stage, and report where it falls short. */
export function simulatePlacement(
  card: { width: number; height: number; layouts: readonly string[] },
  options: SimulateOptions = {},
): PlacementSimulation {
  const minReadable = options.minReadablePx ?? MIN_READABLE_TEXT_PX;
  const stages: StageSimulation[] = [];
  const issues: PlacementIssue[] = [];
  for (const stage of options.stages ?? STANDARD_STAGES) {
    const { placement } = placeOnStage(card, {
      stageW: stage.width,
      stageH: stage.height,
      face: options.face,
      avoid: options.avoid,
      safeMargins: options.safeMargins,
      minScale: options.minCardScale,
    });
    if (!placement) {
      stages.push({ stage, placement, scale: null, smallestTextPx: null });
      issues.push({
        stage: stage.name,
        code: "no_room",
        message: `no room for ${card.layouts.join("/")} clear of the avatar: the card is not shown`,
      });
      continue;
    }
    // The player fits the card in its box and keeps its shape.
    const scale = Math.min(
      (placement.box.w * stage.width) / card.width,
      (placement.box.h * stage.height) / card.height,
    );
    const smallestTextPx =
      options.smallestTextPx == null ? null : options.smallestTextPx * scale;
    stages.push({ stage, placement, scale, smallestTextPx });
    if (smallestTextPx !== null && smallestTextPx < minReadable) {
      issues.push({
        stage: stage.name,
        code: "text_too_small",
        message:
          `${placement.layout}: text as small as ${options.smallestTextPx}px draws at ` +
          `${round(smallestTextPx)}px (under ${minReadable}px)`,
      });
    }
  }
  return { stages, issues };
}
