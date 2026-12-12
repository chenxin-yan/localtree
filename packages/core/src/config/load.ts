import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";

import { loadConfig } from "c12";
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
const decodeConfig = Schema.decodeUnknownEffect(ConfigSchema, Validation);

export const load = Effect.fn("Config.load")(
  function* (root: string, extension: Extension = {}, profile?: string) {
    const contents = yield* Effect.tryPromise({
      try: () => readFile(path.join(root, "package.json"), "utf8"),
      catch: toError,
    }).pipe(
      Effect.catchIf(
        (error) => errno(error, "ENOENT"),
        () => Effect.succeed(undefined),
      ),
    );

    const manifest = contents === undefined ? undefined : yield* decodePackage(contents);

    const { config } = yield* Effect.tryPromise({
      try: () =>
        loadConfig<Extension>({
          cwd: root,
          configFile: existsSync(path.join(root, ConfigFilename)) ? ConfigFilename : undefined,
          dotenv: false,
          name: "localtree",
          packageJson: false,
          rcFile: false,
        }),
      catch: toError,
    });

    const resolved = yield* resolve(
      yield* decodeExtension(manifest?.localtree ?? {}),
      yield* decodeExtension(config),
      yield* decodeExtension(extension),
      profile,
    );
    return yield* decodeConfig(resolved);
  },
  Effect.mapError(
    (cause) =>
      new ConfigError({
        message: `Invalid Localtree configuration. Check ${ConfigFilename} or the localtree field in package.json at the worktree root.\n${cause.message}`,
        cause,
      }),
  ),
);
