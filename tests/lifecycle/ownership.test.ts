import assert from "node:assert/strict";
import { spawn } from "node:child_process";

import { describe, expect, it } from "vite-plus/test";

import {
  createFixture,
  launch,
  stopOwner,
  sleepCommand,
  track,
  waitUntil,
} from "@tests/lifecycle/fixture";

describe("lifecycle", () => {
  it("serializes two simultaneous starts before either has published a session", async () => {
    const f = await createFixture({
      hooks: { bootstrap: sleepCommand(1) },
    });

    const a = launch(f.root, f.env, ["start"]);
    const b = launch(f.root, f.env, ["start"]);
    await waitUntil(
      async () => {
        const session = await f.store.read();

        return session?.status === "running";
      },
      () => a.output() + b.output(),
    );
    const loser = await Promise.race([a.done, b.done]);
    expect(loser.code).toBe(1);
    expect(loser.output).toContain("already running");
    await expect(stopOwner(f.store, a, b)).resolves.toMatchObject({ code: 143 });
  }, 25_000);

  it.skipIf(process.platform !== "linux")(
    "never signals a live process whose PID belongs to a stale owner record",
    async () => {
      const f = await createFixture();

      const unrelated = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
        stdio: "ignore",
      });

      track(unrelated);
      assert.ok(unrelated.pid !== undefined && unrelated.pid !== 0);
      await f.store.write({
        env: {},
        id: "stale-owner",
        ownerStartToken: "not-the-process-start-time",
        pid: unrelated.pid,
        processes: [],
        root: f.root,
        startedAt: new Date().toISOString(),
        status: "running",
        version: 1,
        workspace: "project",
      });
      const checked = await launch(f.root, f.env, ["doctor"]).done;
      expect(checked.code).toBe(1);
      expect(checked.output).toContain("localtree stop");
      await expect(f.store.read()).resolves.toMatchObject({ id: "stale-owner" });
      const result = await launch(f.root, f.env, ["stop"]).done;
      expect(result.code, result.output).toBe(0);
      expect(unrelated.exitCode).toBeNull();
      expect(unrelated.signalCode).toBeNull();
      await expect(f.store.read()).resolves.toBeUndefined();
    },
  );
});
