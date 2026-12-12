import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { stripVTControlCharacters } from "node:util";

import { execa } from "execa";
import { describe, expect, it } from "vite-plus/test";

import { App } from "@localtree/cli/app";
import { Cli, CliArgs, createGitRepo, createTempDir, writeConfig } from "@tests/helpers";

async function invoke(args: Array<string>, cwd: string, state?: string) {
  return await execa(process.execPath, [...CliArgs, ...args], {
    cwd,
    env: {
      LOCALTREE_STATE_DIR: state ?? (await createTempDir()),
      NO_COLOR: "1",
      TSX_TSCONFIG_PATH: path.resolve("tsconfig.json"),
    },
    reject: false,
  });
}

async function parse(argv: Array<string>) {
  const stdout: Array<string> = [];
  const stderr: Array<string> = [];
  const previous = process.exitCode;
  try {
    const exitCode = await App.execute({
      argv,
      io: { stdout: (text) => stdout.push(text), stderr: (text) => stderr.push(text) },
    });
    return { exitCode, stdout: stdout.join("\n"), stderr: stderr.join("\n") };
  } finally {
    // Crust sets the process exit code on parse errors.
    process.exitCode = previous;
  }
}

async function terminal(args: Array<string>, cwd: string, columns = 80) {
  return await execa(
    process.execPath,
    [
      ...CliArgs.slice(0, -1),
      "--input-type=module",
      "-e",
      `for (const stream of [process.stdout, process.stderr]) {
        Object.defineProperties(stream, { isTTY: { value: true }, columns: { value: ${columns} } });
      }
      await import(process.argv[1]);`,
      pathToFileURL(Cli).href,
      ...args,
    ],
    {
      cwd,
      env: {
        CI: "false",
        NO_COLOR: "1",
        FORCE_COLOR: undefined,
        LOCALTREE_STATE_DIR: await createTempDir(),
        TSX_TSCONFIG_PATH: path.resolve("tsconfig.json"),
      },
    },
  );
}

describe("cli", () => {
  it("ignores installed dependencies even before a project has a gitignore", async () => {
    const root = await createGitRepo();
    const scripts = { dev: "vite", build: "vite build", preview: "vite preview" };
    await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "studio", scripts }));
    const dependency = path.join(root, "node_modules", "vendor");
    await mkdir(dependency, { recursive: true });
    await writeFile(path.join(dependency, "package.json"), JSON.stringify({ scripts }));
    const result = await invoke(["init", "--json"], root);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toStrictEqual({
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
    expect(await readFile(configFile, "utf8")).toBe('{"name":"keep"}');
  }, 15_000);

  it("runs the selected profile with its environment and preserves partial output", async () => {
    const root = await createGitRepo();
    await writeConfig(root, {
      name: "project",
      run: "exit 9",
      profiles: {
        preview: { env: { MODE: "preview" }, run: "node serve.cjs" },
      },
    });
    await writeFile(
      path.join(root, "serve.cjs"),
      String.raw`process.stdout.write(process.env.MODE + "\npartial")`,
    );
    const result = await invoke(["start", "preview"], root);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stdout).toBe("preview\npartial");
  });

  it("checks a named profile without running it", async () => {
    const root = await createGitRepo();
    const command = "node -e \"require('node:fs').writeFileSync('ran', '')\"";
    await writeConfig(root, {
      name: "project",
      profiles: { preview: { run: command } },
    });
    const result = await invoke(["doctor", "preview"], root);
    expect(result.exitCode, result.stderr).toBe(0);
    const view = stripVTControlCharacters((await terminal(["doctor", "preview"], root)).stdout);
    expect(view).toContain("Node.js");
    expect(view).toContain("Profile Preview");
    expect(await readdir(root)).not.toContain("ran");
    const invalid = await invoke(["doctor", "missing"], root);
    expect(invalid.exitCode).toBe(1);
    expect(invalid.stderr).toContain("missing");
  });

  it("lists and reads guides from the installed CLI without creating project or state files", async () => {
    const root = await createTempDir();
    const state = await createTempDir();
    const list = await invoke(["skills"], root, state);
    expect(list.exitCode, list.stderr).toBe(0);
    expect(list.stdout).toContain("localtree skills get core");
    const explicit = await invoke(["skills", "list"], root, state);
    expect(explicit.stdout).toBe(list.stdout);

    const version = await invoke(["--version"], root, state);
    const guides = [
      ["core", "localtree status"],
      ["setup", "package.json"],
      ["services", "${api.url}"],
      ["compose", "localtree exec docker compose ps"],
      ["recovery", "localtree stop"],
    ] as const;
    const result = await invoke(["skills", "get", ...guides.map(([name]) => name)], root, state);
    expect(result.exitCode, result.stderr).toBe(0);
    const sections = result.stdout.split(/(?=^# localtree v)/mu);
    expect(sections).toHaveLength(guides.length);
    for (const [index, [name, expected]] of guides.entries()) {
      expect(list.stdout).toContain(name);
      expect(sections[index]).toContain(`# ${version.stdout} — ${name}`);
      expect(sections[index]).toContain(expected);
    }
    await expect(readdir(root)).resolves.toStrictEqual([]);
    await expect(readdir(state)).resolves.toStrictEqual([]);
  }, 15_000);

  it("fits the guide list in a narrow terminal and leaves guide Markdown unframed", async () => {
    const columns = 42;
    const root = await createTempDir();
    const list = stripVTControlCharacters((await terminal(["skills"], root, columns)).stdout);
    expect(list).toMatch(/Localtree\s+Skills/u);
    expect(list).toContain("localtree skills get core");
    expect(Math.max(...list.split("\n").map((line) => line.length))).toBeLessThanOrEqual(columns);
    const guide = await terminal(["skills", "get", "core"], root, columns);
    expect(guide.stdout).toMatch(/^# localtree v/u);
  });

  it("title-cases session labels without changing service keys, log text or redirected names", async () => {
    const root = await createGitRepo();
    await writeConfig(root, {
      name: "studio",
      profiles: { preview: {} },
      services: { "web-api": { proxy: false, run: "node app.cjs" } },
    });
    await writeFile(
      path.join(root, "app.cjs"),
      'console.log(process.env.WORKSPACE_NAME + ".localhost")',
    );
    const args = ["start", "preview"];
    const view = stripVTControlCharacters((await terminal(args, root)).stderr);
    expect(view).toMatch(/Localtree\s+Start/u);
    expect(view).toContain("Studio  ·  Preview");
    expect(view).toMatch(/Web-API\s+Worker/u);
    expect(view).toContain("Application Logs");
    expect(view).toContain("[web-api] studio.localhost");
    const plain = await invoke(args, root);
    expect(plain.stderr).toContain("studio  ·  preview");
    expect(plain.stderr).toMatch(/web-api\s+Worker/u);
    expect(plain.stdout).toContain("[web-api] studio.localhost");
  });

  it("keeps redirected application output separate from session progress and failures", async () => {
    const root = await createGitRepo();
    await writeFile(
      path.join(root, "app.cjs"),
      'process.stdout.write("only app output"); process.exitCode = 7;',
    );
    await writeConfig(root, { name: "project", run: "node app.cjs" });
    const result = await invoke(["start"], root);
    expect(result.exitCode).toBe(7);
    expect(result.stdout).toBe("only app output");
    expect(result.stderr).toContain("node app.cjs");
    expect(result.stderr).toContain("code 7");
    expect(result.stderr).not.toContain("only app output");
  });

  it("keeps redirected status readable and stop progress off stdout", async () => {
    const root = await createGitRepo();
    const status = await invoke(["status"], root);
    expect(status.exitCode).toBe(0);
    expect(status.stdout).toContain("No active session");
    expect(status.stdout).toContain("localtree start");
    expect(status.stdout).not.toMatch(/[┌│└◆◇●]/u);
    expect(status.stderr).toBe("");
    const stopped = await invoke(["stop"], root);
    expect(stopped.exitCode).toBe(0);
    expect(stopped.stdout).toBe("");
    expect(stopped.stderr).toBe("No active session.");
  });

  it("reports a missing worktree or invalid project settings in doctor", async () => {
    const outside = await invoke(["doctor"], await createTempDir());
    expect(outside.exitCode).toBe(1);
    expect(outside.stdout + outside.stderr).toContain("Git working tree");

    const root = await createGitRepo();
    await writeConfig(root, { name: "Invalid" });
    const invalid = await invoke(["doctor"], root);
    expect(invalid.exitCode).toBe(1);
    expect(invalid.stderr).toContain("Invalid Localtree configuration");
    expect(invalid.stderr).toContain("failed");
    expect(invalid.stdout).not.toMatch(/[┌│└◆◇●]/u);
  });

  it("reports unknown guides without printing partial instructions", async () => {
    const result = await invoke(["skills", "get", "core", "missing"], await createTempDir());
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("missing");
    expect(result.stdout).toBe("");
  });

  it.each([{ args: [] }, { args: ["--help"] }, { args: ["-h"] }])(
    "shows available commands outside a Git workspace for $args",
    async ({ args }) => {
      const result = await invoke(args, await createTempDir());
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain("localtree <command>");

      for (const command of [
        "init",
        "start",
        "stop",
        "status",
        "list",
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

  it.each(["--version", "-v"])(
    "reports the package version without loading a workspace for %s",
    async (flag) => {
      const result = await invoke([flag], await createTempDir());
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toMatch(/^localtree v\d+\.\d+\.\d+$/u);
      expect(result.stderr).toBe("");
    },
  );

  it.each(["init", "start", "stop", "status", "list", "prune", "run", "doctor", "skills"])(
    "shows %s help without running the command",
    async (command) => {
      const result = await parse([command, "--help"]);
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain(`localtree ${command}`);
      expect(result.stderr).toBe("");
    },
  );

  it.each([
    { args: ["unknown"], error: "Unknown command" },
    { args: ["--unknown"], error: "Unknown flag" },
    { args: ["start", "--unknown"], error: "Unknown flag" },
  ])("rejects $args during parsing", async ({ args, error }) => {
    const result = await parse(args);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(error);
    expect(result.stdout).toBe("");
  });

  it.each([
    { args: ["exec"], error: "Usage: localtree exec <command...>" },
    { args: ["exec", "--"], error: "Usage: localtree exec <command...>" },
    { args: ["exec", "--help"], error: "No active Localtree session" },
    { args: ["exec", "--version"], error: "No active Localtree session" },
  ])("rejects $args with a nonzero exit status", async ({ args, error }) => {
    const root = await createGitRepo();
    await writeConfig(root, { name: "project", run: "node app.cjs" });
    const result = await invoke(args, root);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(error);
    expect(result.stdout).toBe("");
  });
});
