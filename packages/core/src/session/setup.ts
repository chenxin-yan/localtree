import { Effect } from "effect";

import { Compose } from "@localtree/core/compose";
import type { Config } from "@localtree/core/config/types";
import { Packages } from "@localtree/core/packages";
import { Portless } from "@localtree/core/portless";
import { Services } from "@localtree/core/services";
import type { Execution } from "@localtree/core/session/execution";
import type { Journal } from "@localtree/core/session/lifecycle";
import { prepareTunnel } from "@localtree/core/session/tunnel";
import { variables } from "@localtree/core/workspace/env";
import type { Workspace } from "@localtree/core/workspace/resolve";
import { io } from "@localtree/support/io";
import { inherit } from "@localtree/support/process/env";
import { foreground } from "@localtree/support/process/foreground";
import type { ExecutionOptions } from "@localtree/support/process/run";
import { Terminal } from "@localtree/support/ui";

interface Runtime {
  journal: Journal;
  processes: Execution;
  snapshot: string;
  profile?: string;
  expose?: boolean;
}

export const setup = Effect.fn("Session.setup")(function* (
  config: Config,
  workspace: Workspace,
  runtime: Runtime,
) {
  const ui = yield* Terminal;
  const { journal, processes } = runtime;
  const compose = config.compose ? Compose.prepare(config.compose, workspace) : undefined;
  const { services, containers, main } = yield* Services.plan(config, workspace);
  const generated = variables(workspace);
  const inherited = inherit();
  const options: ExecutionOptions = {
    cwd: workspace.root,
    env: { ...inherited, ...Services.environment(config.env, {}), ...generated },
    signal: processes.signal,
  };
  const step = { ...options, execute: processes.run, ui };

  const profile = ui.label(runtime.profile ?? "default");
  const name = ui.label(workspace.name);
  if (ui.verbose) {
    ui.panel("Workspace", {
      Name: name,
      Profile: profile,
      Root: workspace.root,
      ...(compose && { Compose: compose.project }),
    });
  } else {
    ui.info(`${name}  ·  ${profile}`);
  }

  const proxied = services.flatMap(({ key, hostname }) => (hostname ? [{ key, hostname }] : []));
  if (runtime.expose && !proxied.length) {
    return yield* Effect.fail(new Error("Exposure requires at least one managed HTTP service."));
  }
  const wrapper = proxied.length ? yield* io(() => Portless.executable(options)) : undefined;
  const version =
    compose || proxied.length || main === "portless"
      ? yield* Portless.check(options, wrapper)
      : undefined;
  // A cold proxy can change scheme, domain and port on startup. Resolve the actual
  // URLs before any build embeds them, including when services reference each other.
  if (proxied.length) {
    const code = yield* io(() =>
      foreground(["portless", "proxy", "start"], { ...step, progress: "Starting Proxy" }),
    );
    if (code) {
      return yield* Effect.fail(new Error(`Portless proxy startup exited ${code}`));
    }
  }
  const urls = Object.fromEntries(
    yield* Effect.forEach(
      proxied,
      Effect.fn(function* (service) {
        return [service.key, yield* Portless.url(service.hostname, options)] as const;
      }),
      { concurrency: 4 },
    ),
  );
  const portlessCa =
    version && Object.values(urls).some((url) => url.startsWith("https://"))
      ? yield* Portless.certificate(version, options)
      : undefined;
  if (portlessCa) {
    inherited.NODE_EXTRA_CA_CERTS ??= portlessCa;
    options.env.NODE_EXTRA_CA_CERTS ??= portlessCa;
  }
  const tunnel = runtime.expose
    ? yield* prepareTunnel(urls, workspace.root, processes.signal)
    : undefined;
  const resolved = tunnel?.publicUrls ?? urls;
  const initial = { ...Services.environment(config.env, resolved), ...generated };
  Object.assign(options.env, initial);
  yield* journal.prepare(initial, config.hooks.shutdown, undefined, portlessCa);
  const bootstrap = config.hooks.bootstrap;
  if (bootstrap !== undefined) {
    const code = yield* io(() => foreground(bootstrap, step));
    if (code) {
      return yield* Effect.fail(new Error(`Bootstrap hook exited ${code}`));
    }
  }

  const snapshot = compose
    ? yield* Compose.snapshot(compose, runtime.snapshot, options, containers)
    : undefined;
  if (snapshot) {
    // Arm teardown before startup so a partial up is rolled back.
    yield* journal.prepare(initial, config.hooks.shutdown, snapshot);
    const code = yield* io(() =>
      foreground(["portless", ...Compose.args(snapshot, "up")], {
        ...step,
        progress: "Starting Containers",
      }),
    );
    if (code) {
      return yield* Effect.fail(new Error(`Compose startup exited ${code}`));
    }

    const routes = yield* Compose.routes(snapshot, options);
    if (routes.length) {
      ui.info(routes.map(({ url }) => url).join("\n"));
    } else if (ui.verbose || (!services.length && !main && !containers.length)) {
      ui.info("Compose is running without registered HTTP routes.");
    }
  }

  const bindings = snapshot ? yield* Compose.bindings(snapshot, options) : {};
  const infrastructure = containers.length
    ? Object.fromEntries(
        Object.entries(bindings).map(([name, { host, port }]) => [name, `${host}:${port}`]),
      )
    : undefined;
  if (infrastructure) {
    ui.panel("Infrastructure", infrastructure);
  }
  const env = { ...Services.environment(config.env, resolved, bindings), ...generated };
  if (containers.length) {
    yield* journal.prepare(env, config.hooks.shutdown, snapshot);
  }
  if (config.hooks.prepare) {
    const prepare = config.hooks.prepare;
    const code = yield* io(() =>
      foreground(prepare, {
        ...step,
        env: Packages.localEnvironment({ ...inherited, ...env }, workspace.root, workspace.root),
      }),
    );
    if (code) {
      return yield* Effect.fail(new Error(`Prepare hook exited ${code}`));
    }
  }
  const applications = yield* Effect.forEach(
    services,
    Effect.fn(function* (service) {
      const { key, cwd, command, build } = service;
      const overrides = Services.environment(service.env, resolved, bindings);
      const settings = {
        cwd,
        env: Packages.localEnvironment({ ...inherited, ...env, ...overrides }, cwd, workspace.root),
      };
      if (build) {
        const code = yield* io(() =>
          foreground(build, { ...step, ...settings, progress: `Building ${ui.label(key)}` }),
        );
        if (code) {
          return yield* Effect.fail(new Error(`Build for ${key} exited ${code}`));
        }
      }
      return {
        key,
        command:
          wrapper && service.hostname && Array.isArray(command)
            ? [wrapper, ...command.slice(1)]
            : command,
        options: settings,
        dependsOn: service.dependsOn,
        ready: service.ready,
        portlessCa,
        url: urls[key],
        package: { cwd, manager: service.manager, env: overrides },
      };
    }),
  );
  const labels = services.length
    ? Object.fromEntries(services.map(({ key }) => [key, urls[key] ?? null]))
    : undefined;
  if (labels) {
    ui.panel(
      "Services",
      Object.fromEntries(services.map(({ key }) => [key, urls[key] ?? "Worker"])),
    );
  }
  // Only persist configured overrides. Shell variables and runner secrets stay in their processes.
  const packages = Object.fromEntries(applications.map((app) => [app.key, app.package]));
  return {
    env,
    portlessCa,
    main,
    applications,
    infrastructure,
    services: labels,
    packages,
    tunnel,
  };
});
