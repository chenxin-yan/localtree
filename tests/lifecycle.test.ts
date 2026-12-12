import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdir, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { setInterval } from "node:timers/promises";

import { Effect, Schema } from "effect";
import { execa } from "execa";
import getPort from "get-port";
import { describe, afterEach, expect, it } from "vite-plus/test";

import type { Config } from "@localtree/core/config/types";
import { Store } from "@localtree/core/session/store";
import { Workspaces } from "@localtree/core/workspace/resolve";
import { Identity } from "@localtree/support/process/identity";
import { errno } from "@localtree/support/utils/error";
import {
  CliArgs,
  ageLock,
  createGitRepo,
  createTempDir,
  prependPath,
  writeConfig,
  writeExecutable,
} from "@tests/helpers";

// Console signals cannot be sent to another process on Windows; `child.kill` terminates it outright.
const hasSignals = process.platform !== "win32";

/** A shell command that sleeps, in both sh and cmd.exe. */
function sleepCommand(seconds: number): string {
  return `node -e "setTimeout(() => {}, ${seconds * 1000})"`;
}

async function waitUntil(check: () => Promise<boolean>, diagnostic = () => "", timeout = 10_000) {
  if (await check()) {
    return;
  }

  for await (const deadline of setInterval(50, Date.now() + timeout)) {
    if (Date.now() >= deadline) {
      break;
    }

    if (await check()) {
      return;
    }
  }

  throw new Error(`Timed out: ${diagnostic()}`);
}

async function createFixture(extra: Partial<Config> = {}) {
  const root = await createGitRepo();
  const state = await createTempDir();
  const bin = path.join(await createTempDir(), "bin");
  await mkdir(bin);
  await writeExecutable(bin, "portless", "process.exit(1);\n");
  const port = await getPort();

  const env = {
    ...prependPath(process.env, bin),
    FROM_URL: `http://localhost:${port}`,
    LOCALTREE_STATE_DIR: state,
    PORTLESS: "1",
    MESSAGE: "hello",
    NO_COLOR: "1",
    TSX_TSCONFIG_PATH: path.resolve("tsconfig.json"),
    WEB_PORT: String(port),
    WEB_URL: `http://localhost:${port}`,
  };

  await writeFile(
    path.join(root, "hook.cjs"),
    `const { appendFileSync } = require("node:fs");
const entry = {
  stage: process.argv[2],
  workspace: process.env.WORKSPACE_NAME,
  compose: process.env.COMPOSE_PROJECT_NAME,
  port: process.env.WEB_PORT,
};
appendFileSync("hooks.jsonl", JSON.stringify(entry) + "\\n");`,
  );
  await writeFile(
    path.join(root, "run.cjs"),
    `const { createServer } = require("node:http");
createServer((_request, response) => response.end(process.env.MESSAGE))
  .listen(Number(process.env.WEB_PORT), "127.0.0.1");`,
  );
  await writeConfig(root, {
    hooks: {
      bootstrap: "node hook.cjs bootstrap",
      shutdown: "node hook.cjs shutdown",
    },
    name: "project",
    run: "node run.cjs",
    ...extra,
  });
  const store = new Store(await Effect.runPromise(Workspaces.resolve("project", root)), state);

  return { bin, env, root, state, store };
}

async function composeFixture() {
  const f = await createFixture({
    compose: { files: ["compose dev.yml"], profiles: ["web"] },
    run: undefined,
  });

  await writeFile(path.join(f.root, "compose dev.yml"), "services: {}\n");

  const script = `const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync("calls.jsonl", JSON.stringify(args) + "\\n");
if (args[0] === "--version") console.log("0.18.1");
else if (args[0] === "info" || args[1] === "version") console.log("1.0.0");
else if (args.includes("ps")) console.log("[]");
else if (args.includes("config")) console.log(JSON.stringify({services:{web:{image:"test"}}}));
else if (args.includes("up")) {
  fs.writeFileSync("containers-running", "yes");
  console.error("Creating network demo_default");
  console.log("Container demo-postgres-1 Started");
  if (fs.existsSync("fail-up")) {
    console.error("Database failed its health check");
    process.exitCode = 7;
  }
} else if (args.includes("down")) {
  console.error("Removing network demo_default");
  if (fs.existsSync("fail-down")) process.exit(9);
  const file = args[args.indexOf("-f") + 1];
  JSON.parse(fs.readFileSync(file, "utf8"));
  fs.rmSync("containers-running", {force:true});
} else if (args[0] === "list") {
  const routes = fs.existsSync("containers-running") ? [{hostname:"web."+process.env.COMPOSE_PROJECT_NAME+".localhost",url:"http://web."+process.env.COMPOSE_PROJECT_NAME+".localhost",port:4500,pid:0}] : [];
  console.log(JSON.stringify({routes}));
} else process.exitCode = 8;
`;

  await Promise.all(
    ["portless", "docker"].map(async (binary) => {
      await writeExecutable(f.bin, binary, script);
    }),
  );

  return f;
}

describe("lifecycle", () => {
  const children: Array<ChildProcess> = [];
  afterEach(async () => {
    await Promise.all(
      children.splice(0).map(async (child) => {
        if (child.exitCode !== null || child.signalCode !== null) {
          return;
        }

        const exited = once(child, "exit");
        child.kill("SIGTERM");
        await exited;
      }),
    );
  });

  function launch(root: string, env: NodeJS.ProcessEnv, args: Array<string>) {
    const child = spawn(process.execPath, [...CliArgs, ...args], {
      cwd: root,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });

    children.push(child);
    let output = "";
    child.stdout.on("data", (chunk) => {
      output += chunk;
    });
    child.stderr.on("data", (chunk) => {
      output += chunk;
    });

    const done = (async () => {
      await once(child, "close");

      return { code: child.exitCode, output };
    })();

    return { child, done, output: () => output };
  }

  it("checks Compose with the configured files and profiles without starting anything", async () => {
    const f = await composeFixture();
    const checked = await launch(f.root, f.env, ["doctor"]).done;
    expect(checked.code, checked.output).toBe(0);
    expect(checked.output).toContain("Node.js");
    expect(checked.output).toMatch(/Git .*\d+\.\d+/u);
    expect(checked.output).toMatch(/Portless\s+0\.18\.1/u);
    expect(checked.output).toContain("Docker");
    expect(checked.output).toContain("Compose");
    expect(checked.output).toContain("No active session");
    const calls = await readFile(path.join(f.root, "calls.jsonl"), "utf8");
    expect(calls).toContain("compose dev.yml");
    expect(calls).toContain('"--profile","web","config"');
    expect(calls).not.toMatch(/"(?:up|down|list)"/u);
    await expect(readdir(f.state)).resolves.toStrictEqual([]);
    await expect(readFile(path.join(f.root, "hooks.jsonl"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("reports unsupported Git and missing Portless even outside a worktree", async () => {
    const f = await createFixture();
    await writeExecutable(f.bin, "git", 'console.log("git version 2.30.9")');
    const checked = await launch(f.bin, f.env, ["doctor"]).done;
    expect(checked.code).toBe(1);
    expect(checked.output).toContain("Git 2.31");
    expect(checked.output).toContain("Install Portless");
  });

  it("reports missing dev scripts and outdated Portless together without requiring Docker", async () => {
    const f = await createFixture({ run: undefined });
    await writeExecutable(f.bin, "portless", 'console.log("0.18.0")');
    const checked = await launch(f.root, f.env, ["doctor"]).done;
    expect(checked.code).toBe(1);
    expect(checked.output).toContain("dev");
    expect(checked.output).toContain("Install Portless 0.18.1");
    expect(checked.output).not.toContain("Docker");
  });

  it("continues Docker and Compose checks after Portless fails", async () => {
    const f = await composeFixture();
    await writeExecutable(f.bin, "docker", 'console.error("private-value"); process.exit(1)');
    const checked = await launch(f.root, { ...f.env, PORTLESS: "0" }, ["doctor"]).done;
    expect(checked.code).toBe(1);
    expect(checked.output).toContain("PORTLESS must be enabled");
    expect(checked.output).toContain("docker info");
    expect(checked.output).toContain("docker compose");
    expect(checked.output).not.toContain("private-value");
  });

  it("keeps Compose-only sessions alive and recovers with saved files after a failed down", async () => {
    const f = await composeFixture();
    const owner = launch(f.root, f.env, ["start"]);
    await waitUntil(async () => {
      const state = await f.store.read();

      return state?.status === "running";
    }, owner.output);
    const state = await f.store.read();
    assert.ok(state?.compose?.snapshot !== undefined);
    const status = await launch(f.root, f.env, ["status"]).done;
    expect(status.code, status.output).toBe(0);
    expect(status.output).toContain(`http://web.${state.compose.project}.localhost`);
    expect(owner.output()).toContain(`http://web.${state.compose.project}.localhost`);
    expect(owner.output()).not.toMatch(/portless compose|Creating network|Container demo/u);
    expect(state.processes).toStrictEqual([]);
    expect(state.compose.project).toMatch(/^containers-project-[a-f0-9]{8}$/u);
    await writeFile(path.join(f.root, "fail-down"), "");
    const first = await launch(f.root, f.env, ["stop"]).done;
    expect(first.code).toBe(1);
    expect(first.output).toContain("Removing network demo_default");
    expect(first.output).toContain("Compose shutdown exited 9");
    expect(first.output).not.toContain("Stopped project.");
    const exited = await owner.done;
    expect(exited.code).toBe(143);
    const pending = await f.store.read();
    expect(pending?.compose).toStrictEqual(state.compose);
    await rm(path.join(f.root, "compose dev.yml"));
    await rm(path.join(f.root, "package.json"));
    await rm(path.join(f.root, "fail-down"));
    const recovered = await launch(f.root, f.env, ["stop"]).done;
    expect(recovered.code).toBe(0);
    expect(recovered.output.trim()).toBe("Stopped project.");
    await expect(f.store.read()).resolves.toBeUndefined();
    await expect(readFile(state.compose.snapshot)).rejects.toMatchObject({ code: "ENOENT" });
    const hooks = await readFile(path.join(f.root, "hooks.jsonl"), "utf8");
    expect(hooks.match(/shutdown/gu)).toHaveLength(1);
    const calls = await readFile(path.join(f.root, "calls.jsonl"), "utf8");
    expect(calls).toContain('"--profile","web","up","-d","--wait"');
    expect(calls).toContain(JSON.stringify(state.compose.snapshot));
  }, 25_000);

  it("rolls back containers created by a failed Compose up", async () => {
    const f = await composeFixture();
    await writeFile(path.join(f.root, "fail-up"), "");
    const result = await launch(f.root, f.env, ["start"]).done;
    expect(result.code).toBe(1);
    expect(result.output).toContain("Compose startup exited 7");
    expect(result.output).toContain("Database failed its health check");
    expect(result.output).not.toContain("Removing network demo_default");
    await expect(readFile(path.join(f.root, "containers-running"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(f.store.read()).resolves.toBeUndefined();
  }, 15_000);

  it("shows only the current session's host URLs and refreshes them without reloading config", async () => {
    const f = await createFixture({ env: { PORTLESS_STATE_DIR: "saved-state" } });
    await writeFile(
      path.join(f.root, "run.cjs"),
      `
      require("node:fs").writeFileSync("app.pid", String(process.pid));
      setInterval(() => {}, 1000);
    `,
    );
    await writeExecutable(
      f.bin,
      "portless",
      `
      const fs = require("node:fs");
      if (process.argv.slice(2).join(" ") !== "list --json" || process.env.PORTLESS_STATE_DIR !== "saved-state") process.exit(2);
      const pid = Number(fs.readFileSync("app.pid", "utf8"));
      const route = (name, owner) => ({
        hostname: name + ".test", pid: owner, port: 8021, url: "https://" + name + ".test:8443"
      });
      const routes = [route("project.foreign", process.pid), route("project.alias", 0)];
      if (fs.existsSync("published")) routes.push(route("project.web", pid), route("project.api", pid), route("project.web", pid));
      console.log(JSON.stringify({routes}));
    `,
    );
    const owner = launch(f.root, f.env, ["start"]);
    await waitUntil(
      async () =>
        (await f.store.read())?.status === "running" && (await readdir(f.root)).includes("app.pid"),
      owner.output,
    );
    await rm(path.join(f.root, "package.json"));
    const empty = await launch(f.root, f.env, ["status"]).done;
    expect(empty.code, empty.output).toBe(0);
    expect(empty.output).toContain("No application URLs");
    expect(empty.output).not.toContain("https://");
    await writeFile(path.join(f.root, "published"), "");
    const info = await launch(f.root, { ...f.env, PORTLESS_STATE_DIR: "wrong" }, ["status"]).done;
    expect(info.code, info.output).toBe(0);
    expect(info.output).toContain("https://project.web.test:8443");
    expect(info.output).toContain("https://project.api.test:8443");
    expect(info.output.match(/https:\/\//gu)).toHaveLength(2);
    expect(info.output).not.toContain("portless list");
    const listed = await launch(f.bin, f.env, ["list"]).done;
    expect(listed.code, listed.output).toBe(0);
    expect(listed.output).toContain("https://project.web.test:8443");
    expect(listed.output).toContain("https://project.api.test:8443");
    expect(listed.output).not.toMatch(/project\.(?:foreign|alias)/u);
    await launch(f.root, f.env, ["stop"]).done;
    await owner.done;
  }, 25_000);

  it("starts, rejects duplicates, reuses exact values for exec, and reports status", async () => {
    const f = await createFixture();
    const owner = launch(f.root, f.env, ["start"]);
    await waitUntil(async () => {
      const session = await f.store.read();

      return session?.status === "running";
    }, owner.output);
    const session = await f.store.read();
    assert.ok(session);
    await waitUntil(async () => {
      try {
        const response = await fetch(`http://127.0.0.1:${f.env.WEB_PORT}`);

        return response.ok;
      } catch {
        return false;
      }
    });
    const response2 = await fetch(`http://127.0.0.1:${f.env.WEB_PORT}`);
    await expect(response2.text()).resolves.toBe(f.env.MESSAGE);
    const duplicate = await launch(f.root, f.env, ["start"]).done;
    expect(duplicate.code).toBe(1);
    expect(duplicate.output).toContain("already running");
    const info = await launch(f.root, f.env, ["status"]).done;
    expect(info.output).toContain("running");
    expect(info.output).toContain("Status");
    expect(info.code).toBe(0);
    expect(info.output).toContain("Application URLs unavailable");
    expect(info.output).not.toContain("portless list");
    const checked = await launch(f.root, f.env, ["doctor"]).done;
    expect(checked.code, checked.output).toBe(0);
    expect(checked.output).toContain("running");
    expect(checked.output).not.toContain("Docker");
    expect(checked.output).toContain("optional");
    await Promise.all(
      [[], ["--"]].map(async (separator) => {
        // Values inherited at startup must not override the shell that runs exec.
        const executed = await launch(f.root, { ...f.env, FROM_URL: "from-exec-shell" }, [
          "exec",
          ...separator,
          "node",
          "-e",
          "console.log(JSON.stringify({port:process.env.WEB_PORT,url:process.env.FROM_URL,args:process.argv.slice(1)}));process.exit(7)",
          "space value",
          "",
          "--help",
          "--version",
          "--unknown=value",
          "--",
          "-x",
        ]).done;

        expect({
          code: executed.code,
          env: Schema.decodeUnknownSync(Schema.Json)(JSON.parse(executed.output)),
        }).toStrictEqual({
          code: 7,
          env: {
            args: ["space value", "", "--help", "--version", "--unknown=value", "--", "-x"],
            port: f.env.WEB_PORT,
            url: "from-exec-shell",
          },
        });
      }),
    );
    await launch(f.root, f.env, ["stop"]).done;
    await owner.done;
  }, 25_000);

  it("stops the owner, removes state, and preserves hook environment", async () => {
    const f = await createFixture();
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
    const f = await createFixture({ run: "exit 9" });
    const started = await launch(f.root, f.env, ["start"]).done;
    expect(started.code).toBe(9);
    await expect(f.store.read()).resolves.toBeUndefined();
    await expect(readFile(path.join(f.root, "hooks.jsonl"), "utf8")).resolves.toContain("shutdown");
  });

  it("runs a custom worker command without starting Portless", async () => {
    const fixture = await createFixture({
      env: {},
      hooks: {},
      run: "node worker.cjs",
    });
    await writeFile(path.join(fixture.root, "worker.cjs"), 'console.log("worker-output")');

    const result = await launch(fixture.root, fixture.env, ["start"]).done;
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("worker-output");
    await expect(fixture.store.read()).resolves.toBeUndefined();
  });

  it("rolls back failed bootstrap without launching the application", async () => {
    const f = await createFixture({
      hooks: { bootstrap: "exit 8", shutdown: "node hook.cjs shutdown" },
    });

    await writeFile(
      path.join(f.root, "run.cjs"),
      'require("node:fs").writeFileSync("launched", "")',
    );
    const result = await launch(f.root, f.env, ["start"]).done;
    expect(result.code).toBe(1);
    expect(result.output).toContain("Bootstrap hook exited 8");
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
      const f = await createFixture();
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
    const otherStore = new Store(
      await Effect.runPromise(Workspaces.resolve("project", linked)),
      f.state,
    );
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

  it("serializes two simultaneous starts before either has published a session", async () => {
    const f = await createFixture({
      hooks: { bootstrap: sleepCommand(1), shutdown: "node hook.cjs shutdown" },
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
    await launch(f.root, f.env, ["stop"]).done;
    await Promise.all([a.done, b.done]);
  }, 25_000);

  it.skipIf(process.platform !== "linux")(
    "never signals a live process whose PID belongs to a stale owner record",
    async () => {
      const f = await createFixture();

      const unrelated = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
        stdio: "ignore",
      });

      children.push(unrelated);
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
      const info = await launch(f.root, f.env, ["status"]).done;
      expect(info.code, info.output).toBe(0);
      expect(info.output).toContain("project");
      expect(info.output).toContain("running");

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
      const status2 = await launch(f.root, f.env, ["status"]).done;
      expect(status2.code).toBe(0);
    },
    20_000,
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
