import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { Shutdown, fixture, setup } from "@tests/api/fixture";

// A stopped command reports SIGTERM's conventional code; Windows ends it with taskkill, which exits 1.
const TerminatedCode = process.platform === "win32" ? 1 : 143;

function blockingCommand(name: string) {
  return [
    process.execPath,
    "-e",
    'require("node:fs").writeFileSync(process.argv[1], String(process.pid)); setInterval(() => {}, 1000)',
    name,
  ];
}

describe("programmatic lifecycle", () => {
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

  it("stops in-flight exec commands and refuses execution after shutdown", async () => {
    const { root, project } = await setup();
    const session = await project.start();
    const task = session.exec(blockingCommand("ready"));
    try {
      await expect.poll(() => existsSync(path.join(root, "ready")), { timeout: 10_000 }).toBe(true);
    } finally {
      await session.stop();
    }
    await expect(task).resolves.toMatchObject({ code: TerminatedCode });
    await expect(
      session.exec([
        process.execPath,
        "-e",
        'require("node:fs").writeFileSync("unexpected", "spawned")',
      ]),
    ).rejects.toMatchObject({ message: "The session has stopped" });
    await expect(readFile(path.join(root, "unexpected"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  }, 25_000);

  it("keeps concurrent command records when another command completes", async () => {
    const { root, project, store } = await setup();
    const session = await project.start();
    const names = ["first", "second"];
    const tasks = Promise.all(names.map((name) => session.exec(blockingCommand(name))));
    try {
      await expect
        .poll(() => names.every((name) => existsSync(path.join(root, name))), { timeout: 10_000 })
        .toBe(true);
      await session.exec([process.execPath, "-e", ""]);
      const pids = await Promise.all(
        names.map(async (name) => Number(await readFile(path.join(root, name), "utf8"))),
      );
      expect(new Set(pids).size).toBe(2);
      const state = await store.read();
      expect(state?.processes.map(({ pid }) => pid)).toEqual(expect.arrayContaining(pids));
    } finally {
      await session.stop();
    }
    expect((await tasks).map(({ code }) => code)).toStrictEqual([TerminatedCode, TerminatedCode]);
    await expect(store.read()).resolves.toBeUndefined();
  }, 25_000);
});
