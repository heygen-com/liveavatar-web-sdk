// @vitest-environment node
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { compilePackSource } from "./compile";
import { PackCompileError } from "./errors";
import { BASE_CSS, BASE_HTML, makeSource } from "../test/fixtures";

type ParityCase = {
  id: string;
  part: "html" | "css";
  input: string;
} & (
  | { expect: "reject"; server_code: string; compiler_error: string }
  | { expect: "accept" }
);

const FIXTURE = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../test/fixtures/parity/compiler-server-rejects.json",
);
const { cases } = JSON.parse(readFileSync(FIXTURE, "utf8")) as {
  cases: ParityCase[];
};

/** Every problem the compiler reports for the fixture template with `c` added. */
function compileCase(c: ParityCase): string[] {
  const source = makeSource(
    c.part === "html"
      ? { html: `${BASE_HTML}\n${c.input}` }
      : { css: `${BASE_CSS}\n${c.input}` },
  );
  try {
    compilePackSource(source);
  } catch (error) {
    expect(error).toBeInstanceOf(PackCompileError);
    return (error as PackCompileError).issues.map((issue) => issue.message);
  }
  return [];
}

describe("compiler/server parity fixture", () => {
  it("has unique case ids", () => {
    const ids = cases.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  const rejects = cases.filter((c) => c.expect === "reject");
  const accepts = cases.filter((c) => c.expect === "accept");

  it.each(rejects.map((c) => [c.id, c] as const))(
    "rejects %s, as the server does",
    (_id, c) => {
      if (c.expect !== "reject") throw new Error("unreachable");
      const started = performance.now();
      const problems = compileCase(c);
      // Every grammar runs in linear time: no case may take long.
      expect(performance.now() - started).toBeLessThan(1000);
      expect(problems.length).toBeGreaterThan(0);
      expect(problems.join("\n")).toContain(c.compiler_error);
    },
  );

  it.each(accepts.map((c) => [c.id, c] as const))(
    "accepts %s, as the server does",
    (_id, c) => {
      expect(compileCase(c)).toEqual([]);
    },
  );
});
