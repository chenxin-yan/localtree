import { existsSync } from "node:fs";
import { readFile, realpath, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { Cause, Effect, Schema } from "effect";
import { execa } from "execa";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import type { Localtree } from "@localtree/core";
import type { Localtree as EffectLocaltree } from "@localtree/core/effect";
import { Store } from "@localtree/core/session/store";
import { Identity } from "@localtree/support/process/identity";
import {
  Cli,
  CliArgs,
  LoaderArgs,
  ageLock,
  createGitRepo,
  createTempDir,
  writeConfig,
} from "@tests/helpers";

const Entry = Cli.endsWith(".ts")
  ? new URL("../packages/core/src/index.ts", import.meta.url).href
  : import.meta.resolve("localtree");
const EffectEntry = Cli.endsWith(".ts")
  ? new URL("../packages/core/src/effect.ts", import.meta.url).href
  : import.meta.resolve("localtree/effect");

// Exercise the same public entry points as a caller, including the built worker in CI.
const Api: { Localtree: typeof Localtree } = await import(/* @vite-ignore */ Entry);
const EffectApi: { Localtree: typeof EffectLocaltree } = await import(
  /* @vite-ignore */ EffectEntry
);

// A stopped command reports SIGTERM's conventional code; Windows ends it with taskkill, which exits 1.
const TerminatedCode = process.platform === "win32" ? 1 : 143;

const Shutdown = { hooks: { shutdown: "node shutdown.cjs" } };

async function workspace(config = {}) {
  const root = await realpath(await createGitRepo());
  const state = await createTempDir();
  await writeConfig(root, {
    name: "project",
    run: "node server.cjs",
    ...config,
  });
  await writeFile(path.join(root, "server.cjs"), "setInterval(() => {}, 1000)");
  await writeFile(
    path.join(root, "shutdown.cjs"),
    String.raw`require("node:fs").appendFileSync("stopped", "done\n")`,
  );
  const store = new Store({ root }, state);
  return { root, state, store };
}

async function setup(config = {}) {
  const { root, state, store } = await workspace(config);
  vi.stubEnv("LOCALTREE_STATE_DIR", state);
  const project = new Api.Localtree(root);
  return { root, project, store };
}

// Separate hosts are needed for caller exit, entry flags and tests that terminate processes.
async function fixture(body: string, config = {}) {
  const { root, state, store } = await workspace(config);
  const script = path.join(root, "script.mjs");
  await writeFile(script, `import { localtree } from ${JSON.stringify(Entry)};\n${body}`);
  const env = {
    LOCALTREE_STATE_DIR: state,
    SESSION_FILE: store.file,
    TSX_TSCONFIG_PATH: path.resolve("tsconfig.json"),
  };

  return {
    env,
    execute: (isInline = false) =>
      execa(
        process.execPath,
        [
          ...LoaderArgs,
          ...(isInline
            ? [
                "--input-type=module",
                "--eval",
                `await import(${JSON.stringify(pathToFileURL(script).href)})`,
              ]
            : [script]),
        ],
        {
          cwd: root,
          env,
          timeout: 20_000,
        },
      ),
    root,
    store,
  };
}

describe("programmatic lifecycle", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("keeps a scoped session's selected profile when the builder is reused", async () => {
    const { root } = await setup({
      env: { MODE: "dev" },
      profiles: { preview: { env: { MODE: "production" } } },
    });
    const project = new EffectApi.Localtree(root).profile("preview");
    const program = project.withSession((session) =>
      Effect.succeed([session.profile, session.env.MODE]),
    );
    project.profile();
    expect(await Effect.runPromise(program)).toEqual(["preview", "production"]);
    expect(await project.run((session) => [session.profile, session.env.MODE])).toEqual([
      undefined,
      "dev",
    ]);
  }, 25_000);

  it("starts the requested profile in the owner process and rejects missing profiles", async () => {
    const { project } = await setup();
    project.profiles({ prod: { env: { MODE: "production" } } }).profile("prod");
    const session = await project.start();
    try {
      expect(session.profile).toBe("prod");
      const result = await session.exec([process.execPath, "-p", "process.env.MODE"]);
      expect(result.stdout.trim()).toBe("production");
    } finally {
      await session.stop();
    }
    project.profiles({ prod: { run: "exit 2" } });
    await expect(project.run("exit 7")).resolves.toEqual({ code: 7 });
    await expect(project.run()).resolves.toEqual({ code: 2 });
    await expect(project.profile("unknown").start("exit 0")).rejects.toMatchObject({
      name: "ConfigError",
    });
  }, 25_000);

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

  it.each([
    { command: ["does-not-exist-localtree-test"], error: "Unable to execute" },
    {
      command: [process.execPath, "-e", 'process.stdout.write("€".repeat(400000))'],
      error: "1 MiB",
    },
  ])(
    "rejects worker command failures and allows another execution: $error",
    async ({ command, error }) => {
      const { project } = await setup();
      await project.run(async (session) => {
        await expect(session.exec(command)).rejects.toThrow(error);
        await expect(session.exec([process.execPath, "-p", "42"])).resolves.toStrictEqual({
          code: 0,
          stderr: "",
          stdout: "42\n",
        });
      });
    },
    25_000,
  );

  it.skipIf(process.platform === "win32").each(["stop", "exit"])(
    "waits for command termination before shutdown hooks on %s",
    async (ending) => {
      const f = await fixture(
        `
const { existsSync, writeFileSync } = await import("node:fs");
const { setTimeout: delay } = await import("node:timers/promises");
const session = await localtree.start();
const task = session.exec([process.execPath, "command.cjs"]);
while (!existsSync("command.ready")) await delay(10);
if (${JSON.stringify(ending)} === "stop") await session.stop();
else { writeFileSync("exit", ""); await session.exited; }
console.log(JSON.stringify(await task));
`,
        Shutdown,
      );

      await writeFile(
        path.join(f.root, "command.cjs"),
        `
const fs = require("node:fs");
process.once("SIGTERM", () => setTimeout(() => {
  fs.writeFileSync("command.stopped", "done");
  process.exit(0);
}, 250));
fs.writeFileSync("command.ready", "");
setInterval(() => {}, 1000);
`,
      );
      await writeFile(
        path.join(f.root, "server.cjs"),
        `
setInterval(() => { if (require("node:fs").existsSync("exit")) process.exit(0); }, 10);
`,
      );
      await writeFile(
        path.join(f.root, "shutdown.cjs"),
        `
const fs = require("node:fs");
if (fs.readFileSync("command.stopped", "utf8") !== "done") process.exit(9);
fs.writeFileSync("stopped", "after command");
`,
      );
      const result = await f.execute();
      expect(
        Schema.decodeUnknownSync(Schema.Struct({ code: Schema.Number }))(JSON.parse(result.stdout))
          .code,
      ).toBe(0);
      await expect(readFile(path.join(f.root, "stopped"), "utf8")).resolves.toBe("after command");
    },
    25_000,
  );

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

  it("extends detected config and preserves literal values across exec calls", async () => {
    const { root, project } = await setup({ ...Shutdown, env: { BASE: "inherited", KEEP: "old" } });
    project.env({ PORT: "4100", COPY: "literal-${port()}", KEEP: "override" });
    const session = await project.start();
    try {
      expect(session.workspace.name).toBe("project");
      const first = await session.exec([
        process.execPath,
        "-e",
        "console.log(JSON.stringify({port:process.env.PORT,copy:process.env.COPY,keep:process.env.KEEP,base:process.env.BASE}))",
      ]);
      expect(JSON.parse(first.stdout)).toEqual({
        base: "inherited",
        keep: "override",
        port: "4100",
        copy: "literal-${port()}",
      });
      const second = await session.exec([process.execPath, "-p", "process.env.PORT"]);
      expect(second.stdout.trim()).toBe("4100");
    } finally {
      await session.stop();
      await session.stop();
    }
    await expect(readFile(path.join(root, "stopped"), "utf8")).resolves.toBe("done\n");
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

  it("stops in-flight exec commands and refuses execution after shutdown", async () => {
    const f = await fixture(`
const session = await localtree.start();
const task = session.exec([process.execPath, "-e", "setInterval(() => {}, 1000)"]);
await session.exec([process.execPath, "-p", "'synchronized'"]);
await session.stop();
const result = await task;
try { await session.exec([process.execPath, "-e", 'require("node:fs").writeFileSync("unexpected", "spawned")']); }
catch(error) { console.log(JSON.stringify({ code: result.code, error: error.message })); }
`);

    const output = await f.execute();
    expect(JSON.parse(output.stdout)).toStrictEqual({
      code: TerminatedCode,
      error: "The session has stopped",
    });
    await expect(readFile(path.join(f.root, "unexpected"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  }, 25_000);

  it("keeps concurrent command records when another command completes", async () => {
    const f = await fixture(`
const { existsSync } = await import("node:fs");
const { setTimeout: delay } = await import("node:timers/promises");
const session = await localtree.start();
const tasks = ["first", "second"].map(name => session.exec([
  process.execPath, "-e",
  'require("node:fs").writeFileSync(process.argv[1], String(process.pid)); setInterval(() => {}, 1000)', name,
]));
const completed = Promise.all(tasks);
try {
  while (!existsSync("first") || !existsSync("second")) await delay(10);
  await session.exec([process.execPath, "-e", ""]);
  const state = JSON.parse(await (await import("node:fs/promises")).readFile(process.env.SESSION_FILE, "utf8"));
  const fs = await import("node:fs/promises");
  const pids = await Promise.all(["first", "second"].map(async name => Number(await fs.readFile(name, "utf8"))));
  const tracked = pids.filter(pid => state.processes.some(entry => entry.pid === pid));
  await session.stop();
  console.log(JSON.stringify({ tracked, results: (await completed).map(result => result.code) }));
} finally { await session.stop(); }
`);

    const output = await f.execute();

    const result = Schema.decodeUnknownSync(
      Schema.Struct({ results: Schema.Array(Schema.Number), tracked: Schema.Array(Schema.Number) }),
    )(JSON.parse(output.stdout));

    expect(result.tracked).toHaveLength(2);
    expect(new Set(result.tracked).size).toBe(2);
    expect(result.results).toStrictEqual([TerminatedCode, TerminatedCode]);
    await expect(f.store.read()).resolves.toBeUndefined();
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

  it("builds independent instances without a config file and keeps overrides invocation-local", async () => {
    const { root, project } = await setup();
    await rm(path.join(root, "package.json"));
    const first = project.name("first").extend({ run: "exit 3" });
    await expect(first.run("exit 7")).resolves.toEqual({ code: 7 });
    await expect(first.run()).resolves.toEqual({ code: 3 });
    await expect(new Api.Localtree(root).name("second").run("exit 5")).resolves.toEqual({
      code: 5,
    });
  }, 25_000);

  it("starts sessions from inline ESM scripts without inheriting entrypoint flags", async () => {
    const f = await fixture(`console.log((await localtree.run("exit 7")).code);`);
    const output = await f.execute(true);
    expect(output.stdout).toBe("7");
  }, 25_000);
});
