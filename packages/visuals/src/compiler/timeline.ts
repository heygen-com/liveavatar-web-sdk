import {
  ANIMATABLE_PROPERTIES,
  type Segment,
  type Segments,
  type TimelineSpec,
  type TweenSpec,
  type TweenVars,
} from "../types";
import { Issues, LIMITS } from "./errors";
import { isPlainObject } from "./pack";

export const TARGET_RE = /^[#.][A-Za-z][A-Za-z0-9_-]{0,63}$/;

export const EASES: readonly string[] = [
  "none",
  ...["power1", "power2", "power3", "power4", "sine", "expo"].flatMap(
    (name) => [`${name}.in`, `${name}.out`, `${name}.inOut`],
  ),
  "back.out",
];

const EPSILON = 1e-9;
const SEGMENT_NAMES = ["enter", "hold", "exit"] as const;
const TWEEN_KEYS = [
  "target",
  "at",
  "duration",
  "from",
  "to",
  "ease",
  "yoyo",
  "repeat",
];

function isNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function parseVars(
  issues: Issues,
  file: string,
  where: string,
  raw: unknown,
): TweenVars | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (!isPlainObject(raw) || Object.keys(raw).length === 0) {
    issues.add(file, `${where}: must be a non-empty object`);
    return undefined;
  }
  const vars: TweenVars = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!(ANIMATABLE_PROPERTIES as readonly string[]).includes(key)) {
      issues.add(
        file,
        `${where}: "${key}" is not animatable (allowed: ${ANIMATABLE_PROPERTIES.join(", ")})`,
      );
      continue;
    }
    if (!isNumber(value) || Math.abs(value) > 1e6) {
      issues.add(file, `${where}.${key}: must be a finite number`);
      continue;
    }
    vars[key as keyof TweenVars] = value;
  }
  return vars;
}

function parseTween(
  issues: Issues,
  file: string,
  index: number,
  raw: unknown,
  duration: number,
): TweenSpec | null {
  const where = `tweens[${index}]`;
  if (!isPlainObject(raw)) {
    issues.add(file, `${where}: must be an object`);
    return null;
  }
  for (const key of Object.keys(raw)) {
    if (!TWEEN_KEYS.includes(key)) {
      issues.add(file, `${where}: unknown key "${key}"`);
    }
  }
  const { target, at, ease, yoyo, repeat } = raw;
  if (typeof target !== "string" || !TARGET_RE.test(target)) {
    issues.add(
      file,
      `${where}.target: must be one #id or .class selector (${TARGET_RE.source})`,
    );
  }
  if (!isNumber(at) || at < 0 || at > duration + EPSILON) {
    issues.add(file, `${where}.at: must be a number within [0, ${duration}]`);
  }
  if (
    !isNumber(raw.duration) ||
    raw.duration < 0 ||
    raw.duration > duration + EPSILON
  ) {
    issues.add(
      file,
      `${where}.duration: must be a number within [0, ${duration}]`,
    );
  }
  if (
    ease !== undefined &&
    (typeof ease !== "string" || !EASES.includes(ease))
  ) {
    issues.add(file, `${where}.ease: must be one of ${EASES.join(", ")}`);
  }
  if (yoyo !== undefined && typeof yoyo !== "boolean") {
    issues.add(file, `${where}.yoyo: must be true or false`);
  }
  if (
    repeat !== undefined &&
    (typeof repeat !== "number" ||
      !Number.isInteger(repeat) ||
      repeat < 0 ||
      repeat > LIMITS.repeatMax)
  ) {
    issues.add(
      file,
      `${where}.repeat: must be an integer from 0 to ${LIMITS.repeatMax}`,
    );
  }
  const from = parseVars(issues, file, `${where}.from`, raw.from);
  const to = parseVars(issues, file, `${where}.to`, raw.to);
  if (raw.from === undefined && raw.to === undefined) {
    issues.add(file, `${where}: needs "from", "to" or both`);
  }
  if (isNumber(at) && isNumber(raw.duration)) {
    const cycles = (typeof repeat === "number" ? repeat : 0) + 1;
    if (at + raw.duration * cycles > duration + 1e-6) {
      issues.add(
        file,
        `${where}: ends at ${at + raw.duration * cycles}s, after the timeline's duration ${duration}s`,
      );
    }
  }
  const tween: TweenSpec = {
    target: target as string,
    at: at as number,
    duration: raw.duration as number,
  };
  if (from) tween.from = from;
  if (to) tween.to = to;
  if (ease !== undefined) tween.ease = ease as string;
  if (yoyo !== undefined) tween.yoyo = yoyo as boolean;
  if (repeat !== undefined) tween.repeat = repeat as number;
  return tween;
}

function parseSegments(
  issues: Issues,
  file: string,
  raw: unknown,
  duration: number,
): Segments | null {
  if (!isPlainObject(raw)) {
    issues.add(file, "segments: must be an object with enter, hold and exit");
    return null;
  }
  for (const key of Object.keys(raw)) {
    if (!(SEGMENT_NAMES as readonly string[]).includes(key)) {
      issues.add(file, `segments: unknown segment "${key}"`);
    }
  }
  const out: Partial<Segments> = {};
  for (const name of SEGMENT_NAMES) {
    const seg = raw[name];
    if (
      !Array.isArray(seg) ||
      seg.length !== 2 ||
      !isNumber(seg[0]) ||
      !isNumber(seg[1]) ||
      !(seg[1] > seg[0])
    ) {
      issues.add(
        file,
        `segments.${name}: must be [start, end] with end > start`,
      );
      return null;
    }
    out[name] = [seg[0], seg[1]] as Segment;
  }
  const { enter, hold, exit } = out as Segments;
  const tiles =
    Math.abs(enter[0]) < EPSILON &&
    Math.abs(enter[1] - hold[0]) < EPSILON &&
    Math.abs(hold[1] - exit[0]) < EPSILON &&
    Math.abs(exit[1] - duration) < EPSILON;
  if (!tiles) {
    issues.add(
      file,
      `segments: enter, hold and exit must tile [0, ${duration}] in order`,
    );
  }
  return out as Segments;
}

/** Validate a parsed `timeline.json`. */
export function parseTimeline(
  issues: Issues,
  file: string,
  raw: unknown,
): TimelineSpec | null {
  if (!isPlainObject(raw)) {
    issues.add(file, "must be a JSON object");
    return null;
  }
  for (const key of Object.keys(raw)) {
    if (!["duration", "segments", "tweens"].includes(key)) {
      issues.add(file, `unknown key "${key}"`);
    }
  }
  const duration = raw.duration;
  if (
    !isNumber(duration) ||
    duration <= 0 ||
    duration > LIMITS.timelineSeconds
  ) {
    issues.add(
      file,
      `duration: must be a number of seconds in (0, ${LIMITS.timelineSeconds}]`,
    );
    return null;
  }
  const segments = parseSegments(issues, file, raw.segments, duration);
  const tweens: TweenSpec[] = [];
  if (!Array.isArray(raw.tweens)) {
    issues.add(file, "tweens: must be an array");
  } else {
    if (raw.tweens.length > LIMITS.tweens) {
      issues.add(file, `tweens: at most ${LIMITS.tweens} tweens`);
    }
    raw.tweens.forEach((tween, index) => {
      const parsed = parseTween(issues, file, index, tween, duration);
      if (parsed) {
        tweens.push(parsed);
      }
    });
  }
  if (!segments) {
    return null;
  }
  return { duration, segments, tweens };
}
