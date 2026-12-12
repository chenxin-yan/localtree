import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { Schema } from "effect";
import { execa } from "execa";
import { describe, expect, it } from "vite-plus/test";

import { Identity } from "@localtree/support/process/identity";
import { Shutdown, fixture, setup } from "@tests/api/fixture";
import { CliArgs, ageLock } from "@tests/helpers";

describe("programmatic lifecycle", () => {
  it.skipIf(process.platform !== "linux").each([false, true])(
    "rejects pending work and recovers concurrent commands after owner death (retry: %s)",
    async (needsRetry) => {
      const f = await fixture(
        `
const { existsSync, writeFileSync } = await import("node:fs");
const { setTimeout: delay } = await import("node:timers/promises");
const session = await localtree.start();
const results = Promise.allSettled([
  session.exited,
  session.exec([process.execPath, "command.cjs", "first"]),
  session.exec([process.execPath, "command.cjs", "second"]),
]);
while (!existsSync("first.pid") || !existsSync("second.pid")) await delay(10);
await session.exec([process.execPath, "-e", ""]);
writeFileSync("ready", "");
console.log(JSON.stringify((await results).map(result => ({
  status: result.status, message: result.reason?.message,
}))));
`,
        Shutdown,
      );

      await writeFile(
        path.join(f.root, "command.cjs"),
        `
require("node:fs").writeFileSync(process.argv[2] + ".pid", String(process.pid));
setInterval(() => {}, 1000);
`,
      );
      const { store } = f;
      const execution = f.execute();
      const completion = Promise.allSettled([execution]);
      const commands: Array<Identity> = [];
      let owner: Identity | undefined;
      let main: Identity | undefined;

      const stop = async () =>
        await execa(process.execPath, [...CliArgs, "stop"], {
          cwd: f.root,
          env: f.env,
          reject: false,
          timeout: 15_000,
        });

      try {
        await expect
          .poll(async () => await readFile(path.join(f.root, "ready"), "utf8"), {
            timeout: 10_000,
          })
          .toBe("");
        const state = await store.read();

        if (!state) {
          throw new Error("Missing session state");
        }

        owner = { pid: state.pid, startToken: state.ownerStartToken };
        commands.push(
          ...(await Promise.all(
            ["first", "second"].map(async (name) => {
              const pid = Number(await readFile(path.join(f.root, `${name}.pid`), "utf8"));

              return await Identity.get(pid);
            }),
          )),
        );
        main = state.processes.find(
          (tracked) => !commands.some((command) => command.pid === tracked.pid),
        );
        const [first] = commands;

        if (!first) {
          throw new Error("Missing command identity");
        }

        process.kill(owner.pid, "SIGKILL");
        const output = await execution;
        await ageLock(store.lockTarget);

        const results = Schema.decodeUnknownSync(
          Schema.Array(Schema.Struct({ message: Schema.String, status: Schema.String })),
        )(JSON.parse(output.stdout));

        expect(results).toHaveLength(3);

        for (const result of results) {
          expect(result.status).toBe("rejected");
          expect(result.message).toContain("Session owner exited unexpectedly");
        }

        if (needsRetry) {
          await store.write({
            ...state,
            processes: state.processes.map((tracked) =>
              tracked.pid === first.pid ? { pid: tracked.pid } : tracked,
            ),
          });
          const failed = await stop();
          const retained = await store.read();

          expect(failed.exitCode, failed.stderr).toBe(1);
          if (!retained) {
            throw new Error("Recovery state was removed after failed cleanup");
          }
          expect(retained.processes).toStrictEqual([{ pid: first.pid }]);
          await expect(readFile(path.join(f.root, "stopped"))).rejects.toMatchObject({
            code: "ENOENT",
          });

          await store.write({ ...retained, processes: [first] });
        }

        const stopped = await stop();
        expect(stopped.exitCode).toBe(0);
        await Promise.all(
          commands.map(async (command) => {
            await expect(Identity.matches(command)).resolves.toBeFalsy();
          }),
        );
        await expect(store.read()).resolves.toBeUndefined();
        await expect(readFile(path.join(f.root, "stopped"), "utf8")).resolves.toBe("done\n");
      } finally {
        if (owner && (await Identity.matches(owner))) {
          process.kill(owner.pid, "SIGKILL");
        }

        await Promise.all(
          commands.map(async (command) => {
            await Identity.stop(command);
          }),
        );

        if (main) {
          await Identity.stop(main);
        }

        execution.kill("SIGKILL");
        await completion;
      }
    },
    30_000,
  );

  it("allows external localtree stop without terminating the embedding process", async () => {
    const f = await fixture(`
const session = await localtree.start();
const { execFile } = await import("node:child_process");
const { promisify } = await import("node:util");
await promisify(execFile)(process.execPath, ${JSON.stringify([...CliArgs, "stop"])});
const result = await session.exited;
console.log(JSON.stringify({ code: result.code, survived: true }));
`);

    const output = await f.execute();
    expect(JSON.parse(output.stdout)).toStrictEqual({
      code: 143,
      survived: true,
    });
  }, 25_000);

  it("rejects startup and rolls back when bootstrap fails", async () => {
    const { root, project } = await setup({
      hooks: { bootstrap: "exit 8", shutdown: "node shutdown.cjs" },
    });
    await expect(project.start()).rejects.toThrow("Bootstrap hook exited 8");
    await expect(readFile(path.join(root, "stopped"), "utf8")).resolves.toBe("done\n");
  }, 25_000);

  it("rejects exited when shutdown fails rather than reporting successful completion", async () => {
    const { project } = await setup({ hooks: { shutdown: "exit 4" } });
    const session = await project.start("exit 0");
    await expect(session.exited).rejects.toThrow("Cleanup failed");
  }, 25_000);

  it("preserves stale cleanup details when a silent programmatic restart fails", async () => {
    const f = await fixture(
      `
try { await localtree.run(); }
catch (error) {
  console.log(JSON.stringify({
    message: error.message,
    errors: error.errors?.map(failure => failure.message),
  }));
}
`,
      { hooks: { shutdown: "exit 4" }, run: "exit 0" },
    );

    await f.execute();
    const retried = await f.execute();
    const expectedMessage: unknown = expect.stringContaining("Stale session cleanup failed");
    expect(JSON.parse(retried.stdout)).toMatchObject({
      errors: ["Shutdown hook exited 4"],
      message: expectedMessage,
    });
    const state = await f.store.read();
    expect(state?.shutdown).toBe("exit 4");
  }, 25_000);

  it("cleans up when the embedding process exits without calling stop", async () => {
    const f = await fixture(
      `
await localtree.start();
process.exit(0);
`,
      Shutdown,
    );

    await f.execute();
    await expect
      .poll(async () => await readFile(path.join(f.root, "stopped"), "utf8"), {
        timeout: 10_000,
      })
      .toBe("done\n");
    // The owner removes state and releases its lock after the shutdown hook.
    const { store } = f;
    await expect
      .poll(() => existsSync(store.file) || existsSync(`${store.lockTarget}.lock`), {
        timeout: 10_000,
      })
      .toBeFalsy();
  }, 25_000);
});
