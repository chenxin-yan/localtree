import { Effect } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { Capture } from "@localtree/core/capture";
import { Portless } from "@localtree/core/portless";
import type { Executor } from "@localtree/support/process/run";

function reporting(stdout: string, code = 0): Executor {
  return async () => await Promise.resolve({ code, stderr: "", stdout });
}

const options = { cwd: "/projects/app", env: {} };

function check(execute: Executor, env: Record<string, string> = {}) {
  return Effect.runPromise(
    Portless.check({ ...options, env }).pipe(Effect.provide(Capture.layer(execute))),
  );
}

describe("Portless version check", () => {
  it.each(["0.18.1", "portless v0.18.2", "0.19.0", "1.0.0"])(
    "accepts supported version %s",
    async (version) => {
      await expect(check(reporting(version))).resolves.toBe(version.replace("portless v", ""));
    },
  );

  it.each([
    { code: 0, stdout: "0.18.0" },
    { code: 0, stdout: "0.9.9" },
    { code: 0, stdout: "unknown" },
    { code: 127, stdout: "0.18.1" },
  ])("rejects missing or unsupported Portless: %j", async ({ code, stdout }) => {
    await expect(check(reporting(stdout, code))).rejects.toThrow(
      "Install Portless 0.18.1 or newer",
    );
  });

  it.each(["0", "false", "skip"])("rejects PORTLESS=%s", async (value) => {
    await expect(check(reporting("0.18.1"), { PORTLESS: value })).rejects.toThrow(
      "PORTLESS must be enabled",
    );
  });
});

describe("Portless route discovery", () => {
  it("rejects malformed route URLs before displaying them", async () => {
    const result = JSON.stringify({
      routes: [{ hostname: "app.localhost", pid: 0, port: 4500, url: "invalid" }],
    });
    const routes = Portless.list(options).pipe(Effect.provide(Capture.layer(reporting(result))));
    await expect(Effect.runPromise(routes)).rejects.toThrow("url");
  });
});
