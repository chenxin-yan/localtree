import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

import { Data, Effect, Schema } from "effect";

import { resolve } from "@localtree/core/config/merge";
import { ConfigSchema, ExtensionSchema } from "@localtree/core/config/schema";
import type { Extension } from "@localtree/core/config/types";
import { errno, toError } from "@localtree/support/utils/error";

export const ConfigFilename = "localtree.json";

export class ConfigError extends Data.TaggedError("ConfigError")<{
  message: string;
  cause: unknown;
}> {}

const decodePackage = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      localtree: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
    }),
  ),
);

const Validation = {
  errors: "all",
  onExcessProperty: "error",
} as const;

const decodeExtension = Schema.decodeUnknownEffect(ExtensionSchema, Validation);
const decodeJsonExtension = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ExtensionSchema),
  Validation,
);
const decodeConfig = Schema.decodeUnknownEffect(ConfigSchema, Validation);

function readOptional(file: string) {
  return Effect.tryPromise({
    try: () => readFile(file, "utf8"),
    catch: toError,
  }).pipe(
    Effect.catchIf(
      (error) => errno(error, "ENOENT"),
      () => Effect.succeed(undefined),
    ),
  );
}

function loadWithC12(cwd: string, configFile?: string) {
  return Effect.tryPromise({
    try: async () => {
      const { loadConfig } = await import("c12");
      const { config } = await loadConfig<Extension>({
        cwd,
        configFile,
        dotenv: false,
        name: "localtree",
        packageJson: false,
        rcFile: false,
      });
      return config;
    },
    catch: toError,
  }).pipe(Effect.flatMap((config) => decodeExtension(config)));
}

const readConfig = Effect.fn("Config.read")(function* (root: string) {
  const json = yield* readOptional(path.join(root, ConfigFilename));
  if (json !== undefined) {
    // Leave c12 directives such as "extends" and non-standard JSON to the original loader.
    return yield* decodeJsonExtension(json).pipe(
      Effect.catch(() => loadWithC12(root, ConfigFilename)),
    );
  }

  // c12 also looks under .config. Let it resolve ambiguous or unreadable directories.
  const files = yield* Effect.promise(() => readdir(root).catch(() => undefined));
  if (files && !files.some((name) => /^(?:localtree\.config(?:\.|$)|\.config$)/iu.test(name))) {
    return {};
  }
  return yield* loadWithC12(root);
});

export const load = Effect.fn("Config.load")(
  function* (root: string, extension: Extension = {}, profile?: string) {
    const contents = yield* readOptional(path.join(root, "package.json"));
    const manifest = contents === undefined ? undefined : yield* decodePackage(contents);

    const resolved = yield* resolve(
      yield* decodeExtension(manifest?.localtree ?? {}),
      yield* readConfig(root),
      yield* decodeExtension(extension),
      profile,
    );
    return yield* decodeConfig(resolved);
  },
  Effect.mapError(
    (cause) =>
      new ConfigError({
        message: `Invalid Localtree configuration. Check ${ConfigFilename} or the localtree field in package.json at the worktree root.\n${toError(cause).message}`,
        cause,
      }),
  ),
);
