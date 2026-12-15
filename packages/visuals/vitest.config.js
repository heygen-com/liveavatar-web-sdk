import { fileURLToPath } from "node:url";
import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    // Test against the SDK's source, so the tests don't need it built first (CI runs `test`
    // without `build`).
    alias: {
      "@heygen/liveavatar-web-sdk": fileURLToPath(
        new URL("../js-sdk/src/index.ts", import.meta.url),
      ),
    },
  },
  test: {
    environment: "happy-dom",
    exclude: [...configDefaults.exclude, "lib/**"],
    coverage: {
      provider: "v8",
      reporter: ["text-summary"],
      reportsDirectory: "./coverage",
      include: ["src/**/*.ts"],
      exclude: ["src/**/*.test.ts", "src/test/**", "src/compiler/cli.ts"],
    },
  },
});
