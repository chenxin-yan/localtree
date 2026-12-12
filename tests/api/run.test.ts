import { readFile } from "node:fs/promises";
import path from "node:path";

import { Cause, Effect } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { EffectApi, Shutdown, fixture, setup } from "@tests/api/fixture";

describe("programmatic lifecycle", () => {
  it("finishes teardown when an Effect using a session is interrupted", async () => {
    const { root, store } = await setup(Shutdown);
    const program = new EffectApi.Localtree(root).withSession((session) =>
      Effect.gen(function* () {
        yield* Effect.promise(() =>
          session.exec([process.execPath, "-e", 'require("node:fs").writeFileSync("ran","yes")']),
        );
        return yield* Effect.interrupt;
      }),
    );
    const exit = await Effect.runPromiseExit(program);
    expect(exit._tag === "Failure" && Cause.hasInterrupts(exit.cause)).toBe(true);
    await expect(readFile(path.join(root, "ran"), "utf8")).resolves.toBe("yes");
    await expect(readFile(path.join(root, "stopped"), "utf8")).resolves.toBe("done\n");
    await expect(store.read()).resolves.toBeUndefined();
  }, 25_000);

  it("returns callback values only after cleanup and supports command overrides", async () => {
    const { root, project } = await setup({ ...Shutdown, run: "exit 99" });
    const result = await project.run("node server.cjs", async (session) => {
      const output = await session.exec([process.execPath, "-p", "'callback'"]);
      return output.stdout.trim();
    });
    expect(result).toBe("callback");
    await expect(readFile(path.join(root, "stopped"), "utf8")).resolves.toBe("done\n");
  }, 25_000);

  it("cleans up after callback failure while preserving the original error", async () => {
    const { root, project } = await setup(Shutdown);
    const failure = new Error("callback failed");
    await expect(
      project.run(() => {
        throw failure;
      }),
    ).rejects.toBe(failure);
    await expect(readFile(path.join(root, "stopped"), "utf8")).resolves.toBe("done\n");
  }, 25_000);

  it("waits for natural exit and cleanup without a callback", async () => {
    const { root, project } = await setup(Shutdown);
    await expect(project.run("exit 7")).resolves.toEqual({ code: 7 });
    await expect(readFile(path.join(root, "stopped"), "utf8")).resolves.toBe("done\n");
  }, 25_000);

  it("preserves both callback and cleanup errors", async () => {
    const { project } = await setup({ hooks: { shutdown: "exit 4" } });
    const failure = new Error("callback failed");
    await expect(
      project.run(() => {
        throw failure;
      }),
    ).rejects.toMatchObject({
      errors: [
        failure,
        {
          message: expect.stringContaining("Shutdown hook exited 4"),
          errors: [{ message: "Shutdown hook exited 4" }],
        },
      ],
    });
  }, 25_000);

  it("starts sessions from inline ESM scripts without inheriting entrypoint flags", async () => {
    const f = await fixture(`console.log((await localtree.run("exit 7")).code);`);
    const output = await f.execute(true);
    expect(output.stdout).toBe("7");
  }, 25_000);
});
