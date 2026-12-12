// The public entry points resolve to source or build URLs at runtime, so TypeScript cannot infer their imports.
/* oxlint-disable typescript/no-unsafe-assignment */
import { realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { execa } from "execa";
import { afterEach, vi } from "vite-plus/test";

import type { Localtree } from "@localtree/core";
import type { Localtree as EffectLocaltree } from "@localtree/core/effect";
import { Store } from "@localtree/core/session/store";
import { Cli, LoaderArgs, createGitRepo, createTempDir, writeConfig } from "@tests/helpers";

const Entry = Cli.endsWith(".ts")
  ? new URL("../../packages/core/src/index.ts", import.meta.url).href
  : import.meta.resolve("localtree");
const EffectEntry = Cli.endsWith(".ts")
  ? new URL("../../packages/core/src/effect.ts", import.meta.url).href
  : import.meta.resolve("localtree/effect");

// Exercise the same public entry points as a caller, including the built worker in CI.
export const Api: { Localtree: typeof Localtree } = await import(/* @vite-ignore */ Entry);
export const EffectApi: { Localtree: typeof EffectLocaltree } = await import(
  /* @vite-ignore */ EffectEntry
);

export const Shutdown = { hooks: { shutdown: "node shutdown.cjs" } };

afterEach(() => {
  vi.unstubAllEnvs();
});

async function workspace(config = {}) {
  const root = await realpath(await createGitRepo());
  const state = await createTempDir();
  await writeConfig(root, {
    name: "project",
    run: "node server.cjs",
    ...config,
  });
  await writeFile(path.join(root, "server.cjs"), "setInterval(() => {}, 1000)");
  await writeFile(
    path.join(root, "shutdown.cjs"),
    String.raw`require("node:fs").appendFileSync("stopped", "done\n")`,
  );
  const store = new Store({ root }, state);
  return { root, state, store };
}

export async function setup(config = {}) {
  const { root, state, store } = await workspace(config);
  vi.stubEnv("LOCALTREE_STATE_DIR", state);
  const project = new Api.Localtree(root);
  return { root, project, store };
}

// Separate hosts are needed for caller exit, entry flags and tests that terminate processes.
export async function fixture(body: string, config = {}) {
  const { root, state, store } = await workspace(config);
  const script = path.join(root, "script.mjs");
  await writeFile(script, `import { localtree } from ${JSON.stringify(Entry)};\n${body}`);
  const env = {
    LOCALTREE_STATE_DIR: state,
    SESSION_FILE: store.file,
    TSX_TSCONFIG_PATH: path.resolve("tsconfig.json"),
  };

  return {
    env,
    execute: (isInline = false) =>
      execa(
        process.execPath,
        [
          ...LoaderArgs,
          ...(isInline
            ? [
                "--input-type=module",
                "--eval",
                `await import(${JSON.stringify(pathToFileURL(script).href)})`,
              ]
            : [script]),
        ],
        {
          cwd: root,
          env,
          timeout: 20_000,
        },
      ),
    root,
    store,
  };
}
