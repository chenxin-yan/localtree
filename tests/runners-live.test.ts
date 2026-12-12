import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { Effect } from "effect";
import { execa } from "execa";
import { expect, it } from "vite-plus/test";

import { Workspaces } from "@localtree/core/workspace/resolve";
import { createCommittedRepo, createTempDir, writeConfig } from "@tests/helpers";
import { createLiveProxy } from "@tests/live-proxy";

async function project(root: string) {
  await writeConfig(root, {
    name: "studio",
    env: { VITE_STAGE: "dev" },
    services: {
      web: { path: "web", primary: true, env: { VITE_API_URL: "${api.url}" } },
      api: { path: "api", run: "npm run dev", env: { WEB_ORIGIN: "${web.url}" } },
    },
    profiles: {
      preview: {
        env: { VITE_STAGE: "preview" },
        services: {
          web: { build: "npm run build", run: "npm run preview" },
          api: { run: "bun run preview" },
        },
      },
    },
  });
  const web = path.join(root, "web");
  const api = path.join(root, "api");
  await mkdir(web);
  await mkdir(api);
  await writeFile(
    path.join(web, "package.json"),
    JSON.stringify({
      scripts: {
        dev: "varlock run -- vite",
        build: "varlock run -- vite build",
        preview: "dotenvx run -- vite preview",
        test: "varlock run -- node test.cjs",
      },
    }),
  );
  await writeFile(
    path.join(web, ".env"),
    "WEB_MARKER=web\nVITE_API_URL=wrong\nVITE_STAGE=wrong\nPORT=1\n",
  );
  // Vite reads .env after evaluating its config. Only a real wrapper can supply this key here.
  await writeFile(
    path.join(web, "vite.config.mjs"),
    'if (process.env.WEB_MARKER !== "web") throw new Error("Missing web environment"); export default {};',
  );
  await writeFile(path.join(web, "index.html"), "<body>%VITE_STAGE% %VITE_API_URL%</body>");
  await writeFile(
    path.join(web, "test.cjs"),
    'const { WEB_MARKER, VITE_STAGE, VITE_API_URL } = process.env; require("node:fs").writeFileSync("report", [WEB_MARKER, VITE_STAGE, VITE_API_URL].join(" "));',
  );
  await writeFile(
    path.join(api, "package.json"),
    JSON.stringify({
      scripts: {
        dev: "node --env-file=.env server.cjs",
        preview: "bun server.cjs",
        migrate: "bun migrate.cjs",
      },
    }),
  );
  await writeFile(path.join(api, "bun.lock"), "");
  await writeFile(
    path.join(api, ".env"),
    "API_MARKER=api\nWEB_ORIGIN=wrong\nVITE_STAGE=wrong\nPORT=1\n",
  );
  await writeFile(
    path.join(api, "server.cjs"),
    `const { PORT, API_MARKER, WEB_ORIGIN, VITE_STAGE } = process.env;
const runtime = process.versions.bun ? "bun" : "node";
require("node:http").createServer((req,res) => res.end([runtime, API_MARKER, VITE_STAGE, WEB_ORIGIN].join(" "))).listen(Number(PORT), "127.0.0.1");`,
  );
  await writeFile(
    path.join(api, "migrate.cjs"),
    `const { API_MARKER, VITE_STAGE, WEB_ORIGIN, npm_config_user_agent } = process.env;
const manager = npm_config_user_agent.split("/")[0];
require("node:fs").writeFileSync("report", [manager, API_MARKER, VITE_STAGE, WEB_ORIGIN].join(" "));`,
  );
}

it.skipIf(process.env.LOCALTREE_TEST_RUNNERS !== "1")(
  "routes wrapped Vite dev and preview and isolates Node and Bun script environments by worktree",
  async () => {
    const root = await createCommittedRepo();
    const linked = path.join(await createTempDir(), "feature");
    await execa("git", ["worktree", "add", "-qb", "feature", linked], { cwd: root });
    await Promise.all([project(root), project(linked)]);
    const worktree = await Effect.runPromise(Workspaces.resolve("studio", linked));
    const { port, run, read, stopProxy } = await createLiveProxy();
    const sessions = [
      [root, "studio", "dev", "node"],
      [linked, worktree.name, "preview", "bun"],
    ] as const;
    const owners = [];
    try {
      for (const [cwd, name, stage] of sessions) {
        const owner = run(cwd, "start", ...(stage === "preview" ? ["preview"] : []));
        owners.push(owner);
        await expect
          .poll(async () => await read(name), { timeout: 25_000, interval: 250 })
          .toContain(`${stage} http://api.${name}.localhost:${port}`);
      }
      for (const [cwd, name, stage, runtime] of sessions) {
        const origin = `http://${name}.localhost:${port}`;
        await expect
          .poll(async () => await read(`api.${name}`), { timeout: 5000 })
          .toBe(`${runtime} api ${stage} ${origin}`);
        for (const [key, task, expected] of [
          ["api", "migrate", `bun api ${stage} ${origin}`],
          ["web", "test", `web ${stage} http://api.${name}.localhost:${port}`],
        ] as const) {
          const result = await run(cwd, "run", key, task);
          expect(result.exitCode, result.stderr + result.stdout).toBe(0);
          expect(await readFile(path.join(cwd, key, "report"), "utf8")).toBe(expected);
        }
      }
    } finally {
      await Promise.all([run(root, "stop"), run(linked, "stop")]);
      await Promise.all(owners);
      await stopProxy(root);
    }
  },
  90_000,
);
