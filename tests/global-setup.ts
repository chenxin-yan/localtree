import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { execa } from "execa";
import type { TestProject } from "vite-plus/test/node";

declare module "vite-plus/test" {
  interface ProvidedContext {
    gitTemplate: string;
  }
}

// Initialize once per test run. Vitest can terminate workers without running exit listeners.
export async function setup(project: TestProject) {
  const base = await mkdtemp(path.join(tmpdir(), "localtree-suite-"));
  const cleanup = () => rm(base, { recursive: true, force: true });
  try {
    await execa("git", ["init", "-q", "--template=", base]);
    project.provide("gitTemplate", path.join(base, ".git"));
  } catch (error) {
    await cleanup();
    throw error;
  }
  return cleanup;
}
