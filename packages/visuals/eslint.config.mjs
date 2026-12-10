import eslint from "@eslint/js";
import tsEslint from "typescript-eslint";
import globals from "globals";

export default [
  {
    ignores: [
      "lib/**",
      "coverage/**",
      "node_modules/**",
      "eslint.config.mjs",
      "rollup.config.js",
      "vitest.config.js",
      "examples/**",
    ],
  },
  ...tsEslint.config(
    eslint.configs.recommended,
    ...tsEslint.configs.recommended,
    {
      files: ["**/*.ts"],
      languageOptions: {
        globals: { ...globals.browser, ...globals.node, ...globals.es2021 },
        parserOptions: { project: "./tsconfig.json" },
      },
      rules: {
        "@typescript-eslint/explicit-function-return-type": [
          "error",
          { allowExpressions: true, allowTypedFunctionExpressions: true },
        ],
        "@typescript-eslint/no-unused-vars": [
          "error",
          { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
        ],
        "@typescript-eslint/no-non-null-assertion": "error",
        "no-console": ["warn", { allow: ["warn", "error"] }],
        "no-debugger": "error",
        "no-duplicate-imports": "error",
        "no-var": "error",
        "prefer-const": "error",
        "prefer-template": "error",
      },
    },
  ),
  {
    // The runtime is plain browser JS that runs inside template frames.
    files: ["src/runtime/*.js"],
    languageOptions: {
      ecmaVersion: 2019,
      sourceType: "script",
      globals: { ...globals.browser },
    },
    rules: {
      ...eslint.configs.recommended.rules,
      "no-unused-vars": ["error", { caughtErrorsIgnorePattern: "^_" }],
    },
  },
  {
    files: ["**/*.test.ts", "src/test/**/*.ts"],
    rules: {
      "@typescript-eslint/explicit-function-return-type": "off",
      "@typescript-eslint/no-non-null-assertion": "off",
    },
  },
  {
    files: ["src/compiler/cli.ts"],
    rules: { "no-console": "off" },
  },
];
