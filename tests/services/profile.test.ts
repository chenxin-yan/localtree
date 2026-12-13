import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { describe, expect, it } from "vite-plus/test";

import { packageScript } from "@localtree/core/session/script";
import { writeConfig } from "@tests/helpers";
import { fixture } from "@tests/services/fixture";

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
      const [status, executed] = await Promise.all([
        run("status"),
        run("exec", "node", "-p", "process.env.FRONTEND"),
      ]);
      expect(status.stdout).toMatch(/Profile\s+preview/u);
      expect(executed.stdout).toBe("https://studio.test:8443");
      const session = await store.running();
      await expect(packageScript(session, ["migrate"], [])).rejects.toThrow("web, backend, jobs");
      await expect(packageScript(session, ["api", "migrate"], [])).rejects.toThrow(
        'Unknown service "api"',
      );
    } finally {
      await run("stop");
      await owner;
    }
    await expect(store.read()).resolves.toBeUndefined();
  }, 35_000);
});
