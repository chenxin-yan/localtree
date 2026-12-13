import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { describe, expect, it } from "vite-plus/test";

import { writeConfig } from "@tests/helpers";
import { fixture } from "@tests/services/fixture";

describe("service sessions", () => {
  it("runs the sole active package script with saved overrides, exact arguments and exit code", async () => {
    const { root, run, store } = await fixture();
    const cwd = path.join(root, "app");
    await mkdir(cwd);
    await writeConfig(root, {
      name: "studio",
      env: { MODE: "project" },
      services: {
        web: { run: "node absent.cjs" },
        api: { path: "app", env: { MODE: "service" } },
      },
      profiles: {
        local: {
          services: { web: false, api: { env: { MODE: "selected", ORIGIN: "${api.url}" } } },
        },
      },
    });
    await writeFile(
      path.join(cwd, "package.json"),
      JSON.stringify({
        scripts: { dev: "node server.cjs", migrate: "node --env-file=.env migrate.cjs" },
      }),
    );
    await writeFile(path.join(cwd, ".env"), "MODE=file\nONLY_FILE=private-marker\n");
    await writeFile(path.join(cwd, "server.cjs"), "setInterval(()=>{},1000)");
    await writeFile(
      path.join(cwd, "migrate.cjs"),
      `
      const { MODE, ORIGIN, ONLY_FILE } = process.env;
      require("node:fs").writeFileSync("result", JSON.stringify([MODE, ORIGIN, ONLY_FILE, ...process.argv.slice(2)]));
      process.exitCode = 7;`,
    );
    const inactive = await run("run", "migrate");
    expect(inactive.exitCode).toBe(1);
    expect(inactive.stderr).toContain("localtree start");
    const owner = run("start", "local");
    try {
      await expect
        .poll(async () => (await store.read())?.status, { timeout: 10_000 })
        .toBe("running");
      await writeConfig(root, { name: "changed", run: "exit 0" });
      const result = await run("run", "migrate", "--", "--help", "a b");
      expect(result.exitCode, result.stderr).toBe(7);
      expect(await readFile(path.join(cwd, "result"), "utf8")).toBe(
        '["selected","https://studio.test:8443","private-marker","--help","a b"]',
      );
      const [missing, shared] = await Promise.all([
        run("run", "api", "absent"),
        run("exec", "node", "-p", "process.env.MODE"),
      ]);
      expect(missing.exitCode).toBe(1);
      expect(missing.stderr).toContain('No "absent" script');
      expect(await readFile(store.file, "utf8")).not.toContain("private-marker");
      expect(shared.stdout).toBe("project");
    } finally {
      await run("stop");
      await owner;
    }
  }, 30_000);
});
