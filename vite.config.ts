import cloudflare from "@cloudflare/oxlint-config/vite-plus";
import { defineConfig } from "vite-plus";

import { Licenses } from "./scripts/licenses";
import { BalancedSequencer } from "./scripts/shards";

// c12 loads these optional peers only for configurations that need them.
const OptionalLoaders = ["dotenv", "giget", "jiti"];

// Track inputs explicitly so Vite+ need not trace every Git, shell, and Node child.
const TestCache = {
  input: [
    "apps/**/src/**",
    "packages/**/src/**",
    "tests/**",
    "scripts/**",
    "package.json",
    "apps/*/package.json",
    "packages/*/package.json",
    "pnpm-lock.yaml",
    "pnpm-workspace.yaml",
    "tsconfig.json",
    "vite.config.ts",
  ],
  output: [],
};

export default defineConfig({
  fmt: {
    // agentsrc verifies the downloaded files against the lockfile.
    ignorePatterns: ["**/.agents/**", "**/skills-lock.json"],
    printWidth: 100,
    sortImports: { internalPattern: ["@localtree/", "@scripts/", "@tests/"] },
    proseWrap: "always",
  },
  lint: {
    extends: [cloudflare],
    env: cloudflare.env,
    ignorePatterns: cloudflare.ignorePatterns,
    options: { typeAware: true, typeCheck: true },
  },
  staged: {
    "*": "vp check --fix",
    ".changeset/*.md": "tsx scripts/changesets/index.ts check",
  },
  resolve: { tsconfigPaths: true },
  run: {
    tasks: {
      // Include tool versions in the task arguments so cache hits also skip installation.
      "ci:exec": { command: "npm exec --yes", cache: TestCache },
      // Avoid loading the TypeScript dependency graph in each CLI and worker subprocess.
      "ci:platform": {
        dependsOn: ["build"],
        command: "cross-env LOCALTREE_TEST_CLI=dist/cli.js pnpm test --maxWorkers=2",
        cache: TestCache,
      },
    },
  },
  test: {
    include: ["tests/**/*.test.ts"],
    // Tests own their temporary directories and child processes. Reuse the worker between files.
    isolate: false,
    unstubEnvs: true,
    sequence: { sequencer: BalancedSequencer },
    // Windows process ownership and cleanup checks launch PowerShell.
    testTimeout: process.platform === "win32" ? 15_000 : 5000,
    // Keep child process output stable when vp run forces terminal colors.
    env: { FORCE_COLOR: "0" },
  },
  pack: {
    plugins: [Licenses],
    entry: {
      cli: "apps/cli/src/cli.ts",
      index: "packages/core/src/index.ts",
      effect: "packages/core/src/effect.ts",
      vite: "packages/support/src/process/vite.ts",
      worker: "packages/core/src/worker.ts",
    },
    deps: {
      alwaysBundle: [/^@localtree\//, "effect"],
      neverBundle: OptionalLoaders,
      onlyImport: [...OptionalLoaders, "effect"],
      // Use the caller's Effect types so unique symbols keep their identity.
      dts: { alwaysBundle: /^@localtree\//, neverBundle: ["effect"] },
    },
    // Drop unused Effect imports from the shared declarations for the Promise API.
    treeshake: { moduleSideEffects: "no-external" },
    dts: { generator: "tsrs" },
    fixedExtension: false,
    format: "esm",
    platform: "node",
    target: "node24",
  },
});
