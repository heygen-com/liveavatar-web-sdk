/** `liveavatar-visuals-compile <source-pack-dir> <output-dir> [--pack-id <id>]` */
import { compilePack } from "./fs";
import { PackCompileError } from "./errors";

const USAGE =
  "usage: liveavatar-visuals-compile <source-pack-dir> <output-dir> [--pack-id <id>]";

async function main(argv: string[]): Promise<number> {
  const positional: string[] = [];
  let packId: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    if (arg === "--pack-id") {
      packId = argv[++i];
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
    return 0;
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
