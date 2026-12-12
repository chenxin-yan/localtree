import assert from "node:assert/strict";

import { describe, expect, it } from "vite-plus/test";

import { Identity } from "@localtree/support/process/identity";
import { errno } from "@localtree/support/utils/error";
import { ageLock } from "@tests/helpers";
import { createFixture, launch, stopOwner, waitUntil } from "@tests/lifecycle/fixture";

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
      await expect(stopOwner(f.store, next)).resolves.toMatchObject({ code: 143 });
    },
    25_000,
  );
});
