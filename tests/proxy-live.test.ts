import { writeFile } from "node:fs/promises";
import path from "node:path";

import { expect, it, vi } from "vite-plus/test";

import { createGitRepo, writeConfig } from "@tests/helpers";
import { createLiveProxy } from "@tests/live-proxy";

it.skipIf(process.env.LOCALTREE_TEST_LIVE !== "1")(
  "keeps a cold Portless proxy alive through bootstrap, routing and shutdown",
  async () => {
    const root = await createGitRepo();
    const { port, run, read, stopProxy } = await createLiveProxy();
    const proxy = `http://127.0.0.1:${port}`;
    const url = `http://probe.localhost:${port}`;
    await writeConfig(root, {
      name: "probe",
      // Check before the service wrapper can start a replacement for a reaped proxy.
      hooks: { bootstrap: `curl -sS --noproxy "*" --max-time 5 --head ${proxy}` },
      services: { web: { run: "node server.cjs" } },
    });
    await writeFile(
      path.join(root, "server.cjs"),
      'require("node:http").createServer((req,res) => res.end(process.env.PORTLESS_URL)).listen(Number(process.env.PORT), "127.0.0.1")',
    );

    let output: string | undefined;
    const owner = run(root, "start").then(({ stderr, stdout }) => {
      output = stderr + stdout;
    });
    try {
      await vi.waitUntil(
        async () => {
          if (output !== undefined) {
            throw new Error(`Session exited before routing succeeded.\n${output}`);
          }
          return (await read("probe")) === url;
        },
        { timeout: 45_000, interval: 250 },
      );
      const stopped = await run(root, "stop");
      expect(stopped.exitCode, stopped.stderr).toBe(0);
      await owner;
      expect(output).toContain(url);
      const response = await fetch(proxy, { method: "HEAD", signal: AbortSignal.timeout(5000) });
      expect(response.headers.get("x-portless")).toBe("1");
    } finally {
      if (output === undefined) {
        await run(root, "stop");
        await owner;
      }
      await stopProxy(root);
    }
  },
  90_000,
);
