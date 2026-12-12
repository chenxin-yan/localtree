import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { describe, expect, it } from "vite-plus/test";

import { Identity } from "@localtree/support/process/identity";
import { errno } from "@localtree/support/utils/error";
import { ageLock } from "@tests/helpers";
import { createFixture, launch, waitUntil } from "@tests/lifecycle/fixture";

describe("lifecycle", () => {
  it.each([false, true])(
    "recovers a killed owner and reaps its tree with a missing leader: %s",
    async (hasMissingLeader) => {
      const f = await createFixture();
      const owner = launch(f.root, f.env, ["start"]);
      await waitUntil(async () => {
        const s = await f.store.read();

        return s?.status === "running" && s.processes.length > 0;
      }, owner.output);
      const old = await f.store.read();
      assert.ok(old);
      await waitUntil(async () => {
        try {
          const response = await fetch(`http://127.0.0.1:${f.env.WEB_PORT}`);

          return response.ok;
        } catch {
          return false;
        }
      });
      owner.child.kill("SIGKILL");
      await owner.done;
      await ageLock(f.store.lockTarget);

      if (hasMissingLeader) {
        const [tracked] = old.processes;
        assert.ok(tracked);
        const leader = tracked.pid;

        try {
          process.kill(leader, "SIGKILL");
        } catch (error) {
          // On Windows, the owner's job object already ended its direct children.
          if (!errno(error, "ESRCH")) {
            throw error;
          }
        }

        await waitUntil(async () => {
          const identity = await Identity.get(leader);

          return !(identity.startToken ?? "");
        });
      }

      const stopped = await launch(f.root, f.env, ["stop"]).done;
      expect({
        code: stopped.code,
        session: await f.store.read(),
      }).toStrictEqual({ code: 0, session: undefined });
      await expect(fetch(`http://127.0.0.1:${f.env.WEB_PORT}`)).rejects.toThrow("fetch failed");
      const next = launch(f.root, f.env, ["start"]);
      await waitUntil(async () => {
        const session = await f.store.read();

        return session?.status === "running";
      }, next.output);
      await launch(f.root, f.env, ["stop"]).done;
      await next.done;
    },
    25_000,
  );

  it("blocks restart until a failed shutdown can complete", async () => {
    const shutdown = "node shutdown.cjs";
    const f = await createFixture({ hooks: { shutdown }, run: "exit 0" });
    await writeFile(
      path.join(f.root, "shutdown.cjs"),
      `
const { appendFileSync, existsSync } = require("node:fs");
appendFileSync("attempts", "shutdown\\n");
process.exitCode = existsSync("allow-shutdown") ? 0 : 1;
`,
    );
    const started = await launch(f.root, f.env, ["start"]).done;
    const pending = await f.store.read();
    assert.ok(pending);
    expect({
      code: started.code,
      shutdown: pending.shutdown,
    }).toStrictEqual({ code: 1, shutdown });
    const next = await launch(f.root, f.env, ["start"]).done;
    expect(next.code).toBe(1);
    expect(next.output).toContain("Stale session cleanup failed");
    const session2 = await f.store.read();
    expect(session2?.id).toBe(pending.id);
    await writeFile(path.join(f.root, "allow-shutdown"), "");
    const stopped = await launch(f.root, f.env, ["stop"]).done;
    expect({ code: stopped.code, session: await f.store.read() }).toStrictEqual({
      code: 0,
      session: undefined,
    });
    const contents = await readFile(path.join(f.root, "attempts"), "utf8");
    expect(contents.trim().split("\n")).toHaveLength(3);
  }, 20_000);

  it("journals and reaps a shutdown hook after its recovery owner is killed", async () => {
    const f = await createFixture({
      hooks: { shutdown: "node shutdown.cjs" },
    });

    await writeFile(
      path.join(f.root, "shutdown.cjs"),
      `
const { existsSync, writeFileSync, readFileSync } = require("node:fs");
if (!existsSync("shutdown-pid")) {
  writeFileSync("shutdown-pid", String(process.pid));
  setInterval(() => {}, 1000);
} else {
  const pid = Number(readFileSync("shutdown-pid", "utf8"));
  try {
    process.kill(pid, 0);
    process.stderr.write("previous shutdown still alive");
    process.exitCode = 1;
  } catch {
    writeFileSync("shutdown-complete", "done");
  }
}
`,
    );
    const owner = launch(f.root, f.env, ["start"]);
    await waitUntil(async () => {
      const session = await f.store.read();

      return session?.status === "running" && session.processes.length > 0;
    }, owner.output);
    owner.child.kill("SIGKILL");
    await owner.done;
    await ageLock(f.store.lockTarget);
    const recovery = launch(f.root, f.env, ["stop"]);
    await waitUntil(async () => {
      const session = await f.store.read();

      if (session?.status !== "stopping" || !session.processes.length) {
        return false;
      }

      try {
        await readFile(path.join(f.root, "shutdown-pid"));

        return true;
      } catch {
        return false;
      }
    }, recovery.output);
    const session2 = await f.store.read();
    expect(session2?.pid).toBe(recovery.child.pid);
    recovery.child.kill("SIGKILL");
    await recovery.done;
    await ageLock(f.store.lockTarget);
    const stopped = await launch(f.root, f.env, ["stop"]).done;
    expect(stopped).toMatchObject({ code: 0 });
    await expect(readFile(path.join(f.root, "shutdown-complete"), "utf8")).resolves.toBe("done");
    await expect(f.store.read()).resolves.toBeUndefined();
  }, 30_000);
});
