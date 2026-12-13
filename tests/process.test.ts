import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import path from "node:path";

import { describe, expect, it } from "vite-plus/test";

import { inherit } from "@localtree/support/process/env";
import { Group } from "@localtree/support/process/group";
import { Identity } from "@localtree/support/process/identity";
import { run } from "@localtree/support/process/run";
import { createTempDir } from "@tests/helpers";

describe("process", () => {
  it("requires the original start token even when the PID is live", async () => {
    const identity = await Identity.get(process.pid);
    expect(identity.startToken).toMatch(/\S/u);
    await expect(Identity.matches(identity)).resolves.toBe(true);
    await expect(Identity.matches({ pid: process.pid, startToken: "old-process" })).resolves.toBe(
      false,
    );
  });

  it.runIf(process.platform === "win32")(
    "keeps concurrent Windows identity and tree checks separate and observes child exit",
    async () => {
      const since = Date.now();
      const child = spawn(process.execPath, ["-e", "process.stdin.resume()"], {
        windowsHide: true,
      });
      const exited = once(child, "exit");
      try {
        await once(child, "spawn");
        const pid = child.pid;
        assert.ok(pid);
        const root = { pid, since };
        const [owner, members, current] = await Promise.all([
          Identity.get(process.pid),
          Group.tree(root),
          Identity.get(pid),
        ]);
        expect(owner.startToken).toMatch(/^\d+$/u);
        // Windows can attach additional descendants to a console application.
        expect(members[0]).toBe(pid);
        expect(members).not.toContain(process.pid);
        expect(current.startToken).toMatch(/^\d+$/u);
        expect(current.startToken).not.toBe(owner.startToken);
        child.stdin.end();
        await exited;
        await expect(Identity.get(pid)).resolves.toEqual({ pid });
        await expect(Group.tree(root)).resolves.not.toContain(pid);
        await expect(Identity.matches(owner)).resolves.toBe(true);
      } finally {
        child.kill();
        await exited;
      }
    },
  );

  it("refuses to identify a live process from a PID alone", async () => {
    await expect(Identity.matches({ pid: process.pid })).rejects.toThrow("verify");
  });

  it("matches routes from both managed services and excludes a foreign PID", async () => {
    const services = Array.from({ length: 2 }, () => {
      const groupToken = randomUUID();
      const child = spawn(process.execPath, ["-e", "process.stdin.resume()"], {
        env: { ...process.env, LOCALTREE_PROCESS_TOKEN: groupToken },
        windowsHide: true,
      });
      return { child, groupToken, exited: once(child, "exit") };
    });
    try {
      const identities = await Promise.all(
        services.map(async ({ child, groupToken }) => {
          await once(child, "spawn");
          assert.ok(child.pid);
          return { ...(await Identity.get(child.pid)), groupToken };
        }),
      );
      const pids = identities.map(({ pid }) => pid);
      await expect(Identity.ownedPids(identities, [process.pid, ...pids])).resolves.toEqual(pids);
    } finally {
      for (const { child } of services) {
        child.stdin.end();
      }
      await Promise.all(services.map(({ exited }) => exited));
    }
  });

  it.skipIf(process.platform !== "linux")(
    "recovers a managed process group after its leader has disappeared",
    async () => {
      const root = await createTempDir();
      const groupToken = randomUUID();

      const leader = spawn("/bin/sh", ["-c", "sleep 120 & echo $! > child.pid; wait"], {
        cwd: root,
        detached: true,
        env: { ...process.env, LOCALTREE_PROCESS_TOKEN: groupToken },
        stdio: "ignore",
      });

      assert.notEqual(leader.pid, 0);
      assert.ok(leader.pid !== undefined);
      const { pid } = leader;

      try {
        await expect
          .poll(async () => await readFile(path.join(root, "child.pid"), "utf8"))
          .toMatch(/^\d+/u);
        const descendant = Number(await readFile(path.join(root, "child.pid"), "utf8"));
        const identity = { ...(await Identity.get(pid)), groupToken };
        const exited = once(leader, "exit");
        leader.kill("SIGKILL");
        await exited;
        await Identity.stop(identity);
        await expect
          .poll(async () => {
            const current = await Identity.get(descendant);

            return current.startToken;
          })
          .toBeUndefined();
      } finally {
        try {
          process.kill(-pid, "SIGKILL");
        } catch {
          /* already reaped */
        }
      }
    },
    10_000,
  );

  it.each([
    'process.stdout.write("x".repeat(2*1024*1024))',
    'process.stdout.write("€".repeat(400000))',
    'process.stdout.write("€".repeat(200000)); process.stderr.write("€".repeat(200000))',
  ])("bounds captured stdout and stderr in bytes: %s", async (script) => {
    await expect(
      run([process.execPath, "-e", script], {
        cwd: await createTempDir(),
        env: inherit(),
        shouldCapture: true,
      }),
    ).rejects.toThrow("1 MiB");
  });

  it("preserves multibyte output exactly at the capture limit", async () => {
    const result = await run(
      [process.execPath, "-e", 'process.stdout.write("€".repeat(349525) + "x")'],
      { cwd: await createTempDir(), env: inherit(), shouldCapture: true },
    );

    expect(result.code).toBe(0);
    expect(result.stdout).toBe(`${"€".repeat(349_525)}x`);
    expect(result.stderr).toBe("");
  });

  it("terminates descendants that retain stdout after the root exits", async () => {
    const cwd = await createTempDir();
    const output: Array<string> = [];
    const before = Date.now();

    const script = `
const child = require("node:child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], {
  stdio: "inherit",
});
require("node:fs").writeFileSync("child.pid", String(child.pid));
child.unref();
process.stdout.write("done");
process.exitCode = 4;
`;

    const result = await run([process.execPath, "-e", script], {
      cwd,
      env: inherit(),
      onOutput: (chunk) => {
        output.push(chunk);
      },
    });

    expect(result.code).toBe(4);
    expect(output.join("")).toBe("done");
    expect(Date.now() - before).toBeLessThan(5000);
    const pid = Number(await readFile(path.join(cwd, "child.pid"), "utf8"));
    assert.ok(Number.isInteger(pid) && pid > 0);
    await expect(Identity.get(pid)).resolves.toStrictEqual({ pid });
  }, 7000);

  it.skipIf(process.platform === "win32")(
    "preserves exit codes from signal-terminated commands",
    async () => {
      const result = await run("kill -KILL $$", {
        cwd: await createTempDir(),
        env: inherit(),
      });

      expect(result.code).toBe(137);
    },
  );

  it("reports missing executables and does not start aborted commands", async () => {
    const options = { cwd: await createTempDir(), env: inherit() };
    await expect(run(["does-not-exist-localtree-test"], options)).rejects.toThrow(
      "Unable to execute",
    );
    await expect(run("echo never", { ...options, signal: AbortSignal.abort() })).rejects.toThrow(
      "aborted",
    );
  });
});
