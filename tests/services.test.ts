import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { Effect } from "effect";
import { execa } from "execa";
import { describe, expect, it } from "vite-plus/test";

import { Store } from "@localtree/core/session/store";
import { Workspaces } from "@localtree/core/workspace/resolve";
import {
  CliArgs,
  createGitRepo,
  createTempDir,
  prependPath,
  writeConfig,
  writeExecutable,
} from "@tests/helpers";

async function fixture() {
  const root = await createGitRepo();
  const state = await createTempDir();
  const bin = await createTempDir();
  const env = {
    ...prependPath(process.env, bin),
    LOCALTREE_STATE_DIR: state,
    PORTLESS: "1",
    TSX_TSCONFIG_PATH: path.resolve("tsconfig.json"),
  };
  await writeExecutable(
    bin,
    "portless",
    `
    const [action, name, ...args] = process.argv.slice(2);
    if (action === "--version") console.log("0.18.1");
    else if (action === "proxy") console.log("HTTP proxy started on port 8443");
    else if (action === "get") console.log("https://" + name + ".test:8443");
    else if (action === "list") console.log('{"routes":[]}');
    else if (action === "run") {
      const host = process.argv[process.argv.indexOf("--name")+1];
      const url="https://" + host + ".test:8443";
      console.error("\\nportless\\n");
      console.error("  Proxy is running");
      console.error("  " + host + ".test (auto-resolves to 127.0.0.1)");
      console.error("  Warning: check your certificate");
      console.error("  Using port 4567");
      console.error("  -> " + url);
      console.error("Running: PORT=4567 HOST=127.0.0.1 PORTLESS_URL=" + url + " node server.cjs");
      require("node:fs").writeFileSync("route",host);
      require(require("node:path").join(process.cwd(),"server.cjs"));
    } else if (action !== "proxy") process.exit(9);
  `,
  );
  const run = (...command: Array<string>) =>
    execa(process.execPath, [...CliArgs, ...command], {
      cwd: root,
      env,
      reject: false,
      timeout: 30_000,
    });
  const store = new Store(await Effect.runPromise(Workspaces.git(root)), state);
  return { root, run, store };
}

describe("service sessions", () => {
  it("resolves both directions before build, isolates service env and stops the entire profile", async () => {
    const { root, run, store } = await fixture();
    await writeConfig(root, {
      name: "studio",
      env: { FRONTEND: "${web.url}", MODE: "base" },
      services: {
        web: {
          path: "web",
          primary: true,
          env: { PUBLIC_API: "${backend.url}/v1" },
          run: "node server.cjs",
        },
        backend: {
          path: "api",
          subdomain: "api",
          env: { CORS: "${web.url}" },
          run: "node server.cjs",
        },
        jobs: { proxy: false, run: "node worker.cjs" },
      },
      profiles: {
        preview: { env: { MODE: "preview" }, services: { web: { build: "node build.cjs" } } },
      },
    });
    for (const dir of ["web", "api"]) {
      await mkdir(path.join(root, dir));
      await writeFile(
        path.join(root, dir, "server.cjs"),
        `
        const fs = require("node:fs");
        if(!fs.existsSync("../web/build")) process.exit(3);
        fs.writeFileSync("runtime",JSON.stringify([process.env.MODE, process.env.PUBLIC_API, process.env.CORS]));
        setInterval(()=>{},1000);
      `,
      );
    }
    await writeFile(
      path.join(root, "web", "build.cjs"),
      'require("node:fs").writeFileSync("build",process.env.PUBLIC_API)',
    );
    await writeFile(
      path.join(root, "worker.cjs"),
      'require("node:fs").writeFileSync("worker",process.env.MODE);setInterval(()=>{},1000)',
    );
    const doctor = await run("doctor", "preview");
    expect(doctor.exitCode, doctor.stderr).toBe(0);
    await expect(readFile(path.join(root, "web/build"))).rejects.toMatchObject({ code: "ENOENT" });
    const owner = run("start", "preview");
    try {
      await expect
        .poll(async () => (await store.read())?.processes.length, { timeout: 10_000 })
        .toBe(3);
      const inspect = (file: string) => readFile(path.join(root, file), "utf8");
      await expect.poll(async () => await inspect("worker"), { timeout: 3000 }).toBe("preview");
      await expect
        .poll(async () => await inspect("api/runtime"))
        .toBe('["preview",null,"https://studio.test:8443"]');
      await expect(inspect("web/build")).resolves.toBe("https://api.studio.test:8443/v1");
      await expect
        .poll(async () => await inspect("web/runtime"))
        .toBe('["preview","https://api.studio.test:8443/v1",null]');
      await expect(inspect("web/route")).resolves.toBe("studio");
      await expect(inspect("api/route")).resolves.toBe("api.studio");
      expect((await run("status")).stdout).toMatch(/Profile\s+preview/u);
      expect((await run("exec", "node", "-p", "process.env.FRONTEND")).stdout).toBe(
        "https://studio.test:8443",
      );
      const ambiguous = await run("run", "migrate");
      expect(ambiguous.exitCode).toBe(1);
      expect(ambiguous.stderr).toContain("web, backend, jobs");
      const unknown = await run("run", "api", "migrate");
      expect(unknown.exitCode).toBe(1);
      expect(unknown.stderr).toContain('Unknown service "api"');
    } finally {
      await run("stop");
      await owner;
    }
    await expect(store.read()).resolves.toBeUndefined();
  }, 35_000);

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
      const missing = await run("run", "api", "absent");
      expect(missing.exitCode).toBe(1);
      expect(missing.stderr).toContain('No "absent" script');
      expect(await readFile(store.file, "utf8")).not.toContain("private-marker");
      const shared = await run("exec", "node", "-p", "process.env.MODE");
      expect(shared.stdout).toBe("project");
    } finally {
      await run("stop");
      await owner;
    }
  }, 30_000);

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

  it("checks the selected package scripts and warns about a fixed dev port", async () => {
    const { root, run } = await fixture();
    await writeFile(
      path.join(root, "package.json"),
      JSON.stringify({
        scripts: { dev: "vite --port 5173", build: "vite build" },
        localtree: {
          name: "studio",
          profiles: {
            preview: { build: "npm run build", run: "npm run preview" },
            workspace: { build: "npm run -w api build", run: "npm run dev -w api" },
          },
        },
      }),
    );
    await writeFile(path.join(root, ".env"), "HOST=secret-host\n");
    const dev = await run("doctor");
    expect(dev.exitCode, dev.stderr).toBe(0);
    expect(dev.stderr).toContain("5173");
    expect(dev.stderr).toContain("HOST");
    expect(dev.stderr + dev.stdout).not.toContain("secret-host");
    const preview = await run("doctor", "preview");
    expect(preview.exitCode).toBe(1);
    expect(preview.stderr).toContain("preview");
    expect(preview.stderr).not.toContain("5173");
    const workspace = await run("doctor", "workspace");
    expect(workspace.exitCode, workspace.stderr).toBe(0);
    expect(workspace.stderr).not.toContain("5173");
  }, 15_000);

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
