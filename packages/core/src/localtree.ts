import path from "node:path";

import { Cause, Effect, Exit } from "effect";

import { merge } from "@localtree/core/config/merge";
import type { Extension } from "@localtree/core/config/types";
import { connect, scopedSession } from "@localtree/core/session/connect";
import type { Result, Running } from "@localtree/core/session/launch";
import type { SessionOptions } from "@localtree/core/session/protocol";

type Callback<T> = (session: Running) => T | Promise<T>;

export class Localtree {
  private readonly cwd: string;
  private config: Extension = {};
  private selectedProfile?: string;

  constructor(cwd = process.cwd()) {
    this.cwd = path.resolve(cwd);
  }

  name(name: string): this {
    return this.extend({ name });
  }

  env(values: NonNullable<Extension["env"]>): this {
    return this.extend({ env: values });
  }

  compose(values: NonNullable<Extension["compose"]>): this {
    return this.extend({ compose: values });
  }

  hooks(values: NonNullable<Extension["hooks"]>): this {
    return this.extend({ hooks: values });
  }

  services(values: NonNullable<Extension["services"]>): this {
    return this.extend({ services: values });
  }

  profiles(values: NonNullable<Extension["profiles"]>): this {
    return this.extend({ profiles: values });
  }

  /** Select a profile for future sessions. Omit the name to restore the base configuration. */
  profile(name?: string): this {
    this.selectedProfile = name;
    return this;
  }

  extend(config: Extension): this {
    this.config = structuredClone(merge(this.config, config));

    return this;
  }

  protected snapshot(command?: string): SessionOptions {
    const config = structuredClone(this.config);
    const profile = this.selectedProfile;
    if (command !== undefined) {
      const { profiles } = config;
      if (profile !== undefined && profiles && Object.hasOwn(profiles, profile)) {
        profiles[profile] = { ...profiles[profile], run: command };
      } else {
        config.run = command;
      }
    }
    return { cwd: this.cwd, config, profile };
  }

  async start(command?: string): Promise<Running> {
    return await connect(this.snapshot(command));
  }

  run(command?: string): Promise<Result>;
  run<T>(action: Callback<T>): Promise<T>;
  run<T>(command: string, action: Callback<T>): Promise<T>;
  async run<T>(command?: string | Callback<T>, action?: Callback<T>): Promise<Result | T> {
    const workflow = typeof command === "function" ? command : action;
    const override = typeof command === "string" ? command : undefined;
    if (!workflow) {
      const session = await this.start(override);
      return await session.exited;
    }

    const program = scopedSession(this.snapshot(override), (session) =>
      Effect.tryPromise({
        try: async () => await workflow(session),
        catch: (error) => error,
      }),
    );
    const exit = await Effect.runPromiseExit(program);
    if (Exit.isSuccess(exit)) {
      return exit.value;
    }

    // Preserve the original callback failure and any independent cleanup failure.
    const failures = exit.cause.reasons.filter(Cause.isFailReason).map((reason) => reason.error);
    if (failures.length > 1 && failures[0] !== failures[1]) {
      throw new AggregateError(failures, "Callback failed and cleanup failed", {
        cause: failures[1],
      });
    }
    throw Cause.squash(exit.cause);
  }
}

export const localtree = new Localtree();
