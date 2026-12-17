import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";

import { captureExecute } from "crustjs/testing";
import { Effect } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { App } from "@localtree/cli/app";
import { Init } from "@localtree/core/init";
import { invoke, terminal } from "@tests/cli/fixture";
import { createGitRepo, createTempDir, writeConfig } from "@tests/helpers";

describe("cli", () => {
  it("ignores installed dependencies even before a project has a gitignore", async () => {
    const root = await createGitRepo();
    const scripts = { dev: "vite", build: "vite build", preview: "vite preview" };
    await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "studio", scripts }));
    const dependency = path.join(root, "node_modules", "vendor");
    await mkdir(dependency, { recursive: true });
    await writeFile(path.join(dependency, "package.json"), JSON.stringify({ scripts }));
    const result = await Effect.runPromise(Init.discover(root));
    expect(result.config).toStrictEqual({
      name: "studio",
      profiles: { preview: { build: "npm run build", run: "npm run preview" } },
    });
  });

  it("proposes a web and API preview without exposing .env values or replacing project files", async () => {
    const root = await createGitRepo();
    const manifest = JSON.stringify({
      name: "@company/studio",
      packageManager: "pnpm@12.16.1",
      scripts: { dev: "turbo dev" },
    });
    await writeFile(path.join(root, "package.json"), manifest);
    for (const app of ["web", "api"]) {
      const dir = path.join(root, "apps", app);
      await mkdir(dir, { recursive: true });
      const scripts =
        app === "web"
          ? { dev: "vite", build: "vite build", preview: "vite preview" }
          : { dev: "node index.js" };
      await writeFile(path.join(dir, "package.json"), JSON.stringify({ scripts }));
    }
    await writeFile(path.join(root, "apps/web/package-lock.json"), "{}");
    await writeFile(
      path.join(root, "apps/web/.env.example"),
      "VITE_API_URL=private-value\nTOKEN=private-value",
    );
    const preview = await invoke(["init", "--json"], root);
    expect(preview.exitCode, preview.stderr).toBe(0);
    expect(preview.stdout).not.toContain("private-value");
    const config: unknown = JSON.parse(preview.stdout);
    expect(config).toMatchObject({
      name: "studio",
      services: {
        web: { path: "apps/web", primary: true, env: { VITE_API_URL: "${api.url}" } },
        api: { path: "apps/api" },
      },
      profiles: {
        preview: { services: { web: { build: "npm run build", run: "npm run preview" } } },
      },
    });
    expect(await readdir(root)).not.toContain("localtree.json");
    const saved = await invoke(["init", "--yes"], root);
    expect(saved.exitCode, saved.stderr).toBe(0);
    expect(await readFile(path.join(root, "package.json"), "utf8")).toBe(manifest);
    const configFile = path.join(root, "localtree.json");
    expect(JSON.parse(await readFile(configFile, "utf8"))).toStrictEqual(config);
    await writeFile(configFile, '{"name":"keep"}');
    expect((await invoke(["init", "--yes"], root)).exitCode).toBe(1);
    const existing = await invoke(["init", "--json"], root);
    expect(existing.exitCode).toBe(1);
    expect(existing.stdout).toBe("");
    expect(existing.stderr).toContain("already has Localtree settings");
    expect(await readFile(configFile, "utf8")).toBe('{"name":"keep"}');
  }, 15_000);

  it("checks a named profile without running it", async () => {
    const root = await createGitRepo();
    const command = "node -e \"require('node:fs').writeFileSync('ran', '')\"";
    await writeConfig(root, {
      name: "project",
      profiles: { preview: { run: command } },
    });
    const [result, invalid] = await Promise.all([
      terminal(["doctor", "preview"], root),
      invoke(["doctor", "missing"], root),
    ]);
    expect(result.exitCode, result.stderr).toBe(0);
    const view = stripVTControlCharacters(result.stdout);
    expect(view).toContain("Node.js");
    expect(view).toContain("Profile Preview");
    expect(await readdir(root)).not.toContain("ran");
    expect(invalid.exitCode).toBe(1);
    expect(invalid.stderr).toContain("missing");
  });

  it("reports a missing worktree or invalid project settings in doctor", async () => {
    const [outsideDir, root] = await Promise.all([createTempDir(), createGitRepo()]);
    await writeConfig(root, { name: "Invalid" });
    const [outside, invalid] = await Promise.all([
      invoke(["doctor"], outsideDir),
      invoke(["doctor"], root),
    ]);
    expect(outside.exitCode).toBe(1);
    expect(outside.stdout + outside.stderr).toContain("Git working tree");
    expect(invalid.exitCode).toBe(1);
    expect(invalid.stderr).toContain("Invalid Localtree configuration");
    expect(invalid.stderr).toContain("failed");
    expect(invalid.stdout).not.toMatch(/[┌│└◆◇●]/u);
  });

  it("reads guide names after the option separator", async () => {
    const result = await captureExecute(App, ["skill", "get", "--", "core"]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("localtree status");
    expect(result.stderr).toBe("");
  });

  it("reports unknown guides without printing partial instructions", async () => {
    const result = await captureExecute(App, ["skills", "get", "core", "missing"]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("missing");
    expect(result.stdout).toBe("");
  });

  it.each([{ args: [] }, { args: ["--help"] }, { args: ["-h"] }])(
    "shows available commands for $args",
    async ({ args }) => {
      const result =
        args[0] === "--help"
          ? await invoke(args, await createTempDir())
          : await captureExecute(App, args);
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain("localtree <command>");

      for (const command of [
        "init",
        "start",
        "stop",
        "status",
        "list",
        "logs",
        "prune",
        "run",
        "exec",
        "doctor",
        "skills",
      ]) {
        expect(result.stdout).toContain(command);
      }

      expect(result.stdout).toContain("https://github.com/gerardsoftware/localtree");
      expect(result.stderr).toBe("");
    },
  );

  it.each(["--version", "-v"])("reports the package version for %s", async (flag) => {
    const result = await invoke([flag], await createTempDir());
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toMatch(/^localtree v\d+\.\d+\.\d+$/u);
    expect(result.stderr).toBe("");
  });

  it.each(["init", "start", "stop", "status", "list", "logs", "prune", "run", "doctor", "skills"])(
    "shows %s help without running the command",
    async (command) => {
      const result = await captureExecute(App, [command, "--help"]);
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain(`localtree ${command}`);
      expect(result.stderr).toBe("");
    },
  );

  it.each([
    { command: "init", flags: ["--no-json", "--no-yes"] },
    { command: "start", flags: ["--no-detach", "--no-expose", "--no-verbose"] },
    { command: "stop", flags: ["--no-all", "--no-volumes"] },
  ])("accepts negated $command flags", async ({ command, flags }) => {
    const result = await captureExecute(App, [command, ...flags, "--help"]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stdout).toContain(`localtree ${command}`);
  });

  it.each([
    { args: ["unknown"], error: "Unknown command" },
    { args: ["--unknown"], error: "Unknown flag" },
    { args: ["start", "--unknown"], error: "Unknown flag" },
    { args: ["run", "--", "--help"], error: "Missing required argument" },
  ])("rejects $args during parsing", async ({ args, error }) => {
    const result = await captureExecute(App, args);
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain(error);
    expect(result.stdout).toBe("");
  });

  it.each([
    { args: ["exec"], error: "Usage: localtree exec <command...>" },
    { args: ["exec", "--"], error: "Usage: localtree exec <command...>" },
    { args: ["exec", "--help"], error: "No active Localtree session" },
    { args: ["exec", "--version"], error: "No active Localtree session" },
    { args: ["exec", "--unknown"], error: "No active Localtree session" },
  ])("rejects $args with a nonzero exit status", async ({ args, error }) => {
    const root = await createGitRepo();
    await writeConfig(root, { name: "project", run: "node app.cjs" });
    const result = await invoke(args, root);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(error);
    expect(result.stdout).toBe("");
  });
});
