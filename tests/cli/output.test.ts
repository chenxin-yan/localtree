import { readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";

import { describe, expect, it } from "vite-plus/test";

import { invoke, terminal } from "@tests/cli/fixture";
import { createGitRepo, createTempDir, writeConfig } from "@tests/helpers";

describe("cli", () => {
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
});
