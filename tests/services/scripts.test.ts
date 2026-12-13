import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { describe, expect, it, vi } from "vite-plus/test";

import { createTempDir, writeConfig, writeExecutable } from "@tests/helpers";
import { fixture } from "@tests/services/fixture";

describe("service sessions", () => {
  it("shares the proxy CA with builds, workers and later commands using the checked Portless", async () => {
    const ca = path.join(await createTempDir(), "proxy ca.pem");
    await writeFile(ca, "");
    vi.stubEnv("NODE_EXTRA_CA_CERTS", undefined);
    const { root, run, store } = await fixture(ca);
    const bin = path.join(root, "node_modules", ".bin");
    await mkdir(bin, { recursive: true });
    await writeExecutable(bin, "portless", "process.exit(9)");
    await writeFile(
      path.join(root, "package.json"),
      JSON.stringify({
        scripts: { check: "node check.cjs" },
        localtree: {
          name: "studio",
          services: {
            web: { build: "node check.cjs build", run: "node server.cjs" },
            jobs: { proxy: false, run: "node check.cjs worker" },
          },
        },
      }),
    );
    await writeFile(path.join(root, "server.cjs"), "setInterval(()=>{},1000)");
    await writeFile(
      path.join(root, "check.cjs"),
      `
      const step = process.argv[2];
      const value = process.env.NODE_EXTRA_CA_CERTS;
      if (step) require("node:fs").writeFileSync(step, value);
      else console.log(value);
      if (step === "worker") setInterval(()=>{},1000);
    `,
    );
    const owner = run("start");
    try {
      await expect
        .poll(async () => (await store.read())?.status, { timeout: 10_000 })
        .toBe("running");
      expect((await run("exec", "node", "check.cjs")).stdout).toBe(ca);
      expect((await run("run", "web", "check")).stdout).toContain(ca);
      for (const step of ["build", "worker"]) {
        expect(await readFile(path.join(root, step), "utf8")).toBe(ca);
      }
      expect(await readFile(store.file, "utf8")).not.toContain("private-marker");
    } finally {
      await run("stop");
      await owner;
    }
  }, 30_000);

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
