import assert from "node:assert/strict";
import { readFile, realpath, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { execa } from "execa";
import { describe, expect, it } from "vite-plus/test";

import { Store } from "@localtree/core/session/store";
import { createTempDir, writeConfig } from "@tests/helpers";
import { createFixture, launch, waitUntil } from "@tests/lifecycle/fixture";
import { inspectStatus } from "@tests/lifecycle/status";

describe("lifecycle", () => {
  it("lists, prunes and stops sessions across worktrees from outside Git", async () => {
    const f = await createFixture({
      env: { API_TOKEN: "private-value" },
      hooks: { shutdown: "node hook.cjs shutdown" },
      run: undefined,
      services: { worker: { proxy: false, run: 'node -e "setInterval(() => {}, 1000)"' } },
    });
    await execa("git", ["-C", f.root, "add", "."]);
    await execa("git", [
      "-C",
      f.root,
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.test",
      "commit",
      "-qm",
      "config",
    ]);
    const linked = path.join(await createTempDir(), "feature");
    await execa("git", ["-C", f.root, "worktree", "add", "-qb", "feature", linked]);
    const otherStore = new Store({ root: await realpath(linked) }, f.state);
    const main = launch(f.root, f.env, ["start"]);
    const other = launch(linked, f.env, ["start"]);
    await waitUntil(
      async () => {
        const session = await f.store.read();
        const resolved = await otherStore.read();

        return session?.status === "running" && resolved?.status === "running";
      },
      () => main.output() + other.output(),
    );
    const a = await f.store.read();
    assert.ok(a);
    const b = await otherStore.read();
    assert.ok(b);
    expect(a.workspace).not.toBe(b.workspace);
    expect(a.env.COMPOSE_PROJECT_NAME).not.toBe(b.env.COMPOSE_PROJECT_NAME);

    // A live process has reused the dead owner's PID.
    const stale = new Store({ root: await realpath(await createTempDir()) }, f.state);
    await stale.write({
      ...a,
      id: "old-session",
      ownerStartToken: "previous-process",
      processes: [],
      profile: "preview",
      root: stale.workspace.root,
      shutdown: `node -e "require('node:fs').writeFileSync('cleaned', 'done')"`,
      workspace: "retired",
    });
    const listed = await launch(f.bin, f.env, ["list"]).done;
    expect(listed.code, listed.output).toBe(0);
    for (const value of [a.root, b.root, b.workspace, "running", "retired", "preview", "stale"]) {
      expect(listed.output).toContain(value);
    }
    expect(listed.output).not.toContain("private-value");
    await expect(stale.read()).resolves.toMatchObject({ id: "old-session" });

    const pruned = await launch(f.bin, f.env, ["prune"]).done;
    expect(pruned.code, pruned.output).toBe(0);
    await expect(readFile(path.join(stale.workspace.root, "cleaned"), "utf8")).resolves.toBe(
      "done",
    );
    await expect(stale.read()).resolves.toBeUndefined();
    await expect(f.store.active()).resolves.toMatchObject({ id: a.id });
    await expect(otherStore.active()).resolves.toMatchObject({ id: b.id });

    const stopped = await launch(f.bin, f.env, ["stop", "--all"]).done;
    expect(stopped.code, stopped.output).toBe(0);
    await Promise.all([main.done, other.done]);
    for (const store of [f.store, otherStore]) {
      await expect(store.read()).resolves.toBeUndefined();
      const hooks = await readFile(path.join(store.workspace.root, "hooks.jsonl"), "utf8");
      expect(hooks.match(/shutdown/gu)).toHaveLength(1);
    }
  }, 45_000);

  it("prunes recoverable sessions while retaining failed and misplaced journals", async () => {
    const f = await createFixture({
      run: "exit 0",
      hooks: { shutdown: "node hook.cjs shutdown && exit 7" },
    });
    const failed = await launch(f.root, f.env, ["start"]).done;
    expect(failed.code, failed.output).toBe(1);
    const pending = await f.store.read();
    assert.ok(pending?.shutdown);
    const stopped = await launch(f.bin, f.env, ["stop", "--all"]).done;
    expect(stopped.code, stopped.output).toBe(0);
    await expect(f.store.read()).resolves.toStrictEqual(pending);
    const empty = new Store({ root: await realpath(await createTempDir()) }, f.state);
    await empty.write({ ...pending, id: "empty", root: empty.workspace.root, shutdown: undefined });

    // A copied journal must never trigger a second shutdown in the original worktree.
    const misplaced = new Store({ root: await realpath(await createTempDir()) }, f.state);
    await misplaced.write(pending);
    const copy = await readFile(misplaced.file, "utf8");
    const corrupt = new Store({ root: await realpath(await createTempDir()) }, f.state);
    await corrupt.prepare();
    const broken = '{"env":{"TOKEN":"private-value"}}!';
    await writeFile(corrupt.file, broken);

    const listed = await launch(f.bin, f.env, ["list"]).done;
    expect(listed.code, listed.output).toBe(1);
    expect(listed.output).toContain(pending.root);
    expect(listed.output).not.toContain("private-value");
    const result = await launch(f.bin, f.env, ["prune"]).done;
    expect(result.code, result.output).toBe(1);
    expect(result.output).not.toContain("private-value");
    await expect(empty.read()).resolves.toBeUndefined();
    await expect(f.store.read()).resolves.toMatchObject({
      id: pending.id,
      shutdown: pending.shutdown,
    });
    const hooks = await readFile(path.join(f.root, "hooks.jsonl"), "utf8");
    expect(hooks.match(/shutdown/gu)).toHaveLength(2);
    await expect(readFile(misplaced.file, "utf8")).resolves.toBe(copy);
    await expect(readFile(corrupt.file, "utf8")).resolves.toBe(broken);
  }, 20_000);

  it.each(["invalid", "missing"])(
    "manages the active session when startup configuration is %s",
    async (configuration) => {
      const f = await createFixture();
      const owner = launch(f.root, f.env, ["start"]);
      await waitUntil(async () => {
        const session = await f.store.read();

        return session?.status === "running";
      }, owner.output);
      await (configuration === "missing"
        ? rm(path.join(f.root, "package.json"))
        : writeConfig(f.root, { name: "changed", run: { invalid: true } }));
      const info = await inspectStatus(f.root, f.env);
      expect(info.code, info.output).toBe(0);
      expect(info.fields).toMatchObject({ Workspace: "project", Status: "running" });

      const executed = await launch(f.root, f.env, [
        "exec",
        "node",
        "-p",
        "process.env.WORKSPACE_NAME",
      ]).done;

      expect({
        code: executed.code,
        output: executed.output.trim(),
      }).toStrictEqual({ code: 0, output: "project" });
      const stopped = await launch(f.root, f.env, ["stop"]).done;
      await owner.done;
      expect({
        code: stopped.code,
        session: await f.store.read(),
      }).toStrictEqual({ code: 0, session: undefined });
      const stoppedStatus = await inspectStatus(f.root, f.env);
      expect(stoppedStatus.code).toBe(0);
      expect(stoppedStatus.output).toContain("No active session");
    },
    20_000,
  );
});
