import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import resolve from "@rollup/plugin-node-resolve";
import typescript from "@rollup/plugin-typescript";

const require = createRequire(import.meta.url);

/** `import text from "./file.js?raw"` → the file's text as a string. */
function raw() {
  return {
    name: "raw",
    resolveId(source, importer) {
      if (!source.endsWith("?raw")) return null;
      const file = source.slice(0, -4);
      const resolved = file.startsWith(".")
        ? path.resolve(path.dirname(importer), file)
        : require.resolve(file);
      return `\0raw:${resolved}`;
    },
    load(id) {
      if (!id.startsWith("\0raw:")) return null;
      const file = id.slice(5);
      this.addWatchFile(file);
      return `export default ${JSON.stringify(readFileSync(file, "utf8"))};`;
    },
  };
}

const ts = (declaration) =>
  typescript({
    tsconfig: "./tsconfig.json",
    declaration,
    declarationDir: declaration ? "lib" : undefined,
    rootDir: "src",
    exclude: ["src/**/*.test.ts", "src/test/**"],
  });

const nodeExternal = [/^node:/, "parse5", "css-tree"];

export default [
  // Browser entry: plugin, loader, runtime source.
  {
    input: "src/index.ts",
    output: [
      { file: "lib/index.esm.js", format: "esm" },
      { file: "lib/index.cjs.js", format: "cjs" },
    ],
    plugins: [raw(), resolve({ browser: true }), ts(true)],
    external: ["@heygen/liveavatar-web-sdk", "@hyperframes/player"],
  },
  // Node entry: compiler.
  {
    input: "src/compiler/index.ts",
    output: { file: "lib/compiler.esm.js", format: "esm" },
    plugins: [ts(false)],
    external: nodeExternal,
  },
  // CLI.
  {
    input: "src/compiler/cli.ts",
    output: {
      file: "lib/cli.js",
      format: "esm",
      banner: "#!/usr/bin/env node",
    },
    plugins: [ts(false)],
    external: nodeExternal,
  },
];
