import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { Effect } from "effect";
import { execa } from "execa";
import { expect, it } from "vite-plus/test";

import { Workspaces } from "@localtree/core/workspace/resolve";
import { createGitRepo, createTempDir, writeConfig } from "@tests/helpers";
import { createLiveProxy } from "@tests/live-proxy";

it.skipIf(process.env.LOCALTREE_TEST_LIVE !== "1")(
  "serves two Vite builds with the matching API URL and production environment",
  async () => {
    const root = await createGitRepo();
    const { port, run, read, stopProxy } = await createLiveProxy();
    const preview = { build: "pnpm build", run: "pnpm preview" };
    await writeConfig(root, {
      name: "studio",
      services: {
        web: { path: "web", primary: true, env: { VITE_API_URL: "${api.url}" } },
        api: { run: "node api.cjs", env: { CORS_ORIGIN: "${web.url}" } },
      },
      profiles: {
        preview: { services: { web: preview } },
        prod: { env: { NODE_ENV: "production" }, services: { web: preview } },
      },
    });
    await mkdir(path.join(root, "web"));
    await writeFile(
      path.join(root, "web/package.json"),
      JSON.stringify({ scripts: { dev: "vite", build: "vite build", preview: "vite preview" } }),
    );
    await writeFile(path.join(root, "web/index.html"), "<body>%VITE_API_URL%</body>");
    await writeFile(
      path.join(root, "api.cjs"),
      'require("node:http").createServer((req,res)=>res.end(process.env.CORS_ORIGIN+" "+process.env.NODE_ENV)).listen(Number(process.env.PORT),"127.0.0.1")',
    );
    await execa("git", ["add", "."], { cwd: root });
    await execa(
      "git",
      ["-c", "user.name=Test", "-c", "user.email=test@example.test", "commit", "-qm", "fixture"],
      { cwd: root },
    );
    const linked = path.join(await createTempDir(), "feature");
    await execa("git", ["worktree", "add", "-qb", "feature", linked], { cwd: root });
    const worktree = await Effect.runPromise(Workspaces.resolve("studio", linked));
    const owners = [];
    try {
      for (const [cwd, profile, name] of [
        [root, "preview", "studio"],
        [linked, "prod", worktree.name],
      ] as const) {
        const owner = run(cwd, "start", profile);
        owners.push(owner);
        await expect
          .poll(async () => await read(name), { timeout: 25_000, interval: 250 })
          .toContain(`http://api.${name}.localhost:${port}`);
        const status = await run(cwd, "status");
        expect(status.stdout).toContain(profile);
        expect(status.stdout).toContain(`http://api.${name}.localhost:${port}`);
        expect(status.stdout).toContain(`http://${name}.localhost:${port}`);
      }
      expect(await read("api.studio")).toContain(`http://studio.localhost:${port}`);
      const stopped = await run(root, "stop");
      expect(stopped.exitCode).toBe(0);
      expect(stopped.stderr).toBe("Stopped studio (preview).");
      expect(await read(`api.${worktree.name}`)).toBe(
        `http://${worktree.name}.localhost:${port} production`,
      );
    } finally {
      await Promise.all([run(root, "stop"), run(linked, "stop")]);
      const results = await Promise.all(owners);
      await stopProxy(root);
      for (const owner of results) {
        expect(owner.stderr).toContain("Services");
        expect(owner.stderr).not.toContain("portless proxy start");
        expect(owner.stdout).not.toMatch(
          /Running: PORT=|Proxy is running|Using port \d+|auto-resolves to|ELIFECYCLE/u,
        );
      }
    }
  },
  75_000,
);
