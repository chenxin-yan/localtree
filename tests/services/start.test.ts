import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { describe, expect, it } from "vite-plus/test";

import { writeConfig, writeExecutable } from "@tests/helpers";
import { fixture } from "@tests/services/fixture";

describe("service sessions", () => {
  it.each([false, true])("keeps app logs and routing warnings with verbose=%s", async (verbose) => {
    const { root, run } = await fixture();
    await writeConfig(root, { name: "studio", services: { web: { run: "node server.cjs" } } });
    await writeFile(
      path.join(root, "server.cjs"),
      'console.log("Using port 1111");console.error("  Using port 2222");',
    );
    const result = await run("start", ...(verbose ? ["--verbose"] : []));
    expect(result.exitCode, result.stderr).toBe(0);
    const log = result.stdout + result.stderr;
    expect(log).toContain("Warning: check your certificate");
    expect(log).toContain("[web] Using port 1111");
    expect(log).toContain("[web]   Using port 2222");
    if (verbose) {
      expect(log).toContain("HTTP proxy started on port 8443");
      expect(log).toContain("Running: PORT=4567");
    } else {
      expect(log.match(/https:\/\/studio\.test:8443/gu)).toHaveLength(1);
      expect(log).not.toMatch(
        /portless proxy start|HTTP proxy started|Proxy is running|Using port 4567|auto-resolves|Running: PORT|\[web\] portless/u,
      );
    }
  });

  it("uses project-installed executables for a single-app preview build", async () => {
    const { root, run } = await fixture();
    const bin = path.join(root, "node_modules", ".bin");
    await mkdir(bin, { recursive: true });
    await writeExecutable(
      bin,
      "fixture-build",
      'require("node:fs").writeFileSync("built", process.env.MODE)',
    );
    await writeConfig(root, {
      name: "studio",
      profiles: {
        preview: { env: { MODE: "local" }, build: "fixture-build", run: "node server.cjs" },
      },
    });
    await writeFile(path.join(root, "server.cjs"), "process.exitCode=0");
    const result = await run("start", "preview");
    expect(result.exitCode, result.stderr).toBe(0);
    await expect(readFile(path.join(root, "built"), "utf8")).resolves.toBe("local");
    await expect(readFile(path.join(root, "route"), "utf8")).resolves.toBe("studio");
  }, 10_000);

  it("reports broken URL references in doctor and start without building", async () => {
    const { root, run } = await fixture();
    await writeConfig(root, {
      name: "studio",
      services: {
        web: { build: "node build.cjs", run: "node server.cjs", env: { API: "${missing.url}" } },
      },
    });
    await writeFile(path.join(root, "build.cjs"), 'require("node:fs").writeFileSync("built", "")');
    for (const action of ["doctor", "start"]) {
      const result = await run(action);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("missing.url");
      await expect(readFile(path.join(root, "built"))).rejects.toMatchObject({ code: "ENOENT" });
    }
  }, 15_000);

  it("rolls back a failed root preview build before launching the application", async () => {
    const { root, run, store } = await fixture();
    await writeConfig(root, {
      name: "studio",
      profiles: { preview: { build: "exit 8", run: "pnpm preview" } },
    });
    const result = await run("start", "preview");
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("8");
    await expect(readFile(path.join(root, "route"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(store.read()).resolves.toBeUndefined();
  });

  it("stops siblings and propagates the first service failure", async () => {
    const { root, run, store } = await fixture();
    await writeConfig(root, {
      name: "studio",
      services: {
        watch: { proxy: false, run: 'node -e "setInterval(()=>{},1000)"' },
        fail: {
          proxy: false,
          run: "node -e \"console.error('ELIFECYCLE Command failed.');process.exit(7)\"",
        },
      },
    });
    const result = await run("start");
    expect(result.exitCode, result.stderr).toBe(7);
    expect(result.stdout).toContain("[fail] ELIFECYCLE Command failed.");
    await expect(store.read()).resolves.toBeUndefined();
  }, 10_000);
});
