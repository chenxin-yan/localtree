import { Effect, Result } from "effect";

import { Capture } from "@localtree/core/capture";
import { Compose, ComposeBindingError } from "@localtree/core/compose";
import { load } from "@localtree/core/config/load";
import { environmentWarnings } from "@localtree/core/diagnostics";
import { Portless } from "@localtree/core/portless";
import { Services } from "@localtree/core/services";
import { Store } from "@localtree/core/session/store";
import { variables } from "@localtree/core/workspace/env";
import { Workspaces } from "@localtree/core/workspace/resolve";
import { io } from "@localtree/support/io";
import { inherit } from "@localtree/support/process/env";
import type { ExecutionOptions } from "@localtree/support/process/run";
import { Terminal } from "@localtree/support/ui";

const MinimumNode = 24;
const CheckTimeout = 15_000;

const probe = Effect.fn("Doctor.probe")(function* (
  command: Array<string>,
  options: ExecutionOptions,
  remedy: string,
) {
  const execute = yield* Capture;
  const result = yield* execute(command, {
    ...options,
    signal: AbortSignal.timeout(CheckTimeout),
  }).pipe(Effect.mapError(() => new Error(remedy)));
  const version = /\b(?:v)?(\d+\.\d+(?:\.\d+)?)/u.exec(result.stdout)?.[1];
  if (result.code || !version) {
    return yield* Effect.fail(new Error(remedy));
  }
  return version;
});

const gitVersion = Effect.fn("Doctor.gitVersion")(function* (options: ExecutionOptions) {
  const remedy = "Install Git 2.31 or newer and make sure git is on PATH.";
  const version = yield* probe(["git", "--version"], options, remedy);
  const [major = 0, minor = 0] = version.split(".").map(Number);
  if (major < 2 || (major === 2 && minor < 31)) {
    return yield* Effect.fail(new Error(`Found Git ${version}. ${remedy}`));
  }
  return version;
});

const session = Effect.fn("Doctor.session")(function* (store: Store) {
  const ui = yield* Terminal;
  const current = yield* io(() => store.read());
  if (!current) {
    return "No active session.";
  }
  if (!(yield* io(() => Store.alive(current)))) {
    return yield* Effect.fail(
      new Error("Unfinished cleanup. Run `localtree stop` in this worktree."),
    );
  }
  return `Session ${ui.label(current.status)} (PID ${current.pid})`;
});

export const doctor = Effect.fn("Actions.doctor")(function* (cwd: string, profile?: string) {
  const ui = yield* Terminal;
  const versions: Record<string, string> = {};
  let failures = 0;
  function fail(message: string) {
    failures += 1;
    ui.error(message);
  }

  // Report independent problems together, skipping only checks that need a failed prerequisite.
  function report<A>(
    result: Result.Result<A, Error> | undefined,
    describe: (value: A) => void,
    onError = fail,
  ) {
    if (!result) {
      return;
    }
    if (Result.isFailure(result)) {
      onError(result.failure.message);
      return;
    }
    describe(result.success);
    return result.success;
  }

  function check<A, R>(
    task: Effect.Effect<A, Error, R>,
    describe: (value: A) => void,
    onError = fail,
  ) {
    return Effect.map(Effect.result(task), (result) => report(result, describe, onError));
  }

  function dependency(name: string) {
    return (version: string) => {
      versions[name] = version;
    };
  }

  if (Number.parseInt(process.versions.node, 10) < MinimumNode) {
    fail(`Found Node.js ${process.version}. Install Node.js ${MinimumNode} or newer.`);
  } else {
    versions["Node.js"] = process.version;
  }

  const env = inherit();
  const git = yield* check(gitVersion({ cwd, env }), dependency("Git"));
  const checkout = git
    ? yield* check(Workspaces.git(cwd), ({ root }) => ui.success(`Worktree ${root}`))
    : undefined;
  const config =
    checkout &&
    (yield* check(load(checkout.root, {}, profile), (settings) =>
      ui.success(
        `Configuration for ${ui.label(settings.name)} (Profile ${ui.label(profile ?? "default")})`,
      ),
    ));
  const workspace = checkout && config && Workspaces.name(config.name, checkout);
  const options = {
    cwd: checkout?.root ?? cwd,
    env: { ...env, ...config?.env, ...(workspace && variables(workspace)) },
  };

  const plan =
    config && workspace
      ? yield* check(Services.plan(config, workspace), ({ services }) => {
          for (const { key, missing, fixedPort, cwd: directory } of services) {
            if (missing) {
              fail(`Service "${key}" needs a "${missing}" script in ${directory}/package.json.`);
            }
            if (fixedPort) {
              ui.warn(
                `Service "${key}" specifies port ${fixedPort}. Allow Portless to assign the port to avoid worktree conflicts.`,
              );
            }
          }
          if (services.length) {
            ui.success(`Services: ${services.map((service) => ui.label(service.key)).join(", ")}`);
          }
        })
      : undefined;
  if (plan && workspace && config) {
    for (const service of plan.services) {
      yield* check(
        io(() => environmentWarnings(service, workspace.root, config.env, env)),
        (warnings) => warnings.forEach(ui.warn),
        ui.warn,
      );
    }
  }
  const custom =
    !config?.compose &&
    !config?.build &&
    ((config?.run !== undefined && !/^portless(?:\s|$)/u.test(config.run.trim())) ||
      (config?.services !== undefined &&
        Object.values(config.services).every((service) => service.proxy === false)));
  // Run independent probes together and report their results in a stable order.
  const composeState = config?.compose && workspace && Compose.prepare(config.compose, workspace);
  const results = yield* Effect.all(
    {
      portless: Effect.result(
        Portless.check(options).pipe(
          Effect.catchTag("CaptureError", () =>
            Effect.fail(
              new Error(
                "Install Portless with `npm install --global portless` and check your PATH.",
              ),
            ),
          ),
        ),
      ),
      docker: composeState
        ? Effect.result(
            probe(
              ["docker", "info", "--format", "{{.ServerVersion}}"],
              options,
              "Check that Docker is running and `docker info` succeeds.",
            ),
          )
        : Effect.succeed(undefined),
      compose: composeState
        ? Effect.result(
            probe(
              ["docker", "compose", "version", "--short"],
              options,
              "Install Docker Compose and verify `docker compose version`.",
            ),
          )
        : Effect.succeed(undefined),
      session: checkout ? Effect.result(session(new Store(checkout))) : Effect.succeed(undefined),
    },
    { concurrency: "unbounded" },
  );

  report(
    results.portless,
    dependency("Portless"),
    custom
      ? () => ui.warn("Portless unavailable or disabled (optional for this run command).")
      : fail,
  );
  report(results.docker, dependency("Docker Engine"));
  const compose = report(results.compose, dependency("Docker Compose"));
  if (compose && composeState) {
    yield* check(
      Compose.model(
        composeState,
        { ...options, signal: AbortSignal.timeout(CheckTimeout) },
        plan?.containers,
      ).pipe(
        Effect.mapError((error) =>
          error instanceof ComposeBindingError
            ? error
            : new Error(
                "Check your Compose files, profiles and environment with `docker compose config`.",
              ),
        ),
      ),
      () => ui.success(`Compose Configuration for ${composeState.project}`),
    );
  }
  report(results.session, ui.info);
  if (Object.keys(versions).length) {
    ui.panel("Dependencies", versions);
  }
  if (failures) {
    ui.end(`${failures} check${failures === 1 ? "" : "s"} failed.`, "error");
    return 1;
  }
  ui.end("All checks passed.");
  return 0;
});
