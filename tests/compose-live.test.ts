import { once } from "node:events";
import { readFile, writeFile } from "node:fs/promises";
import { get, IncomingMessage } from "node:http";
import path from "node:path";
import { text } from "node:stream/consumers";

import { Effect, Schema } from "effect";
import { execa } from "execa";
import getPort from "get-port";
import { describe, expect, it } from "vite-plus/test";

import { Store } from "@localtree/core/session/store";
import { Workspaces } from "@localtree/core/workspace/resolve";
import { CliArgs, createGitRepo, createTempDir, writeConfig } from "@tests/helpers";

describe("live Compose", () => {
  it.skipIf(process.env.LOCALTREE_TEST_LIVE !== "1")(
    "routes host apps and two Compose worktrees and tears down only the owning session",
    async () => {
      const root = await createGitRepo();
      const state = await createTempDir();
      const port = await getPort();

      const env = {
        ...process.env,
        LOCALTREE_STATE_DIR: state,
        PORTLESS: "1",
        PORTLESS_HTTPS: "0",
        PORTLESS_LAN: "0",
        PORTLESS_PORT: String(port),
        PORTLESS_STATE_DIR: path.join(state, "portless"),
        PORTLESS_SYNC_HOSTS: "0",
        PORTLESS_TLD: "localhost",
        TSX_TSCONFIG_PATH: path.resolve("tsconfig.json"),
      };

      const configuration = {
        compose: {},
        name: "live",
        env: { CACHE_ENDPOINT: "${cache.host}:${cache.port}" },
      };
      await writeConfig(root, { ...configuration, run: "portless run node server.cjs" });
      await writeFile(
        path.join(root, "server.cjs"),
        'require("node:http").createServer((req,res)=>res.end("host-app")).listen(Number(process.env.PORT),"127.0.0.1")',
      );
      const compose = `services:
  web:
    image: nginx:alpine
    ports: ["80"]
  cache:
    image: redis:alpine
    ports: ["6379:6379"]
`;
      await writeFile(path.join(root, "compose.yaml"), compose);
      await execa("git", ["add", "."], { cwd: root });
      await execa(
        "git",
        ["-c", "user.name=Test", "-c", "user.email=test@example.test", "commit", "-qm", "fixture"],
        { cwd: root },
      );
      const linked = path.join(await createTempDir(), "feature");
      await execa("git", ["worktree", "add", "-qb", "feature", linked], { cwd: root });
      await writeFile(
        path.join(linked, "package.json"),
        JSON.stringify({
          scripts: { migrate: "node migrate.cjs" },
          localtree: {
            ...configuration,
            services: {
              jobs: {
                proxy: false,
                run: 'node -e "setInterval(()=>{},1000)"',
                env: { REDIS_URL: "redis://${cache.host}:${cache.port}" },
              },
            },
          },
        }),
      );
      await writeFile(
        path.join(linked, "migrate.cjs"),
        'require("node:fs").writeFileSync("redis-url", process.env.REDIS_URL)',
      );

      const owners = [root, linked].map(
        async (cwd) =>
          await execa(process.execPath, [...CliArgs, "start"], { cwd, env, reject: false }),
      );

      const stores = await Promise.all(
        [root, linked].map(
          async (cwd) => new Store(await Effect.runPromise(Workspaces.git(cwd)), state),
        ),
      );

      const readRoutes = async () => {
        const result = await execa("portless", ["list", "--json"], { cwd: root, env });

        return Schema.decodeUnknownSync(
          Schema.Struct({
            routes: Schema.Array(
              Schema.Struct({ hostname: Schema.String, pid: Schema.Number, url: Schema.String }),
            ),
          }),
        )(JSON.parse(result.stdout)).routes;
      };

      const fetchRoute = async (hostname: string) => {
        const request = get(`http://127.0.0.1:${port}`, {
          agent: false,
          headers: { Host: hostname },
        });

        const [response] = Schema.decodeUnknownSync(
          Schema.Tuple([Schema.instanceOf(IncomingMessage)]),
        )(await once(request, "response"));

        return await text(response);
      };

      try {
        await expect
          .poll(
            async () => {
              const sessions = await Promise.all(stores.map(async (store) => await store.read()));

              return sessions.every((session) => session?.status === "running");
            },
            { interval: 200, timeout: 120_000 },
          )
          .toBeTruthy();
        await expect
          .poll(
            async () => {
              const routes = await readRoutes();

              return routes.length;
            },
            { timeout: 15_000 },
          )
          .toBe(3);
        const routes = await readRoutes();
        const host = routes.find((route) => route.pid !== 0);
        expect(host).toBeDefined();

        if (!host) {
          throw new Error("Missing host application route");
        }

        await expect.poll(async () => await fetchRoute(host.hostname)).toBe("host-app");
        const linkedState = await stores[1]?.read();

        expect(linkedState?.compose?.project).toBe(`containers-${linkedState?.workspace}`);
        expect(linkedState?.env.COMPOSE_PROJECT_NAME).toBe(linkedState?.compose?.project);

        const endpoints = new Set<string>();
        for (const cwd of [root, linked]) {
          const endpoint = await execa(
            process.execPath,
            [...CliArgs, "exec", "node", "-p", "process.env.CACHE_ENDPOINT"],
            { cwd, env },
          );
          const docker = await execa(
            process.execPath,
            [...CliArgs, "exec", "docker", "compose", "port", "cache", "6379"],
            { cwd, env },
          );
          expect(endpoint.stdout).toMatch(/^127\.0\.0\.1:\d+$/u);
          expect(endpoint.stdout).toBe(docker.stdout);
          if (cwd === linked) {
            await execa(process.execPath, [...CliArgs, "run", "migrate"], { cwd, env });
            expect(await readFile(path.join(cwd, "redis-url"), "utf8")).toBe(
              `redis://${docker.stdout}`,
            );
          }
          endpoints.add(endpoint.stdout);
          expect(await readFile(path.join(cwd, "compose.yaml"), "utf8")).toBe(compose);
        }
        expect(endpoints.size).toBe(2);

        const container = routes.find((route) =>
          route.hostname.includes(`.${linkedState?.compose?.project}.`),
        );

        if (!container) {
          throw new Error("Missing linked Compose route");
        }

        const primary = await execa(process.execPath, [...CliArgs, "status"], { cwd: root, env });
        const secondary = await execa(process.execPath, [...CliArgs, "status"], {
          cwd: linked,
          env,
        });
        for (const route of routes) {
          const [own, other] = route === container ? [secondary, primary] : [primary, secondary];
          expect(own.stdout).toContain(route.url);
          expect(other.stdout).not.toContain(route.url);
        }

        await expect(fetchRoute(container.hostname)).resolves.toContain("Welcome to nginx");
        await execa(process.execPath, [...CliArgs, "stop"], { cwd: root, env });
        await expect(fetchRoute(container.hostname)).resolves.toContain("Welcome to nginx");
        await expect
          .poll(async () => {
            const remaining = await readRoutes();

            return remaining.map((route) => route.hostname);
          })
          .toStrictEqual([container.hostname]);
      } finally {
        await Promise.all(
          [root, linked].map(
            async (cwd) =>
              await execa(process.execPath, [...CliArgs, "stop"], { cwd, env, reject: false }),
          ),
        );
        await Promise.all(owners);
        await execa("portless", ["proxy", "stop"], { cwd: root, env, reject: false });
      }
    },
    180_000,
  );
});
