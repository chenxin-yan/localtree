import { randomUUID } from "node:crypto";

import { Effect, Semaphore } from "effect";

import { Capture } from "@localtree/core/capture";
import { Compose } from "@localtree/core/compose";
import { Control } from "@localtree/core/session/control";
import { Execution } from "@localtree/core/session/execution";
import { decodeSession, SessionVersion } from "@localtree/core/session/schema";
import type { Session } from "@localtree/core/session/schema";
import type { Store } from "@localtree/core/session/store";
import { sessionEnvironment, variables } from "@localtree/core/workspace/env";
import type { Workspace } from "@localtree/core/workspace/resolve";
import { io } from "@localtree/support/io";
import { foreground } from "@localtree/support/process/foreground";
import { Identity } from "@localtree/support/process/identity";
import { Terminal } from "@localtree/support/ui";

type CleanupMode = "owner" | "volumes";

const ShutdownHookTimeoutMs = 30_000;
const ComposeDownTimeoutMs = 120_000;
const ComposeCheckTimeoutMs = 15_000;

// Only cache our own observed start token. A recovered journal may have a reused PID.
let ownerStartToken: string | undefined;

async function owner() {
  ownerStartToken ??= (await Identity.get(process.pid)).startToken;
  if (!ownerStartToken) {
    throw new Error("Cannot establish the session owner's process identity");
  }

  return { pid: process.pid, startToken: ownerStartToken };
}

/** The journal retains failed steps for the next cleanup attempt. */
export function cleanupFailure(errors: Array<Error>, heading = "Cleanup failed"): AggregateError {
  const message = [heading, ...errors.map((error) => error.message)].join("\n");
  const failure = new AggregateError(errors, message);
  failure.name = "CleanupError";

  return failure;
}

// The caller holds the workspace lock throughout every journal transition.
export class Journal {
  private state: Session;
  private readonly store: Store;
  private readonly writes = Semaphore.makeUnsafe(1);

  constructor(state: Session, store: Store) {
    this.state = state;
    this.store = store;
  }

  get id(): string {
    return this.state.id;
  }

  get processes() {
    return this.state.processes;
  }

  static async create(workspace: Workspace, store: Store, profile?: string): Promise<Journal> {
    const { pid, startToken } = await owner();

    const session: Session = {
      env: variables(workspace),
      id: randomUUID(),
      ownerStartToken: startToken,
      pid,
      processes: [],
      profile,
      root: workspace.root,
      startedAt: new Date().toISOString(),
      status: "starting",
      version: SessionVersion,
      workspace: workspace.name,
    };

    await store.write(session);

    return new Journal(session, store);
  }

  /** Applies one state transition. Writes are serialized so none is lost. */
  private commit(update: (state: Session) => Session) {
    return this.writes.withPermits(1)(
      // Cancelling startup must not release the permit while a write can still land after cleanup.
      io(async () => {
        const next = decodeSession(update(this.state));
        await this.store.write(next);
        this.state = next;
      }).pipe(Effect.uninterruptible),
    );
  }

  prepare(
    env: Record<string, string>,
    shutdown?: string,
    compose?: Session["compose"],
    portlessCa = this.state.portlessCa,
  ) {
    return this.commit((state) => ({ ...state, compose, env, portlessCa, shutdown }));
  }

  // The process runner awaits these callbacks before reporting readiness or completion.
  readonly record = async (pid: number, groupToken: string): Promise<void> => {
    const identity = await Identity.get(pid);
    await Effect.runPromise(
      this.commit((state) => ({
        ...state,
        processes: [...state.processes, { ...identity, groupToken }],
      })),
    );
  };

  readonly release = (groupToken: string) =>
    Effect.runPromise(
      this.commit((state) => ({
        ...state,
        processes: state.processes.filter((entry) => entry.groupToken !== groupToken),
      })),
    );

  activate(
    signal: AbortSignal,
    details: Pick<Session, "services" | "publicUrls" | "infrastructure" | "packages">,
  ) {
    return this.commit((state) => {
      signal.throwIfAborted();
      return { ...state, ...details, status: "running" };
    });
  }

  /** Failed steps stay in the journal for the next cleanup attempt. */
  readonly cleanup = Effect.fn("Journal.cleanup")({ self: this }, function* (mode?: CleanupMode) {
    const ui = yield* Terminal;
    const errors: Array<Error> = [];
    const attempt = (step: Effect.Effect<void, Error>) =>
      Effect.match(step, {
        onFailure(error) {
          errors.push(error);
          return false;
        },
        onSuccess: () => true,
      });

    // Recovery takes this lock too. Leave the snapshot for a live stop --volumes
    // caller even if the original session owner has just exited.
    if (
      mode !== "owner" &&
      (yield* io(() => Control.handedOff(this.store, this.id)).pipe(
        Effect.mapError((error) => cleanupFailure([error])),
      ))
    ) {
      return yield* Effect.fail(
        cleanupFailure([new Error("Another stop command is finishing Compose teardown.")]),
      );
    }
    const claimed = yield* attempt(
      io(owner).pipe(
        Effect.flatMap(({ pid, startToken }) =>
          this.commit((state) => ({
            ...state,
            ownerStartToken: startToken,
            pid,
            status: "stopping",
          })),
        ),
      ),
    );
    if (!claimed) {
      return yield* Effect.fail(cleanupFailure(errors));
    }

    yield* Effect.forEach(
      this.state.processes,
      (tracked) =>
        attempt(
          io(() => Identity.stop(tracked)).pipe(
            Effect.andThen(
              this.commit((state) => ({
                ...state,
                processes: state.processes.filter((entry) => entry.pid !== tracked.pid),
              })),
            ),
          ),
        ),
      { concurrency: "unbounded", discard: true },
    );

    if (this.state.processes.length) {
      return yield* Effect.fail(cleanupFailure(errors));
    }

    // Recovery can run in a different process. Restore the session's environment over its own.
    const options = { cwd: this.state.root, env: sessionEnvironment(this.state) };
    const { shutdown, compose } = this.state;
    if (shutdown) {
      const execution = new Execution(this, AbortSignal.timeout(ShutdownHookTimeoutMs));
      yield* attempt(
        io(() =>
          foreground(shutdown, {
            ...options,
            execute: execution.run,
            progress: "Running Shutdown Hook",
            ui,
          }),
        ).pipe(
          Effect.flatMap((code) =>
            code
              ? Effect.fail(new Error(`Shutdown hook exited ${code}`))
              : this.commit((state) => ({ ...state, shutdown: undefined })),
          ),
        ),
      );
    }

    if (mode === "volumes" && errors.length) {
      return yield* Effect.fail(cleanupFailure(errors));
    }

    // Only the explicit stop process can remove data. If it exits before claiming the
    // lock, normal recovery still tears down this snapshot and keeps the volumes.
    const handoff =
      compose &&
      mode === "owner" &&
      (yield* io(() => Control.handedOff(this.store, this.id)).pipe(
        Effect.mapError((error) => cleanupFailure([...errors, error])),
      ));
    if (handoff) {
      ui.info("The stop command will finish Compose teardown.");
    } else if (compose) {
      const volumes =
        mode === "volumes"
          ? yield* io(() => Compose.volumeNames(compose, this.store.snapshotFile)).pipe(
              Effect.mapError((error) => cleanupFailure([...errors, error])),
            )
          : undefined;
      const execution = new Execution(this, AbortSignal.timeout(ComposeDownTimeoutMs));
      if (volumes) {
        yield* Compose.verifyVolumes(compose, volumes, {
          ...options,
          signal: execution.signal,
        }).pipe(
          Effect.provide(Capture.layer(execution.capture)),
          Effect.mapError((error) => cleanupFailure([...errors, error])),
        );
      }
      const down = io(() =>
        foreground(
          ["portless", ...Compose.args(compose, "down"), ...(volumes ? ["--volumes"] : [])],
          {
            ...options,
            execute: execution.run,
            progress: "Stopping Containers",
            ui,
          },
        ),
      );
      yield* attempt(
        down.pipe(
          Effect.flatMap((code) =>
            code
              ? Effect.fail(new Error(`Compose shutdown exited ${code}`))
              : Compose.finish(
                  compose,
                  {
                    ...options,
                    signal: AbortSignal.timeout(ComposeCheckTimeoutMs),
                  },
                  volumes,
                ),
          ),
          Effect.provide(Capture.layer(execution.capture)),
          Effect.andThen(this.commit((state) => ({ ...state, compose: undefined }))),
        ),
      );
    }

    if (!errors.length && !handoff) {
      yield* attempt(io(() => this.store.remove(this.state.id)));
    }
    if (errors.length) {
      return yield* Effect.fail(cleanupFailure(errors));
    }
  });
}
