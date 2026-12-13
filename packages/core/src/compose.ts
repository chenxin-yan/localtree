import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { Data, Effect, Schema } from "effect";

import { Capture } from "@localtree/core/capture";
import { ComposeSchema } from "@localtree/core/config/schema";
import type { Config } from "@localtree/core/config/types";
import type { Route } from "@localtree/core/portless";
import { Portless } from "@localtree/core/portless";
import { composeProject } from "@localtree/core/workspace/name";
import type { Workspace } from "@localtree/core/workspace/resolve";
import type { ExecutionOptions } from "@localtree/support/process/run";
import { toError } from "@localtree/support/utils/error";

export const ComposeStateSchema = Schema.Struct({
  ...ComposeSchema.fields,
  project: Schema.String.check(Schema.isPattern(/^[a-z0-9-]+$/u)),
  snapshot: Schema.optional(Schema.String),
  targets: Schema.optional(Schema.Record(Schema.String, Schema.Int)),
});

export type ComposeState = typeof ComposeStateSchema.Type;

export class ComposeError extends Data.TaggedError("ComposeError")<{
  message: string;
  cause?: unknown;
}> {}

export class ComposeBindingError extends Data.TaggedError("ComposeBindingError")<{
  message: string;
}> {}

const Loopback = "127.0.0.1";
const MaxPort = 65_535;

// Compose owns the rest of this model. Keep its project, service and port metadata intact.
const ExtrasSchema = Schema.Record(Schema.String, Schema.Unknown);
const PortSchema = Schema.StructWithRest(
  Schema.Struct({
    target: Schema.Int,
    protocol: Schema.optional(Schema.String),
  }),
  [ExtrasSchema],
);
const ServiceSchema = Schema.StructWithRest(
  Schema.Struct({
    network_mode: Schema.optional(Schema.String),
    ports: Schema.optional(Schema.Array(PortSchema)),
    expose: Schema.optional(Schema.Array(Schema.String)),
  }),
  [ExtrasSchema],
);
const decodeModel = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.StructWithRest(
      Schema.Struct({
        services: Schema.Record(Schema.String, ServiceSchema),
      }),
      [ExtrasSchema],
    ),
  ),
);

const decodeVolumes = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      name: Schema.optional(Schema.String),
      volumes: Schema.optional(
        Schema.Record(
          Schema.String,
          Schema.Struct({ name: Schema.String, external: Schema.optional(Schema.Boolean) }),
        ),
      ),
    }),
  ),
);

// Compose down --volumes can also delete explicitly named volumes shared by several projects.
async function volumeNames(state: ComposeState | undefined, snapshot: string) {
  if (state?.snapshot !== snapshot) {
    throw new Error("Removing volumes requires this worktree’s saved Compose snapshot.");
  }
  let model: ReturnType<typeof decodeVolumes>;
  try {
    model = decodeVolumes(await readFile(snapshot, "utf8"));
  } catch {
    throw new Error("Cannot verify the volumes in the saved Compose snapshot.");
  }
  if (model.name !== undefined && model.name !== state.project) {
    throw new Error("The saved Compose project does not match this session.");
  }
  const names = new Set<string>();
  for (const [key, volume] of Object.entries(model.volumes ?? {})) {
    if (!volume.external) {
      if (volume.name !== `${state.project}_${key}`) {
        throw new Error(
          "Cannot remove a custom Compose volume that may be shared across worktrees.",
        );
      }
      names.add(volume.name);
    }
  }
  return names;
}

// Names can collide with volumes created outside this worktree. Require both
// Compose labels on each existing named volume before allowing a destructive down.
const verifyVolumes = Effect.fn("Compose.verifyVolumes")(function* (
  state: ComposeState,
  volumes: ReadonlySet<string>,
  options: ExecutionOptions,
) {
  if (!volumes.size) {
    return;
  }
  const execute = yield* Capture;
  const result = yield* execute(
    [
      "docker",
      "volume",
      "ls",
      "--filter",
      `name=^${state.project}_`,
      "--format",
      '{{.Name}}\t{{.Label "com.docker.compose.project"}}\t{{.Label "com.docker.compose.volume"}}',
    ],
    options,
  );
  if (result.code) {
    return yield* new ComposeError({ message: "Cannot check Docker volume ownership." });
  }
  for (const line of result.stdout.split(/\r?\n/u)) {
    const [name, project, key] = line.split("\t");
    if (
      name &&
      volumes.has(name) &&
      (project !== state.project || !key || name !== `${project}_${key}`)
    ) {
      return yield* new ComposeError({
        message: "Refusing to remove a volume without matching Compose ownership labels.",
      });
    }
  }
});

const ContainerSchema = Schema.Struct({ ID: Schema.String });
const decodeContainers = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Array(ContainerSchema)),
);
const decodeContainer = Schema.decodeUnknownEffect(Schema.fromJsonString(ContainerSchema));

function prepare(
  config: NonNullable<Config["compose"]>,
  workspace: Pick<Workspace, "project" | "root">,
): ComposeState {
  return {
    ...config,
    files: config.files.map((file) => path.resolve(workspace.root, file)),
    project: composeProject(workspace),
  };
}

function globals(state: ComposeState, files = state.files): Array<string> {
  return [
    "compose",
    "-p",
    state.project,
    ...files.flatMap((file) => ["-f", file]),
    ...state.profiles.flatMap((profile) => ["--profile", profile]),
  ];
}

function args(state: ComposeState, action: "up" | "down"): Array<string> {
  const useSnapshot = action === "down" || state.targets !== undefined;
  const files = useSnapshot && state.snapshot !== undefined ? [state.snapshot] : state.files;

  return [
    ...globals(state, files),
    action,
    ...(action === "up" ? ["-d", "--wait", "--wait-timeout", "120"] : []),
  ];
}

const publish = Effect.fn("Compose.publish")(function* (
  name: string,
  service: typeof ServiceSchema.Type | undefined,
) {
  if (!service) {
    return yield* new ComposeBindingError({
      message: `Compose service "${name}" is missing. Check your Compose files and profiles.`,
    });
  }
  if (service.network_mode === "host") {
    return yield* new ComposeBindingError({
      message: `Compose service "${name}" cannot use host networking with dynamic ports.`,
    });
  }

  const ports = service.ports ?? [];
  const tcp = ports.filter((port) => (port.protocol ?? "tcp") === "tcp");
  const exposed = (service.expose ?? []).filter((port) => /^\d+(?:\/tcp)?$/u.test(port));
  const target = tcp[0]?.target ?? Number.parseInt(exposed[0] ?? "", 10);
  if (
    tcp.length > 1 ||
    (!tcp.length && exposed.length !== 1) ||
    !(target > 0 && target <= MaxPort)
  ) {
    return yield* new ComposeBindingError({
      message: `Declare one TCP port in ports or expose for Compose service "${name}".`,
    });
  }

  const binding = { ...tcp[0], target, host_ip: Loopback, published: undefined };
  return {
    target,
    service: {
      ...service,
      ports: tcp.length
        ? ports.map((port) => (port === tcp[0] ? binding : port))
        : [...ports, binding],
    },
  };
});

const model = Effect.fn("Compose.model")(function* (
  state: ComposeState,
  options: ExecutionOptions,
  names: ReadonlyArray<string> = [],
) {
  const execute = yield* Capture;
  const result = yield* execute(
    ["docker", ...globals(state), "config", "--format", "json"],
    options,
  );

  if (result.code) {
    return yield* new ComposeError({ message: `Compose configuration failed: ${result.stderr}` });
  }

  const resolved = yield* decodeModel(result.stdout);
  if (!names.length) {
    return { contents: result.stdout, targets: undefined };
  }
  const services = { ...resolved.services };
  const targets: Record<string, number> = {};
  for (const name of names) {
    const published = yield* publish(
      name,
      Object.hasOwn(services, name) ? services[name] : undefined,
    );
    services[name] = published.service;
    targets[name] = published.target;
  }
  return { contents: JSON.stringify({ ...resolved, services }), targets };
});

const snapshot = Effect.fn("Compose.snapshot")(function* (
  state: ComposeState,
  file: string,
  options: ExecutionOptions,
  names: ReadonlyArray<string> = [],
) {
  const { contents, targets } = yield* model(state, options, names);
  yield* Effect.tryPromise({
    try: () => writeFile(file, contents, { mode: 0o600 }),
    catch: (cause) => new ComposeError({ message: toError(cause).message, cause }),
  });

  return { ...state, snapshot: file, ...(targets && { targets }) };
});

const bindings = Effect.fn("Compose.bindings")(function* (
  state: ComposeState,
  options: ExecutionOptions,
) {
  const execute = yield* Capture;
  const files = state.snapshot ? [state.snapshot] : state.files;
  const entries = yield* Effect.forEach(
    Object.entries(state.targets ?? {}),
    Effect.fn(function* ([name, target]) {
      const result = yield* execute(
        ["docker", ...globals(state, files), "port", name, String(target)],
        options,
      );
      const port = /^127\.0\.0\.1:(\d+)$/u.exec(result.stdout.trim())?.[1];
      if (result.code || !port || Number(port) < 1 || Number(port) > MaxPort) {
        return yield* new ComposeBindingError({
          message: `Cannot resolve a loopback binding for Compose service "${name}" on TCP port ${target}.`,
        });
      }
      return [name, { host: Loopback, port }] as const;
    }),
    { concurrency: "unbounded" },
  );
  return Object.fromEntries(entries);
});

// Compose routes have no host PID. The project name is a complete DNS label.
function owns(state: ComposeState, route: Route) {
  return route.pid === 0 && route.hostname.includes(`.${state.project}.`);
}

const routes = Effect.fn("Compose.routes")(function* (
  state: ComposeState,
  options: ExecutionOptions,
) {
  const registered = yield* Portless.list(options);

  return registered.filter((route) => owns(state, route));
});

const finish = Effect.fn("Compose.finish")(function* (
  state: ComposeState,
  options: ExecutionOptions,
  volumes?: ReadonlySet<string>,
) {
  const execute = yield* Capture;
  const containers = yield* execute(
    ["docker", "compose", "-p", state.project, "ps", "--all", "--format", "json"],
    options,
  );

  if (containers.code) {
    return yield* new ComposeError({
      message: `Cannot verify Compose teardown: ${containers.stderr}`,
    });
  }

  const output = containers.stdout.trim();
  const rows = output.startsWith("[")
    ? yield* decodeContainers(output)
    : yield* Effect.forEach(output.split("\n").filter(Boolean), (line) => decodeContainer(line));

  if (rows.length) {
    return yield* new ComposeError({
      message: "Compose containers remain after shutdown. Run `localtree stop` to retry cleanup.",
    });
  }

  // Docker can report success even when a volume is still in use.
  if (volumes?.size) {
    const result = yield* execute(
      ["docker", "volume", "ls", "--filter", `name=^${state.project}_`, "--quiet"],
      options,
    );
    if (result.code || result.stdout.split(/\r?\n/u).some((name) => volumes.has(name))) {
      return yield* new ComposeError({
        message: "Cannot confirm removal of this worktree’s Compose volumes.",
      });
    }
  }

  const remaining = yield* routes(state, options);

  if (remaining.length) {
    return yield* new ComposeError({
      message: "Compose routes remain after shutdown. Run `localtree stop` to retry cleanup.",
    });
  }
});

export const Compose = {
  args,
  bindings,
  finish,
  model,
  owns,
  prepare,
  routes,
  snapshot,
  verifyVolumes,
  volumeNames,
};
