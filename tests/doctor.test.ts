import { realpath, writeFile } from "node:fs/promises";
import path from "node:path";

import { Effect } from "effect";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { Capture } from "@localtree/core/capture";
import { doctor } from "@localtree/core/doctor";
import type { Executor } from "@localtree/support/process/run";
import { Silent, Terminal } from "@localtree/support/ui";
import { createGitRepo, createTempDir, writeConfig } from "@tests/helpers";

function probes(git = "2.45.1", portless = "0.18.1"): Executor {
  return async (command) => {
    const name = Array.isArray(command) ? command.join(" ") : command;
    if (name === "git --version") {
      return { code: 0, stdout: `git version ${git}`, stderr: "" };
    }
    if (name === "portless --version" && portless) {
      return { code: 0, stdout: portless, stderr: "" };
    }
    if (name.startsWith("docker ")) {
      return { code: 1, stderr: "private-value", stdout: "" };
    }
    throw new Error(`Cannot find ${name}`);
  };
}

async function check(root: string, execute: Executor, profile?: string) {
  vi.stubEnv("LOCALTREE_STATE_DIR", await createTempDir());
  const errors: Array<string> = [];
  const warnings: Array<string> = [];
  const panels: Record<string, string> = {};
  const messages: Array<string> = [];
  const record = (message: string) => messages.push(message);
  const code = await Effect.runPromise(
    doctor(root, profile).pipe(
      Effect.provide(Capture.layer(execute)),
      Effect.provideService(Terminal, {
        ...Silent,
        success: record,
        info: record,
        end: record,
        error: (message) => errors.push(message),
        warn: (message) => warnings.push(message),
        panel: (_, fields) => Object.assign(panels, fields),
      }),
    ),
  );
  return { code, errors, warnings, panels, messages };
}

describe("doctor", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("reports unsupported Git and missing Portless even outside a worktree", async () => {
    const result = await check(await createTempDir(), probes("2.30.9", ""));
    expect(result.code).toBe(1);
    expect(result.errors).toEqual([
      "Found Git 2.30.9. Install Git 2.31 or newer and make sure git is on PATH.",
      "Install Portless with `npm install --global portless` and check your PATH.",
    ]);
  });

  it("reports missing dev scripts and outdated Portless together without requiring Docker", async () => {
    const root = await realpath(await createGitRepo());
    await writeConfig(root, { name: "project" });
    const result = await check(root, probes("2.45.1", "0.18.0"));
    expect(result.code).toBe(1);
    expect(result.errors).toEqual([
      `Add a dev script to ${path.join(root, "package.json")} or set run for "project".`,
      "Install Portless 0.18.1 or newer before starting this session (found 0.18.0)",
    ]);
    expect(result.panels).toEqual({ "Node.js": process.version, Git: "2.45.1" });
  });

  it("continues Docker and Compose checks after Portless fails without leaking stderr", async () => {
    const root = await createGitRepo();
    await writeConfig(root, { name: "project", compose: { files: ["compose.yml"] } });
    vi.stubEnv("PORTLESS", "0");
    const result = await check(root, probes());
    expect(result.code).toBe(1);
    expect(result.errors).toEqual([
      "PORTLESS must be enabled for managed sessions",
      "Check that Docker is running and `docker info` succeeds.",
      "Install Docker Compose and verify `docker compose version`.",
    ]);
    expect(JSON.stringify(result)).not.toContain("private-value");
  });

  it.each([
    { profile: undefined, code: 0 },
    { profile: "preview", code: 1 },
    { profile: "workspace", code: 0 },
  ])("checks the selected scripts and port for profile $profile", async ({ profile, code }) => {
    vi.stubEnv("PORTLESS", "1");
    for (const key of ["PORT", "HOST", "PORTLESS_URL"]) {
      vi.stubEnv(key, undefined);
    }
    const root = await realpath(await createGitRepo());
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
    const result = await check(root, probes(), profile);
    expect(result.code).toBe(code);
    expect(result.errors).toEqual(
      profile === "preview"
        ? [`Service "studio" needs a "preview" script in ${root}/package.json.`]
        : [],
    );
    expect(result.warnings).toEqual(
      profile
        ? []
        : [
            'Service "studio" specifies port 5173. Allow Portless to assign the port to avoid worktree conflicts.',
            'Service "studio" also defines HOST in its environment files. Keep the inherited session values to avoid worktree conflicts.',
          ],
    );
    expect(JSON.stringify(result)).not.toContain("secret-host");
  });
});
