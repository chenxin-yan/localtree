import assert from "node:assert/strict";
import { readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { Schema } from "effect";
import { describe, expect, it, vi } from "vite-plus/test";

import { Api } from "@tests/api/fixture";
import { writeExecutable } from "@tests/helpers";
import {
  createFixture,
  launch,
  sleepCommand,
  stopOwner,
  waitUntil,
} from "@tests/lifecycle/fixture";
import { inspectStatus } from "@tests/lifecycle/status";

describe("lifecycle", () => {
  it("shows only the current session's host URLs and refreshes them without reloading config", async () => {
    const f = await createFixture({ env: { PORTLESS_STATE_DIR: "saved-state" } });
    await writeFile(
      path.join(f.root, "run.cjs"),
      `
      require("node:fs").writeFileSync("app.pid", String(process.pid));
      setInterval(() => {}, 1000);
    `,
    );
    await writeExecutable(
      f.bin,
      "portless",
      `
      const fs = require("node:fs");
      if (process.argv.slice(2).join(" ") !== "list --json" || process.env.PORTLESS_STATE_DIR !== "saved-state") process.exit(2);
      const pid = Number(fs.readFileSync("app.pid", "utf8"));
      const route = (name, owner) => ({
        hostname: name + ".test", pid: owner, port: 8021, url: "https://" + name + ".test:8443"
      });
      const routes = [route("project.foreign", process.pid), route("project.alias", 0)];
      if (fs.existsSync("published")) routes.push(route("project.web", pid), route("project.api", pid), route("project.web", pid));
      console.log(JSON.stringify({routes}));
    `,
    );
    vi.stubEnv("LOCALTREE_STATE_DIR", f.state);
    // Wait for the worker's startup acknowledgement before checking the app's own readiness.
    await new Api.Localtree(f.root).run(async () => {
      await waitUntil(async () => (await readdir(f.root)).includes("app.pid"));
      await rm(path.join(f.root, "package.json"));
      const empty = await inspectStatus(f.root, f.env);
      expect(empty.code, empty.output).toBe(0);
      expect(empty.output).toContain("No application URLs");
      expect(empty.output).not.toContain("https://");
      await writeFile(path.join(f.root, "published"), "");
      const info = await inspectStatus(f.root, { ...f.env, PORTLESS_STATE_DIR: "wrong" });
      expect(info.code, info.output).toBe(0);
      expect(info.output).toContain("https://project.web.test:8443");
      expect(info.output).toContain("https://project.api.test:8443");
      expect(info.output.match(/https:\/\//gu)).toHaveLength(2);
      expect(info.output).not.toContain("portless list");
      const listed = await launch(f.bin, f.env, ["list"]).done;
      expect(listed.code, listed.output).toBe(0);
      expect(listed.output).toContain("https://project.web.test:8443");
      expect(listed.output).toContain("https://project.api.test:8443");
      expect(listed.output).not.toMatch(/project\.(?:foreign|alias)/u);
    });
    await expect(f.store.read()).resolves.toBeUndefined();
  }, 25_000);

  it.skipIf(process.platform === "win32")(
    "does not launch exec after SIGTERM during session lookup",
    async () => {
      const f = await createFixture({ run: sleepCommand(60) });
      vi.stubEnv("LOCALTREE_STATE_DIR", f.state);
      await new Api.Localtree(f.root).run(async () => {
        await writeExecutable(
          f.bin,
          "git",
          `process.kill(process.ppid, "SIGTERM");
        console.log(process.cwd());
        console.log(".git");
        console.log(".git");`,
        );
        const result = await launch(f.root, f.env, ["exec", "node", "-p", "'launched'"]).done;
        expect(result).toStrictEqual({ code: 143, output: "" });
      });
    },
  );

  it("starts, rejects duplicates, reuses exact values for exec, and reports status", async () => {
    const f = await createFixture();
    const owner = launch(f.root, f.env, ["start"]);
    await waitUntil(async () => {
      const session = await f.store.read();

      return session?.status === "running";
    }, owner.output);
    const session = await f.store.read();
    assert.ok(session);
    await waitUntil(async () => {
      try {
        const response = await fetch(`http://127.0.0.1:${f.env.WEB_PORT}`);

        return response.ok;
      } catch {
        return false;
      }
    });
    const response2 = await fetch(`http://127.0.0.1:${f.env.WEB_PORT}`);
    await expect(response2.text()).resolves.toBe(f.env.MESSAGE);
    const duplicate = await launch(f.root, f.env, ["start"]).done;
    expect(duplicate.code).toBe(1);
    expect(duplicate.output).toContain("already running");
    const [info, checked] = await Promise.all([
      launch(f.root, f.env, ["status"]).done,
      launch(f.root, f.env, ["doctor"]).done,
    ]);
    expect(info.output).toContain("running");
    expect(info.output).toContain("Status");
    expect(info.code).toBe(0);
    expect(info.output).toContain("Application URLs unavailable");
    expect(info.output).not.toContain("portless list");
    expect(checked.code, checked.output).toBe(0);
    expect(checked.output).toContain("running");
    expect(checked.output).not.toContain("Docker");
    expect(checked.output).toContain("optional");
    await Promise.all(
      [[], ["--"]].map(async (separator) => {
        // Values inherited at startup must not override the shell that runs exec.
        const executed = await launch(f.root, { ...f.env, FROM_URL: "from-exec-shell" }, [
          "exec",
          ...separator,
          "node",
          "-e",
          "console.log(JSON.stringify({port:process.env.WEB_PORT,url:process.env.FROM_URL,args:process.argv.slice(1)}));process.exit(7)",
          "space value",
          "",
          "--help",
          "--version",
          "--unknown=value",
          "--",
          "-x",
        ]).done;

        expect({
          code: executed.code,
          env: Schema.decodeUnknownSync(Schema.Json)(JSON.parse(executed.output)),
        }).toStrictEqual({
          code: 7,
          env: {
            args: ["space value", "", "--help", "--version", "--unknown=value", "--", "-x"],
            port: f.env.WEB_PORT,
            url: "from-exec-shell",
          },
        });
      }),
    );
    await expect(stopOwner(f.store, owner)).resolves.toMatchObject({ code: 143 });
  }, 25_000);
});
