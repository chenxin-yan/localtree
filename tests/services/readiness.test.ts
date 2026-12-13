import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { describe, expect, it } from "vite-plus/test";

import { setup } from "@tests/api/fixture";
import { writeConfig, writeExecutable } from "@tests/helpers";
import {
  createFixture,
  launch,
  sleepCommand,
  stopOwner,
  waitUntil,
} from "@tests/lifecycle/fixture";
import { fixture } from "@tests/services/fixture";

describe("service readiness", () => {
  it("rejects cycles and disabled dependencies before launching anything", async () => {
    const { root, run } = await fixture();
    await writeConfig(root, {
      name: "studio",
      services: { web: { dependsOn: ["api"] }, api: { dependsOn: ["web"] } },
      profiles: { preview: { services: { api: false } } },
    });
    for (const command of ["doctor", "start"]) {
      expect((await run(command)).stderr).toContain("web -> api -> web");
      expect((await run(command, "preview")).stderr).toContain('unknown service "api"');
    }
  }, 25_000);

  it("waits for HTTP success before launching a worker and its log before reporting running", async () => {
    const f = await createFixture({
      run: undefined,
      services: {
        jobs: {
          proxy: false,
          run: "node jobs.cjs",
          dependsOn: ["web"],
          ready: { log: "worker.started" },
        },
        web: { run: "node run.cjs", ready: { http: "/sign-in" } },
      },
    });
    await writeExecutable(
      f.bin,
      "portless",
      `
      const action = process.argv[2];
      if (action === "--version") console.log("0.18.1");
      if (action === "get") console.log("http://project.localhost:" + process.env.WEB_PORT);
      if (action === "run") require(require("node:path").resolve("run.cjs"));
    `,
    );
    await writeFile(
      path.join(f.root, "run.cjs"),
      `
      const fs = require("node:fs");
      require("node:http").createServer((req, res) => {
        if(req.url !== "/sign-in" || req.headers.host !== "project.localhost:" + process.env.WEB_PORT) process.exit(7);
        if(!fs.existsSync("allow")) {
          fs.writeFileSync("waiting", "");
          res.statusCode = 503;
        }
        res.end();
      }).listen(Number(process.env.WEB_PORT), "127.0.0.1");
    `,
    );
    await writeFile(
      path.join(f.root, "jobs.cjs"),
      `
      const fs = require("node:fs");
      process.stderr.write("worker.\\x1b[");
      fs.writeFileSync("started", "");
      setInterval(() => { if (fs.existsSync("finish")) process.stderr.write("32mstarted\\x1b[0m") }, 50);
    `,
    );
    const owner = launch(f.root, f.env, ["start"]);
    const files = () => readdir(f.root);
    await waitUntil(async () => (await files()).includes("waiting"), owner.output);
    expect((await f.store.read())?.processes).toHaveLength(1);
    await writeFile(path.join(f.root, "allow"), "");
    await waitUntil(async () => (await files()).includes("started"), owner.output);
    expect((await f.store.read())?.status).toBe("starting");
    expect(owner.output()).not.toContain("Session running");
    await writeFile(path.join(f.root, "finish"), "");
    await waitUntil(async () => (await f.store.read())?.status === "running", owner.output);
    await stopOwner(f.store, owner);
    expect(owner.output()).toContain("Session running");
  }, 25_000);

  it("accepts a stop request while waiting for a dependency", async () => {
    const f = await createFixture({
      run: undefined,
      services: {
        worker: { proxy: false, run: sleepCommand(60), ready: { log: "waiting" } },
        next: { proxy: false, run: "node hook.cjs", dependsOn: ["worker"] },
      },
    });
    const owner = launch(f.root, f.env, ["start"]);
    await waitUntil(async () => (await f.store.read())?.processes.length === 1, owner.output);
    const result = await stopOwner(f.store, owner);
    expect(result.code, result.output).toBe(143);
    expect(result.output).not.toContain("Session running");
    expect(await readdir(f.root)).not.toContain("hooks.jsonl");
    await expect(f.store.read()).resolves.toBeUndefined();
  }, 15_000);

  it.each([
    { run: "exit 0", message: "exited with code 0 before startup", timeoutMs: 30_000 },
    { run: sleepCommand(60), message: "did not become ready", timeoutMs: 200 },
  ])(
    "rolls back when a service $message",
    async ({ run, message, timeoutMs }) => {
      const { root, project, store } = await setup({
        run: undefined,
        services: {
          first: { proxy: false, run, ready: { log: "missing", timeoutMs } },
          next: { proxy: false, run: "node shutdown.cjs", dependsOn: ["first"] },
          last: { proxy: false, run: "exit 0", dependsOn: ["next"] },
        },
        hooks: { shutdown: "node shutdown.cjs" },
      });
      await expect(project.start()).rejects.toThrow(message);
      expect(await readFile(path.join(root, "stopped"), "utf8")).toBe("done\n");
      await expect(store.read()).resolves.toBeUndefined();
    },
    15_000,
  );
});
