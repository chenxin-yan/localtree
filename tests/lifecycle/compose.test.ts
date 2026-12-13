import assert from "node:assert/strict";
import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { describe, expect, it } from "vite-plus/test";

import { writeConfig, writeExecutable } from "@tests/helpers";
import { Hooks, createFixture, launch, waitUntil } from "@tests/lifecycle/fixture";

async function composeFixture() {
  const f = await createFixture({
    hooks: Hooks,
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
else if (args.includes("config")) console.log(JSON.stringify({services:{web:{image:"test", expose:["8080"]}}}));
else if (args.includes("port") && fs.existsSync("containers-running")) console.log("127.0.0.1:5678");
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

  it("prepares the root with resolved bindings before building services", async () => {
    const f = await composeFixture();
    await writeConfig(f.root, {
      name: "project",
      compose: { files: ["compose dev.yml"] },
      env: { WEB_PORT: "${web.port}" },
      hooks: { ...Hooks, prepare: "node hook.cjs prepare" },
      services: { jobs: { proxy: false, build: "node hook.cjs build", run: "exit 0" } },
    });
    const result = await launch(f.root, f.env, ["start"]).done;
    expect(result.code, result.output).toBe(0);
    const hooks = await readFile(path.join(f.root, "hooks.jsonl"), "utf8");
    expect(hooks).toMatch(
      /"bootstrap".*\n.*"prepare".*"port":"5678".*\n.*"build".*\n.*"shutdown"/u,
    );
  }, 15_000);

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
});
