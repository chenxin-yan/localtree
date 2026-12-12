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

export const ServiceSchema = Schema.Struct({
  ...Commands,
  env: Schema.optional(EnvironmentSchema),
  path: Schema.optional(Schema.NonEmptyString),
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
    }),
  );
