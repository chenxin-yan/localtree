import { readFile } from "node:fs/promises";
import path from "node:path";

import { Effect, Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { Capture } from "@localtree/core/capture";
import { Compose } from "@localtree/core/compose";
import { ConfigSchema } from "@localtree/core/config/schema";
import type { Executor } from "@localtree/support/process/run";
import { createTempDir } from "@tests/helpers";
import type { FixtureValue } from "@tests/helpers";

const state = { files: ["/tmp/a b.yml"], profiles: ["web"], project: "containers-app-1a2b3c4d" };

const options = { cwd: "/projects/app", env: {} };

function route(hostname: string, pid: number) {
  return { hostname, pid, port: 4500, url: `http://${hostname}` };
}

function teardown(containers: string, routes: Array<object> = []): Executor {
  return async (command) =>
    await Promise.resolve({
      code: 0,
      stderr: "",
      stdout:
        Array.isArray(command) && command.includes("ps") ? containers : JSON.stringify({ routes }),
    });
}

function finish(execute: Executor) {
  return Effect.runPromise(
    Compose.finish(state, options).pipe(Effect.provide(Capture.layer(execute))),
  );
}

describe("managed Compose", () => {
  it("allows Compose-only sessions", () => {
    expect(
      Schema.decodeUnknownSync(ConfigSchema)({ compose: {}, name: "app" }).run,
    ).toBeUndefined();
  });

  it("keeps file and profile arguments intact and pins the project for every command", () => {
    const compose = { files: ["/tmp/a b.yml"], profiles: ["web"], project: "containers-app" };
    expect(Compose.args(compose, "up")).toStrictEqual([
      "compose",
      "-p",
      "containers-app",
      "-f",
      "/tmp/a b.yml",
      "--profile",
      "web",
      "up",
      "-d",
      "--wait",
      "--wait-timeout",
      "120",
    ]);
    expect(Compose.args(compose, "down")).toStrictEqual([
      "compose",
      "-p",
      "containers-app",
      "-f",
      "/tmp/a b.yml",
      "--profile",
      "web",
      "down",
    ]);
  });

  it("tears down from the saved snapshot instead of the current files", () => {
    expect(Compose.args({ ...state, snapshot: "/state/compose.json" }, "down")).toStrictEqual([
      "compose",
      "-p",
      "containers-app-1a2b3c4d",
      "-f",
      "/state/compose.json",
      "--profile",
      "web",
      "down",
    ]);
  });

  it("keeps networks and volumes in the saved model used for teardown", async () => {
    const file = path.join(await createTempDir(), "compose.json");
    const model = {
      services: { app: { image: "app" } },
      volumes: { cache: {} },
      networks: { internal: {} },
    };
    const execute: Executor = async () => ({ code: 0, stderr: "", stdout: JSON.stringify(model) });
    const snapshot = await Effect.runPromise(
      Compose.snapshot(state, file, options).pipe(Effect.provide(Capture.layer(execute))),
    );
    expect(snapshot.snapshot).toBe(file);
    expect(JSON.parse(await readFile(file, "utf8"))).toStrictEqual(model);
  });

  it.each(["", "[]"])("finishes when no containers remain: %j", async (containers) => {
    await expect(finish(teardown(containers))).resolves.toBeUndefined();
  });

  it.each(['[{"ID":"abc"}]', '{"ID":"abc"}\n{"ID":"def"}\n'])(
    "reports remaining containers in array and line output: %j",
    async (containers) => {
      await expect(finish(teardown(containers))).rejects.toThrow("Compose containers remain");
    },
  );

  it("reports remaining routes for this project only", async () => {
    await expect(
      finish(
        teardown("[]", [
          route("web.containers-other-9f8e7d6c.localhost", 0),
          route("api.containers-app-1a2b3c4d.localhost", 1234),
        ]),
      ),
    ).resolves.toBeUndefined();
    await expect(
      finish(teardown("[]", [route("web.containers-app-1a2b3c4d.localhost", 0)])),
    ).rejects.toThrow("Compose routes remain");
  });
});

function inspector(services: FixtureValue, binding = "127.0.0.1:49321"): Executor {
  return async (command) => {
    if (Array.isArray(command) && command.includes("port")) {
      return { code: 0, stderr: "", stdout: binding };
    }
    return {
      code: 0,
      stderr: "",
      stdout: JSON.stringify({ services, networks: { default: {} } }),
    };
  };
}

describe("Compose infrastructure references", () => {
  it("uses a private snapshot for startup and replaces only the referenced TCP binding", async () => {
    const file = path.join(await createTempDir(), "compose.json");
    const udp = { protocol: "udp", target: 514, published: "1234" };
    const web = { image: "web", ports: [{ target: 80, published: "8000" }] };
    const image = "postgres:16";
    const inspect = inspector({
      db: { image, ports: [{ target: 5432, published: "5432", host_ip: "0.0.0.0" }, udp] },
      web,
    });
    const snapshot = await Effect.runPromise(
      Compose.snapshot(state, file, options, ["db"]).pipe(Effect.provide(Capture.layer(inspect))),
    );
    const up = Compose.args(snapshot, "up");
    expect(up).toContain(file);
    expect(up).not.toContain("/tmp/a b.yml");
    expect(JSON.parse(await readFile(file, "utf8"))).toStrictEqual({
      networks: { default: {} },
      services: {
        db: { image, ports: [{ target: 5432, host_ip: "127.0.0.1" }, udp] },
        web,
      },
    });
    const commands: Array<unknown> = [];
    const execute: Executor = async (command, settings) => {
      commands.push(command);
      return await inspect(command, settings);
    };
    const endpoints = await Effect.runPromise(
      Compose.bindings(snapshot, options).pipe(Effect.provide(Capture.layer(execute))),
    );
    expect(endpoints).toStrictEqual({ db: { host: "127.0.0.1", port: "49321" } });
    expect(commands).toStrictEqual([
      [
        "docker",
        "compose",
        "-p",
        state.project,
        "-f",
        file,
        "--profile",
        "web",
        "port",
        "db",
        "5432",
      ],
    ]);
  });

  it.each([
    {},
    { db: { ports: [{ target: 0 }] } },
    { db: { ports: [{ target: 5432, protocol: "udp" }] } },
    { db: { ports: [{ target: 5432 }, { target: 6379 }] } },
    { db: { expose: ["5432", "6379"] } },
    { db: { network_mode: "host", ports: [{ target: 5432 }] } },
  ])("rejects an unavailable or ambiguous service before startup: %j", async (services) => {
    await expect(
      Effect.runPromise(
        Compose.model(state, options, ["db"]).pipe(
          Effect.provide(Capture.layer(inspector(services))),
        ),
      ),
    ).rejects.toThrow(/db/u);
  });

  it("publishes a single exposed TCP port without binding unrelated services", async () => {
    const file = path.join(await createTempDir(), "compose.json");
    const inspect = inspector({
      db: { expose: ["5432/tcp"] },
      cache: { expose: ["6379"] },
    });
    await Effect.runPromise(
      Compose.snapshot(state, file, options, ["db"]).pipe(Effect.provide(Capture.layer(inspect))),
    );
    expect(JSON.parse(await readFile(file, "utf8"))).toStrictEqual({
      networks: { default: {} },
      services: {
        db: { expose: ["5432/tcp"], ports: [{ target: 5432, host_ip: "127.0.0.1" }] },
        cache: { expose: ["6379"] },
      },
    });
  });

  it.each(["", "127.0.0.1:0", "0.0.0.0:34291", "127.0.0.1:73001"])(
    "rejects an unusable loopback binding %j",
    async (binding) => {
      const file = path.join(await createTempDir(), "compose.json");
      const inspect = inspector({ db: { image: "postgres", expose: ["5432"] } }, binding);
      const snapshot = await Effect.runPromise(
        Compose.snapshot(state, file, options, ["db"]).pipe(Effect.provide(Capture.layer(inspect))),
      );
      await expect(
        Effect.runPromise(
          Compose.bindings(snapshot, options).pipe(Effect.provide(Capture.layer(inspect))),
        ),
      ).rejects.toThrow(/db/u);
    },
  );
});
