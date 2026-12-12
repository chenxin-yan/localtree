import { stat, writeFile } from "node:fs/promises";

import { Effect } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { acquire } from "@localtree/core/session/lock";
import type { Session } from "@localtree/core/session/schema";
import { Store } from "@localtree/core/session/store";
import { Workspaces } from "@localtree/core/workspace/resolve";
import { Identity } from "@localtree/support/process/identity";
import { createGitRepo, createTempDir } from "@tests/helpers";

describe("session", () => {
  it("writes private state atomically and does not remove a different session", async () => {
    const workspace = await Effect.runPromise(Workspaces.resolve("project", await createGitRepo()));
    const store = new Store(workspace, await createTempDir());
    const owner = await Identity.get(process.pid);

    const session: Session = {
      env: { SECRET: "value" },
      id: "one",
      ownerStartToken: owner.startToken,
      pid: process.pid,
      processes: [],
      root: workspace.root,
      startedAt: new Date().toISOString(),
      status: "running",
      version: 1,
      workspace: workspace.name,
    };

    await store.write(session);
    await expect(store.read()).resolves.toStrictEqual(session);
    await store.remove("different");
    await expect(store.read()).resolves.toStrictEqual(session);
    await expect(acquire(store)).rejects.toThrow("already running");
    await store.remove("one");
    await expect(store.read()).resolves.toBeUndefined();
  });

  // Windows ignores POSIX modes; the per-user state directory protects the file there.
  it.skipIf(process.platform === "win32")(
    "writes session state readable only by its owner",
    async () => {
      const workspace = await Effect.runPromise(
        Workspaces.resolve("project", await createGitRepo()),
      );
      const store = new Store(workspace, await createTempDir());
      const owner = await Identity.get(process.pid);

      await store.write({
        env: {},
        id: "one",
        ownerStartToken: owner.startToken,
        pid: process.pid,
        processes: [],
        root: workspace.root,
        startedAt: new Date().toISOString(),
        status: "running",
        version: 1,
        workspace: workspace.name,
      });

      const stats = await stat(store.file);
      expect(stats.mode % 0o1000).toBe(0o600);
    },
  );

  it("reports session files from an incompatible version instead of field errors", async () => {
    const workspace = await Effect.runPromise(Workspaces.resolve("project", await createGitRepo()));
    const store = new Store(workspace, await createTempDir());
    await store.prepare();
    await writeFile(
      store.file,
      JSON.stringify({ endpoints: {}, root: workspace.root, version: 0 }),
    );

    await expect(store.read()).rejects.toThrow("incompatible Localtree version");
  });

  it("uses the root for lock identity even when the configured project name changes", async () => {
    const root = await createGitRepo();
    const state = await createTempDir();
    const a = new Store(await Effect.runPromise(Workspaces.resolve("first", root)), state);
    const b = new Store(await Effect.runPromise(Workspaces.resolve("second", root)), state);
    const release = await acquire(a);

    try {
      // The simultaneous-start test exercises the full retry window. Check the live lock directly here.
      expect((await stat(`${b.lockTarget}.lock`)).isDirectory()).toBe(true);
    } finally {
      await release();
    }

    const releaseSecond = await acquire(b);
    await releaseSecond();
  }, 10_000);
});
