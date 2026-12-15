/** `liveavatar-visuals-compile <source-pack-dir> <output-dir> [--pack-id <id>] [--face x,y,w,h] [--min-text <px>] [--strict]` */
import { compilePack } from "./fs";
import { PackCompileError } from "./errors";
import type { CompiledPack } from "./compile";
import type { Box } from "../plugin/placement";
import { MIN_READABLE_TEXT_PX, simulatePlacement } from "../plugin/simulate";

const USAGE =
  "usage: liveavatar-visuals-compile <source-pack-dir> <output-dir> [--pack-id <id>] [--face x,y,w,h] [--min-text <px>] [--strict]\n" +
  "  --face      the avatar's face box, as fractions of its video (default: a centred avatar)\n" +
  `  --min-text  smallest readable text on screen, in CSS px (default: ${MIN_READABLE_TEXT_PX})\n` +
  "  --strict    exit 1 when a card has no room or its text is too small on a standard stage";

function parseFace(value: string | undefined): Box | null {
  const parts = (value ?? "").split(",").map(Number);
  if (parts.length !== 4 || parts.some((n) => !(n >= 0 && n <= 1))) {
    return null;
  }
  const [x, y, w, h] = parts as [number, number, number, number];
  return { x, y, w, h };
}

const pct = (value: number): string => `${Math.round(value * 100)}%`;

/** Where each card lands on the standard stages. Returns how many problems it found. */
function reportPlacement(
  pack: CompiledPack,
  face: Box | null,
  minReadablePx: number,
): number {
  console.log(
    `placement on standard stages (${face ? "given face" : "centred avatar"}; text under ${minReadablePx}px is hard to read):`,
  );
  let problems = 0;
  for (const [id, t] of Object.entries(pack.manifest.templates)) {
    const smallest = pack.textPx[id] ?? null;
    const { stages, issues } = simulatePlacement(t, {
      face,
      smallestTextPx: smallest,
      minReadablePx,
    });
    const cells = stages.map(({ stage, placement, scale, smallestTextPx }) => {
      if (!placement || scale === null) {
        return `${stage.name}: not shown`;
      }
      const text =
        smallestTextPx === null
          ? ""
          : `, text >= ${smallestTextPx.toFixed(1)}px`;
      return `${stage.name}: ${placement.layout} at ${pct(placement.scale)}${text}`;
    });
    console.log(`  ${id}: ${cells.join(" | ")}`);
    for (const issue of issues) {
      console.warn(`  warning: ${id} on ${issue.stage}: ${issue.message}`);
    }
    problems += issues.length;
  }
  return problems;
}

async function main(argv: string[]): Promise<number> {
  const positional: string[] = [];
  let packId: string | undefined;
  let face: Box | null = null;
  let strict = false;
  let minText = MIN_READABLE_TEXT_PX;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    if (arg === "--pack-id") {
      packId = argv[++i];
    } else if (arg === "--face") {
      face = parseFace(argv[++i]);
      if (!face) {
        console.error("--face must be x,y,w,h: four fractions from 0 to 1");
        return 2;
      }
    } else if (arg === "--min-text") {
      minText = Number(argv[++i]);
      if (!(minText > 0)) {
        console.error("--min-text must be a number of pixels above 0");
        return 2;
      }
    } else if (arg === "--strict") {
      strict = true;
    } else if (arg === "-h" || arg === "--help") {
      console.log(USAGE);
      return 0;
    } else {
      positional.push(arg);
    }
  }
  const [srcDir, outDir] = positional;
  if (!srcDir || !outDir || positional.length !== 2) {
    console.error(USAGE);
    return 2;
  }
  try {
    const pack = await compilePack(srcDir, outDir, { packId });
    for (const [id, t] of Object.entries(pack.manifest.templates)) {
      console.log(`${id}: ${t.file} sha256 ${t.sha256}`);
    }
    console.log(`wrote ${outDir}/manifest.json`);
    const problems = reportPlacement(pack, face, minText);
    return strict && problems > 0 ? 1 : 0;
  } catch (error) {
    console.error(
      error instanceof PackCompileError ? error.message : String(error),
    );
    return 1;
  }
}

void main(process.argv.slice(2)).then((code) => {
  process.exitCode = code;
});
