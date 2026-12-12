import { mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { execa } from "execa";
import { afterEach } from "vite-plus/test";

// Run the compiled CLI with the same Node loader as an installed package.
export const Cli = path.resolve(process.env.LOCALTREE_TEST_CLI ?? "apps/cli/src/cli.ts");
export const LoaderArgs = Cli.endsWith(".ts") ? ["--import", import.meta.resolve("tsx")] : [];
export const CliArgs = [...LoaderArgs, Cli];

export type FixtureValue =
  | string
  | number
  | boolean
  | null
  | Array<FixtureValue>
  | { [key: string]: FixtureValue | undefined };

const temporary: Array<string> = [];

afterEach(async () => {
  await Promise.all(
    temporary.splice(0).map(async (dir) => {
      // Windows keeps a directory busy until processes using it have fully exited.
      await rm(dir, { force: true, maxRetries: 20, recursive: true, retryDelay: 250 });
    }),
  );
});

export async function createTempDir(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), "localtree-test-"));
  temporary.push(directory);

  return directory;
}

/** After the owner exits, make the abandoned lock stale without waiting for its lease. */
export async function ageLock(lockTarget: string): Promise<void> {
  const stale = new Date(0);
  await utimes(`${lockTarget}.lock`, stale, stale);
}

export async function createGitRepo(): Promise<string> {
  const root = await createTempDir();
  await execa("git", ["init", "-q", "--template=", root]);
  return root;
}

/** Linked worktrees need an existing commit to branch from. */
export async function createCommittedRepo(): Promise<string> {
  const root = await createGitRepo();
  await execa("git", [
    "-C",
    root,
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.test",
    "commit",
    "--allow-empty",
    "-qm",
    "initial",
  ]);

  return root;
}

export async function writeConfig(root: string, config: FixtureValue): Promise<void> {
  await writeFile(path.join(root, "package.json"), JSON.stringify({ localtree: config }));
}

/**
 * Writes a Node.js script that runs as the command `name` from `bin`. Windows cannot execute
 * shebang scripts, so it gets a `.cmd` shim like the ones npm installs.
 */
export async function writeExecutable(bin: string, name: string, script: string): Promise<void> {
  if (process.platform !== "win32") {
    await writeFile(path.join(bin, name), `#!${process.execPath}\n${script}`, { mode: 0o755 });

    return;
  }

  await writeFile(path.join(bin, `${name}.js`), script);
  await writeFile(path.join(bin, `${name}.cmd`), `@"${process.execPath}" "%~dp0${name}.js" %*\r\n`);
}

/** An environment with `bin` first on the search path. Windows spells the variable `Path`. */
export function prependPath(env: NodeJS.ProcessEnv, bin: string): NodeJS.ProcessEnv {
  const key = Object.keys(env).find((name) => name.toUpperCase() === "PATH") ?? "PATH";

  return { ...env, [key]: `${bin}${path.delimiter}${env[key] ?? ""}` };
}
