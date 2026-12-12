import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdir, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import { setInterval } from "node:timers/promises";

import getPort from "get-port";
import { onTestFinished } from "vite-plus/test";

import type { Config } from "@localtree/core/config/types";
import { Control } from "@localtree/core/session/control";
import { Store } from "@localtree/core/session/store";
import {
  CliArgs,
  createGitRepo,
  createTempDir,
  prependPath,
  writeConfig,
  writeExecutable,
} from "@tests/helpers";

/** A shell command that sleeps, in both sh and cmd.exe. */
export function sleepCommand(seconds: number): string {
  return `node -e "setTimeout(() => {}, ${seconds * 1000})"`;
}

export async function waitUntil(
  check: () => Promise<boolean>,
  diagnostic = () => "",
  timeout = 10_000,
) {
  if (await check()) {
    return;
  }

  for await (const deadline of setInterval(50, Date.now() + timeout)) {
    if (Date.now() >= deadline) {
      break;
    }

    if (await check()) {
      return;
    }
  }

  throw new Error(`Timed out: ${diagnostic()}`);
}

export const Hooks = { bootstrap: "node hook.cjs bootstrap", shutdown: "node hook.cjs shutdown" };

export async function createFixture(extra: Partial<Config> = {}) {
  const root = await realpath(await createGitRepo());
  const state = await createTempDir();
  const bin = path.join(await createTempDir(), "bin");
  await mkdir(bin);
  await writeExecutable(bin, "portless", "process.exit(1);\n");
  const port = await getPort();

  const env = {
    ...prependPath(process.env, bin),
    FROM_URL: `http://localhost:${port}`,
    LOCALTREE_STATE_DIR: state,
    PORTLESS: "1",
    MESSAGE: "hello",
    NO_COLOR: "1",
    TSX_TSCONFIG_PATH: path.resolve("tsconfig.json"),
    WEB_PORT: String(port),
    WEB_URL: `http://localhost:${port}`,
  };

  await writeFile(
    path.join(root, "hook.cjs"),
    `const { appendFileSync } = require("node:fs");
const entry = {
  stage: process.argv[2],
  workspace: process.env.WORKSPACE_NAME,
  compose: process.env.COMPOSE_PROJECT_NAME,
  port: process.env.WEB_PORT,
};
appendFileSync("hooks.jsonl", JSON.stringify(entry) + "\\n");`,
  );
  await writeFile(
    path.join(root, "run.cjs"),
    `const { createServer } = require("node:http");
createServer((_request, response) => response.end(process.env.MESSAGE))
  .listen(Number(process.env.WEB_PORT), "127.0.0.1");`,
  );
  await writeConfig(root, {
    name: "project",
    run: "node run.cjs",
    ...extra,
  });
  const store = new Store({ root }, state);

  return { bin, env, root, state, store };
}

export function track(child: ChildProcess) {
  onTestFinished(async () => {
    if (child.exitCode !== null || child.signalCode !== null) {
      return;
    }
    const exited = once(child, "exit");
    child.kill("SIGTERM");
    await exited;
  });
}

export function launch(root: string, env: NodeJS.ProcessEnv, args: Array<string>) {
  const child = spawn(process.execPath, [...CliArgs, ...args], {
    cwd: root,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });

  track(child);
  let output = "";
  child.stdout.on("data", (chunk) => {
    output += chunk;
  });
  child.stderr.on("data", (chunk) => {
    output += chunk;
  });

  const done = (async () => {
    await once(child, "close");

    return { code: child.exitCode, output };
  })();

  return { child, done, output: () => output };
}

// Teardown-only callers already hold the owner handle. Use the same stop request as the CLI.
export async function stopOwner(store: Store, ...owners: Array<ReturnType<typeof launch>>) {
  const session = await store.read();
  const owner = owners.find(({ child }) => child.pid === session?.pid);
  if (!session || !owner || owner.child.exitCode !== null || owner.child.signalCode !== null) {
    throw new Error("Expected a live fixture owner");
  }
  await Control.request(store, session);
  return await owner.done;
}
