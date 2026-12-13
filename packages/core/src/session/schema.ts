import { Schema } from "effect";

import { ComposeStateSchema } from "@localtree/core/compose";
import { ManagerSchema } from "@localtree/core/packages";
import { IdentitySchema } from "@localtree/support/process/identity";

export const SessionVersion = 1;

export const hasCurrentVersion = Schema.is(
  Schema.Struct({ version: Schema.Literal(SessionVersion) }),
);

const SessionSchema = Schema.Struct({
  compose: Schema.optional(ComposeStateSchema),
  env: Schema.Record(Schema.String, Schema.String),
  id: Schema.String,
  infrastructure: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  ownerStartToken: Schema.optional(Schema.String),
  packages: Schema.optional(
    Schema.Record(
      Schema.String,
      Schema.Struct({
        cwd: Schema.String,
        env: Schema.Record(Schema.String, Schema.String),
        manager: ManagerSchema,
      }),
    ),
  ),
  pid: Schema.Int.check(Schema.isGreaterThan(0)),
  /** Every process tree the session started and has yet to reap. */
  processes: Schema.Array(IdentitySchema),
  portlessCa: Schema.optional(Schema.String),
  profile: Schema.optional(Schema.String),
  publicUrls: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  services: Schema.optional(Schema.Record(Schema.String, Schema.NullOr(Schema.String))),
  root: Schema.String,
  shutdown: Schema.optional(Schema.String),
  startedAt: Schema.String,
  status: Schema.Literals(["starting", "running", "stopping"]),
  version: Schema.Literal(SessionVersion),
  workspace: Schema.String,
});

export type Session = typeof SessionSchema.Type;
export const decodeSession = Schema.decodeUnknownSync(SessionSchema, { onExcessProperty: "error" });
