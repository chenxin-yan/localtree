import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { Shutdown, fixture, setup } from "@tests/api/fixture";

// A stopped command reports SIGTERM's conventional code; Windows ends it with taskkill, which exits 1.
const TerminatedCode = process.platform === "win32" ? 1 : 143;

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
});
