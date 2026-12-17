import type { ClearRule } from "./plugin/clear";

/** Types shared by the compiler, the loader and the plugin (Visual Pack format v1). */

export type Segment = [number, number];

export interface Segments {
  enter: Segment;
  hold: Segment;
  exit: Segment;
}

export interface StringPropSpec {
  type: "string";
  max_length: number;
  required?: boolean;
}

export interface StringListPropSpec {
  type: "string_list";
  max_items: number;
  max_length: number;
}

export type PropSpec = StringPropSpec | StringListPropSpec;

export type PropSpecs = Record<string, PropSpec>;

export const ANIMATABLE_PROPERTIES = [
  "opacity",
  "x",
  "y",
  "xPercent",
  "yPercent",
  "scale",
  "scaleX",
  "scaleY",
  "rotation",
  "skewX",
  "skewY",
] as const;

export type AnimatableProperty = (typeof ANIMATABLE_PROPERTIES)[number];

export type TweenVars = Partial<Record<AnimatableProperty, number>>;

export interface TweenSpec {
  target: string;
  at: number;
  duration: number;
  from?: TweenVars;
  to?: TweenVars;
  ease?: string;
  yoyo?: boolean;
  repeat?: number;
}

export interface TimelineSpec {
  duration: number;
  segments: Segments;
  tweens: TweenSpec[];
}

/** One template in a source `pack.json`. */
export interface PackTemplateDefinition {
  width: number;
  height: number;
  layouts: string[];
  props: PropSpecs;
}

/** A source `pack.json`. */
export interface PackDefinition {
  schema: 1;
  name: string;
  version: string;
  templates: Record<string, PackTemplateDefinition>;
  /** When the pack's cards clear themselves once shown (copied to the manifest). */
  clear?: ClearRule;
}

/** The JSON in a compiled template's `#hf-visual-spec` block. */
export interface VisualSpec {
  template: string;
  width: number;
  height: number;
  props: PropSpecs;
  timeline: TimelineSpec;
}

/** One template in the hosted `manifest.json`. */
export interface HostedTemplate {
  file: string;
  sha256: string;
  width: number;
  height: number;
  layouts: string[];
  data_channel: string;
  segments: Segments;
  props: PropSpecs;
}

/** The hosted `manifest.json`, published next to the compiled templates. */
export interface HostedManifest {
  schema: 1;
  pack_id: string;
  version: string;
  runtime: string;
  templates: Record<string, HostedTemplate>;
  /** The pack's default clear rule (from `pack.json`); a card's own `clear` wins. */
  clear?: ClearRule;
}

export const RUNTIME_VERSION = "1";
export const DATA_CHANNEL = "card";
