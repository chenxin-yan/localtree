import type { Effect } from "effect";

import { Localtree } from "@localtree/core/localtree";
import type { StartOptions } from "@localtree/core/localtree";
import { scopedSession } from "@localtree/core/session/connect";
import type { Running } from "@localtree/core/session/launch";

class EffectLocaltree extends Localtree {
  /** Own a session for the lifetime of an Effect, including interruption. */
  withSession<A, E, R>(
    use: (session: Running) => Effect.Effect<A, E, R>,
    options?: string | StartOptions,
  ): Effect.Effect<A, E | Error, R> {
    return scopedSession(this.snapshot(options), use);
  }
}

export { EffectLocaltree as Localtree };
export type {
  Config,
  Extension,
  Profile,
  ServiceDefinition,
  StartOptions,
  Running,
  Result,
  ProcessResult,
} from "@localtree/core/index";
export const localtree = new EffectLocaltree();
