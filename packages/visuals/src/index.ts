/** Browser entry: the session plugin, the template loader and the visuals runtime source. */
export {
  HyperFramesVisuals,
  MAX_FILL_PROPS,
  MAX_LATE_SHOW_MS,
  VISUAL_TOPIC,
  type AttachedCard,
  type HyperFramesVisualsOptions,
  type PackCard,
  type PackCards,
  type VisualCommand,
  type VisualLogEntry,
  type VisualSource,
  type VisualTiming,
  type SessionVisualBundle,
} from "./plugin/HyperFramesVisuals";
export {
  CLEAR_RULES,
  DEFAULT_CLEAR_RULE,
  parseClearRule,
  type ClearAfter,
  type ClearRule,
} from "./plugin/clear";
export {
  VisualStage,
  type AvatarFace,
  type Box,
  type CardPlacement,
  type Margins,
  type PipCorner,
  type VisualStageOptions,
} from "./plugin/stage";
export {
  placeCard,
  placeOnStage,
  subjectFromFace,
  type StageGeometry,
  type StagePlacement,
} from "./plugin/placement";
export {
  MIN_READABLE_TEXT_PX,
  STANDARD_STAGES,
  simulatePlacement,
  type PlacementIssue,
  type PlacementIssueCode,
  type PlacementSimulation,
  type SimulateOptions,
  type SimulatedStage,
  type StageSimulation,
} from "./plugin/simulate";
export {
  CSP_META,
  TEMPLATE_CSP,
  TemplateLoadError,
  isRuntimeMessage,
  loadTemplate,
  sealTemplate,
  sha256Hex,
  watchTemplateFrame,
  type FetchTemplateOptions,
  type FrameWatchOptions,
  type SealOptions,
} from "./loader/loader";
export {
  GSAP_SOURCE,
  RUNTIME_MESSAGE_SOURCE,
  VISUALS_RUNTIME_SOURCE,
  type RuntimeMessage,
} from "./runtime";
export * from "./types";
