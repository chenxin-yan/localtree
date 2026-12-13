import assert from "node:assert/strict";
import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { Effect, Schema } from "effect";
import { describe, expect, it, vi } from "vite-plus/test";

import { start } from "@localtree/core/actions";
import { Silent, Terminal } from "@localtree/support/ui";
import { Hooks, createFixture, launch, sleepCommand, waitUntil } from "@tests/lifecycle/fixture";

// Console signals cannot be sent to another process on Windows; `child.kill` terminates it outright.
const hasSignals = process.platform !== "win32";

// Finite commands run the real action and child processes without a second CLI host.
async function runToExit({ root, env }: Awaited<ReturnType<typeof createFixture>>) {
  for (const [key, value] of Object.entries(env)) {
    if (process.env[key] !== value) {
      vi.stubEnv(key, value);
    }
  }
  const messages: Array<string> = [];
  const record = (message: string) => messages.push(message);
  const code = await Effect.runPromise(
    start(root).pipe(
      Effect.scoped,
      Effect.provideService(Terminal, {
        ...Silent,
        error: record,
        output: (...args) => ({ ...Silent.output(...args), write: record }),
      }),
    ),
  );
  return { code, output: messages.join("") };
}

describe("lifecycle", () => {
  it("stops the owner, removes state, and preserves hook environment", async () => {
    const f = await createFixture({ hooks: Hooks });
    const owner = launch(f.root, f.env, ["start"]);
    await waitUntil(async () => {
      const current = await f.store.read();

      return current?.status === "running";
    }, owner.output);
    const session = await f.store.read();
    assert.ok(session);
    const stopped = await launch(f.root, f.env, ["stop"]).done;
    const exited = await owner.done;
    expect(stopped.output.trim()).toBe("Stopped project.");
    expect(exited.output).not.toContain("node hook.cjs shutdown");
    expect({
      ownerCode: exited.code,
      session: await f.store.read(),
      stopCode: stopped.code,
    }).toStrictEqual({
      ownerCode: 143,
      session: undefined,
      stopCode: 0,
    });
    const contents = await readFile(path.join(f.root, "hooks.jsonl"), "utf8");
    const project: unknown = expect.stringMatching(/^containers-project-[a-f0-9]{8}$/u);
    expect(session.env).toStrictEqual({
      COMPOSE_PROJECT_NAME: project,
      PORTLESS_PREFIX: "project",
      WORKSPACE_NAME: "project",
    });

    const hooks = contents
      .trim()
      .split("\n")
      .map((line) =>
        Schema.decodeUnknownSync(Schema.Record(Schema.String, Schema.String))(JSON.parse(line)),
      );

    expect(hooks).toStrictEqual([
      {
        compose: project,
        port: f.env.WEB_PORT,
        stage: "bootstrap",
        workspace: "project",
      },
      {
        compose: project,
        port: f.env.WEB_PORT,
        stage: "shutdown",
        workspace: "project",
      },
    ]);
    const result = await launch(f.root, f.env, ["exec", "node", "-e", "process.exit(0)"]).done;
    expect(result.output).toContain("Run `localtree start` first");
  }, 25_000);

  it("returns the run exit code and executes cleanup on natural exit", async () => {
    const f = await createFixture({ hooks: { shutdown: Hooks.shutdown }, run: "exit 9" });
    const started = await runToExit(f);
    expect(started.code).toBe(9);
    await expect(f.store.read()).resolves.toBeUndefined();
    await expect(readFile(path.join(f.root, "hooks.jsonl"), "utf8")).resolves.toContain("shutdown");
  });

  it("runs a custom worker command without starting Portless", async () => {
    const fixture = await createFixture({
      env: {},
      run: "node worker.cjs",
    });
    await writeFile(path.join(fixture.root, "worker.cjs"), 'console.log("worker-output")');

    const result = await runToExit(fixture);
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("worker-output");
    await expect(fixture.store.read()).resolves.toBeUndefined();
  });

  it.each([
    { hook: "bootstrap", label: "Bootstrap" },
    { hook: "prepare", label: "Prepare" },
  ])("rolls back failed $hook without launching the application", async ({ hook, label }) => {
    const f = await createFixture({
      hooks: { [hook]: "exit 8", shutdown: "node hook.cjs shutdown" },
    });

    await writeFile(
      path.join(f.root, "run.cjs"),
      'require("node:fs").writeFileSync("launched", "")',
    );
    const result = await runToExit(f);
    expect(result.code).toBe(1);
    expect(result.output).toContain(`${label} hook exited 8`);
    expect(await readdir(f.root)).not.toContain("launched");
    await expect(f.store.read()).resolves.toBeUndefined();
    await expect(readFile(path.join(f.root, "hooks.jsonl"), "utf8")).resolves.toContain("shutdown");
  });

  it("localtree stop can cancel startup while bootstrap is still running", async () => {
    const f = await createFixture({
      hooks: {
        bootstrap: `node hook.cjs bootstrap && ${sleepCommand(60)}`,
        shutdown: "node hook.cjs shutdown",
      },
    });

    const owner = launch(f.root, f.env, ["start"]);
    await waitUntil(async () => {
      const session = await f.store.read();

      return session?.status === "starting" && (await readdir(f.root)).includes("hooks.jsonl");
    }, owner.output);
    const stopped = await launch(f.root, f.env, ["stop"]).done;
    expect(stopped.code).toBe(0);
    const exited = await owner.done;
    expect(exited.code).toBe(143);
    await expect(f.store.read()).resolves.toBeUndefined();
    await expect(readFile(path.join(f.root, "hooks.jsonl"), "utf8")).resolves.toContain("shutdown");
  }, 15_000);

  it.each([false, true])(
    "keeps shutdown warnings and shows hook output only with verbose=%s",
    async (verbose) => {
      const f = await createFixture({ hooks: { shutdown: "node shutdown.cjs" }, run: "exit 0" });
      await writeFile(
        path.join(f.root, "shutdown.cjs"),
        'console.log("closing connections");process.stderr.write("Warning: stale cache")',
      );
      const result = await launch(f.root, f.env, ["start", ...(verbose ? ["--verbose"] : [])]).done;
      expect(result.code).toBe(0);
      expect(result.output).toContain("Warning: stale cache");
      if (verbose) {
        expect(result.output).toContain("closing connections");
        expect(result.output).toContain("$ node shutdown.cjs");
      } else {
        expect(result.output).not.toMatch(/closing connections|node shutdown.cjs/u);
      }
    },
  );

  it.runIf(hasSignals)(
    "SIGINT stops the main process and executes shutdown",
    async () => {
      const f = await createFixture({ hooks: Hooks });
      const owner = launch(f.root, f.env, ["start"]);
      await waitUntil(async () => {
        const session = await f.store.read();

        return session?.status === "running";
      }, owner.output);
      owner.child.kill("SIGINT");
      const exited = await owner.done;
      expect(exited.code).toBe(130);
      expect(exited.output).not.toContain("node hook.cjs shutdown");
      await expect(readFile(path.join(f.root, "hooks.jsonl"), "utf8")).resolves.toContain(
        "shutdown",
      );
      await expect(f.store.read()).resolves.toBeUndefined();
    },
    15_000,
  );

  it.runIf(hasSignals).each([
    { code: 130, signal: "SIGINT" },
    { code: 143, signal: "SIGTERM" },
  ] as const)(
    "reports failed shutdown after $signal and preserves its exit code",
    async ({ signal, code }) => {
      const shutdown = "node shutdown.cjs";
      const f = await createFixture({ hooks: { shutdown } });
      await writeFile(
        path.join(f.root, "shutdown.cjs"),
        'console.error("Could not close database");process.exitCode=4',
      );
      const owner = launch(f.root, f.env, ["start"]);
      await waitUntil(async () => {
        const state = await f.store.read();

        return state?.status === "running";
      }, owner.output);
      owner.child.kill(signal);
      const exited = await owner.done;
      expect(exited.code).toBe(code);
      expect(exited.output).toContain("Shutdown hook exited 4");
      expect(exited.output).toContain("Could not close database");
      const state = await f.store.read();
      expect(state?.shutdown).toBe(shutdown);
    },
    15_000,
  );
});
