import { readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";

import { expect, it } from "vite-plus/test";

import { writeConfig } from "@tests/helpers";
import { fixture } from "@tests/services/fixture";

it("returns after startup, keeps the profile alive, and saves each worker’s output through stop", async () => {
  const { root, run, store } = await fixture();
  await writeConfig(root, {
    name: "project",
    services: {
      jobs: { proxy: false, run: "node worker.cjs jobs" },
      mail: { proxy: false, run: "node worker.cjs mail" },
    },
    profiles: { preview: { env: { MODE: "preview" } } },
  });
  await writeFile(
    path.join(root, "worker.cjs"),
    `
    console.error(process.argv[2] + "-" + process.env.MODE);
    setInterval(() => {},1000);
  `,
  );
  try {
    const result = await run("start", "preview", "--detach");
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stderr).toContain("running in the background");
    expect((await store.running()).profile).toBe("preview");
    const file = path.join(store.directory, "logs", "service-jobs.log");
    await expect.poll(() => readFile(file, "utf8"), { timeout: 5000 }).toContain("jobs-preview");
    if (process.platform !== "win32") {
      expect((await stat(file)).mode & 0o077).toBe(0);
    }
    const [duplicate, selected] = await Promise.all([
      run("start", "--detach"),
      run("logs", "jobs"),
    ]);
    expect(duplicate.exitCode).toBe(1);
    expect(duplicate.stderr).toContain("already running");
    expect(selected.stdout).toBe("jobs-preview");
  } finally {
    await run("stop");
  }
  await expect(store.read()).resolves.toBeUndefined();
  const logs = await run("logs");
  expect(logs.stdout).toContain("jobs-preview");
  expect(logs.stdout).toContain("mail-preview");
  await writeConfig(root, {
    name: "project",
    hooks: { bootstrap: "exit 2" },
    run: "node worker.cjs",
  });
  const failure = await run("start", "--detach");
  expect(failure.exitCode).toBe(1);
  expect(failure.stderr).toContain("Bootstrap hook exited 2");
  await expect(store.read()).resolves.toBeUndefined();
  expect((await run("logs")).exitCode).toBe(1);
}, 40_000);
