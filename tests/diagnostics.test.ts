import { mkdir, readdir, realpath, writeFile } from "node:fs/promises";
import path from "node:path";

import { Effect } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { load } from "@localtree/core/config/load";
import { environmentWarnings } from "@localtree/core/diagnostics";
import { Services } from "@localtree/core/services";
import { Workspaces } from "@localtree/core/workspace/resolve";
import { createTempDir, writeConfig } from "@tests/helpers";

async function setup() {
  const root = await realpath(await createTempDir());
  const app = path.join(root, "app");
  await mkdir(app);
  const gitDir = path.join(root, ".git");

  async function warnings(profile?: string) {
    const config = await Effect.runPromise(load(root, {}, profile));
    const workspace = Workspaces.name(config.name, {
      root,
      gitDir,
      commonDir: gitDir,
      isLinked: false,
    });
    const { services } = await Effect.runPromise(Services.plan(config, workspace));
    const results = await Promise.all(
      services.map((service) => environmentWarnings(service, root, config.env, {})),
    );
    return results.flat();
  }
  return { root, app, warnings };
}

describe("environmentWarnings", () => {
  it.each([
    { profile: undefined, expected: [] },
    {
      profile: "preview",
      expected: [
        'Service "web" also defines PORT in its environment files. Keep the inherited session values to avoid worktree conflicts.',
        'Service "web" uses dotenvx --overload during build. This can replace inherited session values. Check the source of API_URL.',
      ],
    },
  ])("selects the env files for profile $profile", async ({ profile, expected }) => {
    const { root, app, warnings } = await setup();
    await writeConfig(root, {
      name: "studio",
      services: { web: { path: "app", env: { API_URL: "${web.url}" } } },
      profiles: {
        preview: { services: { web: { build: "npm run build", run: "npm run preview" } } },
      },
    });
    await writeFile(
      path.join(app, "package.json"),
      JSON.stringify({
        scripts: {
          dev: "varlock run -- vite",
          build: "dotenvx run -f .env.build --overload -- vite build",
          preview: "node --env-file=.env.serve server.cjs",
        },
      }),
    );
    await writeFile(path.join(app, ".env"), "UNRELATED=secret-dev\n");
    await writeFile(path.join(app, ".env.build"), "export API_URL=secret-build\n");
    await writeFile(path.join(app, ".env.serve"), "PORT=secret-port\n");
    expect(await warnings(profile)).toEqual(expected);
  });

  it("reports conflicting session keys in Varlock and Bun files without evaluating them", async () => {
    const { root, app, warnings } = await setup();
    await writeConfig(root, {
      name: "studio",
      env: { DATABASE_URL: "secret-project" },
      services: {
        api: { path: "app", run: "varlock run -- node index.js", env: { HOST: "secret-host" } },
        jobs: { proxy: false, run: "bun worker.ts" },
      },
    });
    await writeFile(path.join(app, ".env"), "WORKSPACE_NAME=secret-worktree\n");
    await writeFile(path.join(root, ".env"), "DATABASE_URL=$(touch executed)\nPORT=secret-port\n");
    expect(await warnings()).toEqual([
      'Service "api" already sets HOST. Remove these settings from the shell or configuration so Portless can assign them.',
      'Service "api" also defines WORKSPACE_NAME in its environment files. Keep the inherited session values to avoid worktree conflicts.',
      'Service "jobs" also defines DATABASE_URL in its environment files. Loaders that preserve inherited values use the session settings. Omit developer defaults from Localtree env.',
    ]);
    expect(await readdir(root)).not.toContain("executed");
  });

  it("distinguishes inherited defaults from explicit file overrides across loaders", async () => {
    const { root, app, warnings } = await setup();
    await writeConfig(root, {
      name: "studio",
      env: { AWS_PROFILE: "project-secret" },
      services: {
        web: { path: "app", run: "varlock run -- node app.js" },
        api: { run: "dotenv run -f .env.api --override -- node api.js" },
        jobs: { proxy: false, run: "dotenv -e .env.jobs -- node jobs.js --override" },
      },
    });
    await writeFile(path.join(app, ".env.local"), "AWS_PROFILE=personal-secret\n");
    await writeFile(path.join(root, ".env.api"), "AWS_PROFILE=api-secret\n");
    await writeFile(path.join(root, ".env.jobs"), "AWS_PROFILE=job-secret\n");
    expect(await warnings()).toEqual([
      'Service "web" also defines AWS_PROFILE in its environment files. Loaders that preserve inherited values use the session settings. Omit developer defaults from Localtree env.',
      'Service "api" uses dotenv --override during run. This can replace inherited session values. Check the source of AWS_PROFILE.',
      'Service "jobs" also defines AWS_PROFILE in its environment files. Loaders that preserve inherited values use the session settings. Omit developer defaults from Localtree env.',
    ]);
  });

  it("leaves worker ports, disabled env files and flags after the runner separator alone", async () => {
    const { root, warnings } = await setup();
    await writeConfig(root, {
      name: "studio",
      services: {
        jobs: {
          proxy: false,
          run: "bun --no-env-file worker.ts",
          env: { PORT: "3000", INTERNAL: "test" },
        },
        queue: { proxy: false, run: "dotenvx run -- node worker.cjs --overload --port 8000" },
        mail: { proxy: false, run: "dotenv run node mail.cjs --override" },
      },
    });
    await writeFile(path.join(root, ".env"), "INTERNAL=secret\nPORT=3000\n");
    expect(await warnings()).toEqual([]);
  });

  it("distinguishes service-only Portless overrides from matching project settings", async () => {
    const { root, warnings } = await setup();
    await writeConfig(root, {
      name: "studio",
      env: { PORTLESS_HTTPS: "0", PORTLESS_PORT: "1355" },
      services: {
        api: {
          run: "node api.js",
          env: { PORTLESS_HTTPS: "0", PORTLESS_PORT: "9091" },
        },
      },
    });
    expect(await warnings()).toEqual([
      'Service "api" overrides PORTLESS_PORT. Set shared Portless options in project env so service URLs match the proxy.',
    ]);
  });
});
