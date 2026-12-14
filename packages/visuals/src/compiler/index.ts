/** Node entry: the Visual Pack compiler. Browser code should import the package root instead. */
export {
  compilePackSource,
  scriptSafeJson,
  sha256Hex,
  type CompileOptions,
  type CompiledPack,
  type PackSource,
  type TemplateSource,
} from "./compile";
export { compilePack, readPackDir, writeCompiledPack } from "./fs";
export { PackCompileError, LIMITS, type CompileIssue } from "./errors";
export { LAYOUTS } from "./pack";
export {
  MIN_READABLE_TEXT_PX,
  STANDARD_STAGES,
  simulatePlacement,
  type PlacementIssue,
  type PlacementSimulation,
  type SimulateOptions,
  type SimulatedStage,
  type StageSimulation,
} from "../plugin/simulate";
export type {
  HostedManifest,
  HostedTemplate,
  PackDefinition,
  PropSpec,
  TimelineSpec,
  VisualSpec,
} from "../types";
