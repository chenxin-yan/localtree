import { rm } from "node:fs/promises";
import path from "node:path";

import { Effect } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { Api, EffectApi, setup } from "@tests/api/fixture";

describe("programmatic lifecycle", () => {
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

  it("builds independent instances without a config file and keeps overrides invocation-local", async () => {
    const { root, project } = await setup();
    await rm(path.join(root, "package.json"));
    const first = project.name("first").extend({ run: "exit 3" });
    await expect(first.run({ expose: true })).rejects.toThrow(
      "Exposure requires at least one managed HTTP service.",
    );
    await expect(first.run("exit 7")).resolves.toEqual({ code: 7 });
    await expect(first.run()).resolves.toEqual({ code: 3 });
    await expect(new Api.Localtree(root).name("second").run("exit 5")).resolves.toEqual({
      code: 5,
    });
  }, 25_000);
});
