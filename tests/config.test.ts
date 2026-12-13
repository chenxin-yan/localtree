import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { Effect, Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { load } from "@localtree/core/config/load";
import { ConfigSchema } from "@localtree/core/config/schema";
import { composeProject } from "@localtree/core/workspace/name";
import { writeConfig, createTempDir } from "@tests/helpers";

const base = { name: "project", run: "echo hello" };

describe("configuration", () => {
  it("does not inherit commands from a package outside the workspace", async () => {
    const parent = await createTempDir();
    const root = path.join(parent, "child");
    await mkdir(root);
    await writeConfig(parent, { name: "parent", run: "echo wrong" });
    await expect(Effect.runPromise(load(root))).rejects.toThrow("Invalid Localtree configuration");
    await writeFile(path.join(root, "localtree.json"), JSON.stringify(base));
    await expect(Effect.runPromise(load(root))).resolves.toMatchObject(base);
  });

  it("prefers localtree.json over conventional files and merges it with package settings", async () => {
    const root = await createTempDir();
    await writeConfig(root, { ...base, env: { ONE: "one", TWO: "old" } });
    await writeFile(path.join(root, "localtree.config.ts"), 'throw new Error("unused config")');
    await writeFile(path.join(root, "localtree.json"), JSON.stringify({ env: { TWO: "two" } }));
    const config = await Effect.runPromise(load(root));
    expect(config.env).toStrictEqual({ ONE: "one", TWO: "two" });
  });

  it("falls back to localtree.config.ts when localtree.json is absent", async () => {
    const root = await createTempDir();
    await writeConfig(root, { ...base, env: { ONE: "one", TWO: "old" } });
    await writeFile(
      path.join(root, "localtree.config.ts"),
      'export default { env: { TWO: "two" } }',
    );
    const config = await Effect.runPromise(load(root));
    expect(config.env).toStrictEqual({ ONE: "one", TWO: "two" });
  });

  it("discovers configuration under .config when the root has no config file", async () => {
    const root = await createTempDir();
    await mkdir(path.join(root, ".config"));
    await writeFile(path.join(root, ".config", "localtree.json"), JSON.stringify(base));
    await expect(Effect.runPromise(load(root))).resolves.toMatchObject(base);
  });

  it("merges programmatic extensions by key and replaces Compose configuration", async () => {
    const root = await createTempDir();
    await writeConfig(root, {
      compose: { files: ["old.yml"] },
      env: { BASE: "base", MODE: "old" },
      hooks: { bootstrap: "old", shutdown: "keep" },
      name: "project",
    });

    const config = await Effect.runPromise(
      load(root, {
        compose: { files: ["new.yml"] },
        env: { MODE: "new" },
        hooks: { bootstrap: "new" },
        run: "echo configured",
      }),
    );

    expect(config).toStrictEqual({
      compose: { files: ["new.yml"], profiles: [] },
      env: { BASE: "base", MODE: "new" },
      hooks: { bootstrap: "new", shutdown: "keep" },
      name: "project",
      run: "echo configured",
    });
    await expect(
      Effect.runPromise(load(root, { env: { WORKSPACE_NAME: "unsafe" }, run: "true" })),
    ).rejects.toThrow("generated and cannot be overridden");
  });

  it.each([
    {
      body: 'module.exports = { name: "project", run: "echo hello" }',
      extension: "js",
    },
    { body: '{ "name": "project", "run": "echo hello" }', extension: "json" },
    {
      body: '{ // config\n "name": "project", "run": "echo hello", }',
      extension: "jsonc",
    },
  ])("loads localtree.config.$extension", async ({ extension, body }) => {
    const root = await createTempDir();
    await writeFile(path.join(root, `localtree.config.${extension}`), body);
    const config = await Effect.runPromise(load(root));
    expect(config.name).toBe("project");
  });

  it.each([
    { name: "../escape" },
    { name: "UPPERCASE" },
    { name: "a".repeat(44) },
    { env: { COMPOSE_PROJECT_NAME: "override" } },
    { env: { PORTLESS_PREFIX: "override" } },
    { env: { WORKSPACE_NAME: "override" } },
    { hooks: { unknown: "true" } },
    { compose: { file: "docker-compose.yml" } },
    { compose: { profiles: [""] } },
    { env: { "bad-name": "value" } },
    { run: "" },
    { unknown: true },
  ])("rejects invalid or conflicting fields: %j", async (override) => {
    const root = await createTempDir();
    await writeConfig(root, { ...base, ...override });
    await expect(Effect.runPromise(load(root))).rejects.toMatchObject({ _tag: "ConfigError" });
  });

  it("accepts the longest name whose linked Compose project fits one DNS label", () => {
    const name = "a".repeat(43);
    expect(Schema.decodeUnknownSync(ConfigSchema)({ ...base, name }).name).toBe(name);
    expect(composeProject({ project: name, root: "/projects/feature" })).toHaveLength(63);
  });
});

describe("service and profile configuration", () => {
  it("promotes the only HTTP service without assigning a hostname to a worker", async () => {
    const root = await createTempDir();
    await writeConfig(root, {
      name: "studio",
      services: { web: "apps/web", worker: { run: "node worker.js", proxy: false } },
    });

    const config = await Effect.runPromise(load(root));
    expect(config.services).toStrictEqual({
      web: { path: "apps/web", primary: true },
      worker: { run: "node worker.js", proxy: false },
    });
  });

  it("keeps an explicit subdomain even when a profile disables every other service", async () => {
    const root = await createTempDir();
    await writeConfig(root, {
      name: "studio",
      compose: {},
      services: { web: { primary: true }, backend: { subdomain: "api" } },
      profiles: { backend: { compose: false, services: { web: false } } },
    });

    const config = await Effect.runPromise(load(root, {}, "backend"));
    expect(config.services).toStrictEqual({ backend: { subdomain: "api" } });
    expect(config.compose).toBeUndefined();
  });

  it("merges only the chosen profile and keeps untouched paths, environments, and hooks", async () => {
    const root = await createTempDir();
    await writeConfig(root, {
      name: "studio",
      env: { SHARED: "yes", MODE: "dev" },
      hooks: { bootstrap: "prepare" },
      services: {
        web: "apps/web",
        api: { path: "apps/api", env: { LOG: "debug", CORS: "${web.url}" } },
      },
      profiles: {
        preview: {
          env: { MODE: "preview" },
          hooks: { shutdown: "clean" },
          services: {
            web: { build: "pnpm build", run: "pnpm preview" },
            api: { env: { LOG: "info" } },
          },
        },
        prod: { env: { NODE_ENV: "production" } },
      },
    });
    const preview = await Effect.runPromise(
      load(
        root,
        {
          services: { api: { run: "node api.js", env: { LOG: "warn" } } },
        },
        "preview",
      ),
    );

    expect(preview).toStrictEqual({
      name: "studio",
      env: { SHARED: "yes", MODE: "preview" },
      hooks: { bootstrap: "prepare", shutdown: "clean" },
      services: {
        web: { path: "apps/web", build: "pnpm build", run: "pnpm preview" },
        api: { path: "apps/api", run: "node api.js", env: { LOG: "warn", CORS: "${web.url}" } },
      },
    });
    const defaults = await Effect.runPromise(load(root));
    expect(defaults.services?.web).toStrictEqual({ path: "apps/web" });
    expect(defaults.env).toStrictEqual({ SHARED: "yes", MODE: "dev" });
  });

  it("supports single-app build and run overrides without changing project identity", async () => {
    const root = await createTempDir();
    await writeConfig(root, {
      name: "studio",
      profiles: { preview: { build: "pnpm build", run: "pnpm preview" } },
    });
    await expect(Effect.runPromise(load(root, {}, "preview"))).resolves.toMatchObject({
      name: "studio",
      build: "pnpm build",
      run: "pnpm preview",
    });
    await expect(Effect.runPromise(load(root, {}, "prod"))).rejects.toThrow(/prod.*preview/u);
  });

  it("applies a programmatic profile over the programmatic base after project overrides", async () => {
    const root = await createTempDir();
    await writeConfig(root, {
      name: "studio",
      services: { web: "apps/web" },
      profiles: { preview: { services: { web: { env: { SOURCE: "package" } } } } },
    });
    await writeFile(
      path.join(root, "localtree.json"),
      JSON.stringify({
        profiles: { preview: { services: { web: { build: "build" } } } },
      }),
    );
    const preview = await Effect.runPromise(
      load(
        root,
        {
          services: { web: { run: "dev" } },
          profiles: { preview: { services: { web: { run: "preview" } } } },
        },
        "preview",
      ),
    );
    expect(preview.services?.web).toStrictEqual({
      build: "build",
      env: { SOURCE: "package" },
      path: "apps/web",
      primary: true,
      run: "preview",
    });
  });

  it("allows a profile to switch from host applications to Compose only", async () => {
    const root = await createTempDir();
    await writeConfig(root, {
      name: "studio",
      services: { web: "apps/web" },
      profiles: { containers: { compose: {}, services: { web: false } } },
    });
    const config = await Effect.runPromise(load(root, {}, "containers"));
    expect(config.compose).toStrictEqual({ files: [], profiles: [] });
    expect(config.services).toBeUndefined();
  });

  it("rechecks hostnames after merging a profile", async () => {
    const root = await createTempDir();
    await writeConfig(root, {
      name: "studio",
      services: { web: { primary: true }, api: "apps/api" },
      profiles: { preview: { services: { api: { primary: true } } } },
    });
    await expect(Effect.runPromise(load(root, {}, "preview"))).rejects.toThrow(/primary/u);
  });

  it.each([
    { services: {} },
    { services: { web: "" } },
    { services: { web: { env: { PORTLESS_PREFIX: "other" } } } },
    { services: { web: { primary: true, subdomain: "home" } } },
    { services: { web: { subdomain: "api" }, api: "apps/api" } },
    { services: { web: { primary: true }, api: { primary: true } } },
    { services: { web: { proxy: false, ready: { http: "/" } } } },
    { services: { web: { ready: { http: "//other-host" } } } },
    { services: { web: { ready: { http: "https://other-host" } } } },
    { services: { web: { ready: { http: "/", log: "started" } } } },
    { services: { web: { ready: { log: "", timeoutMs: 1000 } } } },
    { services: { web: { ready: { log: "started", timeoutMs: 0 } } } },
    { services: { web: { proxy: false, primary: true } } },
    { services: { web: { proxy: false, subdomain: "jobs" } } },
    { services: { web: { subdomain: "api.example" } } },
    { services: { "not a name": {} } },
    { services: { web: { typo: "apps/web" } } },
    { services: { web: "apps/web" }, run: "pnpm dev" },
    { services: { web: "apps/web" }, build: "pnpm build" },
    { profiles: { preview: { name: "other" } } },
    { profiles: { preview: { services: { api: { build: "" } } } } },
  ])("rejects ambiguous or invalid service settings: %j", async (settings) => {
    const root = await createTempDir();
    await writeConfig(root, { name: "studio", ...settings });
    await expect(Effect.runPromise(load(root))).rejects.toMatchObject({ _tag: "ConfigError" });
  });
});
