import { Effect, Schema, Struct } from "effect";

import { GeneratedVariables } from "@localtree/core/workspace/env";
import { NameLimit } from "@localtree/core/workspace/name";

const StringsSchema = Schema.mutable(Schema.Array(Schema.NonEmptyString)).pipe(
  Schema.withDecodingDefaultType(Effect.sync(() => [])),
);

export const ComposeSchema = Schema.Struct({
  files: StringsSchema,
  profiles: StringsSchema,
}).mapFields(Struct.map(Schema.mutableKey));

const HooksSchema = Schema.Struct({
  bootstrap: Schema.optional(Schema.NonEmptyString),
  prepare: Schema.optional(Schema.NonEmptyString),
  shutdown: Schema.optional(Schema.NonEmptyString),
}).mapFields(Struct.map(Schema.mutableKey));

const EnvironmentSchema = Schema.Record(
  Schema.String.check(Schema.isPattern(/^[A-Za-z_][A-Za-z0-9_]*$/u)),
  Schema.mutableKey(Schema.String),
).check(
  Schema.makeFilter((env) =>
    GeneratedVariables.flatMap((key) =>
      key in env ? [{ path: [key], issue: `${key} is generated and cannot be overridden` }] : [],
    ),
  ),
);

const NameSchema = Schema.String.check(
  Schema.isMaxLength(NameLimit),
  Schema.isPattern(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u, {
    message: "Use a lowercase DNS label starting with a letter",
  }),
);

const LabelSchema = Schema.String.check(
  Schema.isMaxLength(63),
  Schema.isPattern(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/u, {
    message: "Use a lowercase DNS label",
  }),
);

const Commands = {
  build: Schema.optional(Schema.NonEmptyString),
  run: Schema.optional(Schema.NonEmptyString),
};

const TimeoutSchema = Schema.optional(
  Schema.Int.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(2_147_483_647)),
);
const ReadySchema = Schema.Union([
  Schema.Struct({
    http: Schema.String.check(
      Schema.isPattern(/^\/(?!\/)[^\s\\#]*$/u, { message: "Use a path starting with /" }),
    ),
    timeoutMs: TimeoutSchema,
  }),
  Schema.Struct({ log: Schema.NonEmptyString, timeoutMs: TimeoutSchema }),
]);

export const ServiceSchema = Schema.Struct({
  ...Commands,
  env: Schema.optional(EnvironmentSchema),
  dependsOn: Schema.optional(Schema.mutable(Schema.Array(LabelSchema))),
  path: Schema.optional(Schema.NonEmptyString),
  ready: Schema.optional(ReadySchema),
  primary: Schema.optional(Schema.Boolean),
  proxy: Schema.optional(Schema.Boolean),
  subdomain: Schema.optional(LabelSchema),
}).mapFields(Struct.map(Schema.mutableKey));

const ServiceInputSchema = Schema.Union([Schema.NonEmptyString, ServiceSchema]);

const Settings = {
  ...Commands,
  env: Schema.optional(EnvironmentSchema),
  hooks: Schema.optional(HooksSchema),
};

export const ProfileSchema = Schema.Struct({
  ...Settings,
  compose: Schema.optional(Schema.Union([ComposeSchema, Schema.Literal(false)])),
  services: Schema.optional(
    Schema.Record(
      LabelSchema,
      Schema.mutableKey(Schema.Union([ServiceInputSchema, Schema.Literal(false)])),
    ),
  ),
}).mapFields(Struct.map(Schema.mutableKey));

export const ExtensionSchema = Schema.Struct({
  ...Settings,
  compose: Schema.optional(ComposeSchema),
  name: Schema.optional(NameSchema),
  profiles: Schema.optional(Schema.Record(Schema.NonEmptyString, Schema.mutableKey(ProfileSchema))),
  services: Schema.optional(Schema.Record(LabelSchema, Schema.mutableKey(ServiceInputSchema))),
}).mapFields(Struct.map(Schema.mutableKey));

// Check the active graph after profiles have removed or replaced services.
function dependencyError(services: Record<string, typeof ServiceSchema.Type>) {
  const checked = new Set<string>();
  const visiting = new Set<string>();
  function visit(key: string): string | undefined {
    if (checked.has(key)) {
      return;
    }
    if (visiting.has(key)) {
      return `Service dependency cycle: ${[...visiting, key].join(" -> ")}`;
    }
    visiting.add(key);
    for (const dependency of services[key]?.dependsOn ?? []) {
      if (!Object.hasOwn(services, dependency)) {
        return `Service "${key}" depends on unknown service "${dependency}"`;
      }
      const error = visit(dependency);
      if (error) {
        return error;
      }
    }
    visiting.delete(key);
    checked.add(key);
  }

  for (const key of Object.keys(services)) {
    const error = visit(key);
    if (error) {
      return error;
    }
  }
}

export const ConfigSchema = Schema.Struct({
  ...Commands,
  compose: Schema.optional(ComposeSchema),
  env: EnvironmentSchema.pipe(Schema.withDecodingDefaultType(Effect.sync(() => ({})))),
  hooks: HooksSchema.pipe(Schema.withDecodingDefaultType(Effect.sync(() => ({})))),
  name: NameSchema,
  services: Schema.optional(Schema.Record(LabelSchema, Schema.mutableKey(ServiceSchema))),
})
  .mapFields(Struct.map(Schema.mutableKey))
  .check(
    Schema.makeFilter(({ services, run, build }) => {
      if (!services) {
        return;
      }
      if (!Object.keys(services).length) {
        return "Define at least one service";
      }
      if (run !== undefined || build !== undefined) {
        return "When using services, set run and build on the individual services";
      }

      const routes = new Map<string, string>();
      for (const [name, service] of Object.entries(services)) {
        if (service.proxy === false) {
          if (service.ready && "http" in service.ready) {
            return `Service "${name}" needs a proxy for HTTP readiness`;
          }
          if (service.primary || service.subdomain) {
            return `Service "${name}" has proxy disabled and cannot be primary or have a subdomain`;
          }
          continue;
        }
        if (service.primary && service.subdomain) {
          return `Service "${name}" cannot be both primary and have a subdomain`;
        }
        const route = service.primary ? "" : (service.subdomain ?? name);
        const previous = routes.get(route);
        if (previous) {
          const reason = route ? `use the same subdomain "${route}"` : "are both primary";
          return `Services "${previous}" and "${name}" ${reason}`;
        }
        routes.set(route, name);
      }
      return dependencyError(services);
    }),
  );
