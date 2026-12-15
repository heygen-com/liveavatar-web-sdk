export interface CompileIssue {
  /** Source file the problem is in, relative to the pack directory. */
  file: string;
  message: string;
}

/** Thrown when a source pack is outside the format; lists every problem found. */
export class PackCompileError extends Error {
  constructor(readonly issues: CompileIssue[]) {
    super(
      `Visual pack rejected (${issues.length} problem${issues.length === 1 ? "" : "s"}):\n${issues
        .map((issue) => `  ${issue.file}: ${issue.message}`)
        .join("\n")}`,
    );
    this.name = "PackCompileError";
  }
}

/** Collects problems for one file so a run can report all of them at once. */
export class Issues {
  readonly list: CompileIssue[] = [];

  add(file: string, message: string): void {
    this.list.push({ file, message });
  }

  get empty(): boolean {
    return this.list.length === 0;
  }

  throwIfAny(): void {
    if (!this.empty) {
      throw new PackCompileError(this.list);
    }
  }
}

/** Format limits. "MB" and "KB" are binary units (1 MB = 1,048,576 bytes). */
export const LIMITS = {
  compiledFileBytes: 1_572_864,
  packBytes: 2_097_152,
  templates: 12,
  domElements: 1500,
  /** Nesting levels below <html>: <body> is 1, <div id="root"> 2. */
  domDepth: 64,
  specJsonBytes: 65_536,
  timelineSeconds: 120,
  textAttributeLength: 1000,
  fitMaxPx: 512,
  fitMaxLines: 20,
  tweens: 200,
  repeatMax: 20,
  maxLength: 2000,
  maxItems: 50,
  dimension: 4096,
  /** Embedded images, from each image's header: twice the largest template a side... */
  imageSidePx: 8192,
  /** ...and 16.8 million pixels (64 MB decoded) in all. */
  imagePixels: 16_777_216,
} as const;
