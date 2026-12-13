import { Cause, Effect } from "effect";

import { Capture } from "@localtree/core/capture";
import { load } from "@localtree/core/config/load";
import type { Extension } from "@localtree/core/config/types";
import { Control } from "@localtree/core/session/control";
import { Execution } from "@localtree/core/session/execution";
import { Journal, cleanupFailure } from "@localtree/core/session/lifecycle";
import { withLock, running } from "@localtree/core/session/lock";
import { openLogs } from "@localtree/core/session/logs";
import { setup } from "@localtree/core/session/setup";
import { Store } from "@localtree/core/session/store";
import { sessionEnvironment } from "@localtree/core/workspace/env";
import { Workspaces } from "@localtree/core/workspace/resolve";
import type { Workspace } from "@localtree/core/workspace/resolve";
import { io } from "@localtree/support/io";
import type { ProcessResult } from "@localtree/support/process/run";
import { Terminal } from "@localtree/support/ui";
import { toError } from "@localtree/support/utils/error";

export interface Result {
  code: number;
}

export interface Running {
  readonly profile?: string;
  readonly workspace: Workspace;
  readonly env: Record<string, string>;
  readonly exited: Promise<Result>;
  exec: (command: Array<string>) => Promise<ProcessResult>;
  stop: () => Promise<Result>;
}

export type Active = Pick<Running, "profile" | "workspace" | "env" | "exec">;

const KeepAliveIntervalMs = 60_000;

function untilStopped(signal: AbortSignal) {
  return Effect.scoped(
    Effect.gen(function* () {
      if (signal.aborted) {
        return 0;
      }
      // A detached Compose project has no child process to keep Node alive.
      yield* Effect.acquireRelease(
        Effect.sync(() => setInterval(() => {}, KeepAliveIntervalMs)),
        (timer) => Effect.sync(() => clearInterval(timer)),
      );
      return yield* Effect.callback<number>((resume) => {
        const stop = () => resume(Effect.succeed(0));
        signal.addEventListener("abort", stop, { once: true });
        if (signal.aborted) {
          stop();
        }
        return Effect.sync(() => signal.removeEventListener("abort", stop));
      });
    }),
  );
}

const recover = Effect.fn("Session.recover")(function* (store: Store) {
  const existing = yield* io(() => store.read());
  if (!existing) {
    return;
  }
  if (yield* io(() => Store.alive(existing))) {
    return yield* Effect.fail(running(existing.workspace, existing.pid));
  }
  const ui = yield* Terminal;
  ui.info("Cleaning Up the Previous Session");
  yield* new Journal(existing, store)
    .cleanup()
    .pipe(
      Effect.mapError((failure) =>
        cleanupFailure(failure.errors.map(toError), "Stale session cleanup failed"),
      ),
    );
});

/** The owner holds the lock through recovery, startup, application exit and teardown. */
export const launch = Effect.fn("Session.launch")(function* (
  cwd: string,
  extension: Extension,
  signal: AbortSignal,
  ready: (session: Active) => void,
  profile?: string,
  detached?: boolean,
) {
  const git = yield* Workspaces.git(cwd);
  const store = new Store(git);
  const config = yield* load(git.root, extension, profile);
  const workspace = Workspaces.name(config.name, git);
  const ui = yield* Terminal;

  const run = (journal: Journal) =>
    Effect.scoped(
      Effect.gen(function* () {
        yield* Effect.acquireRelease(
          Effect.sync(() => Control.listen(store, journal.id)),
          (dispose) => Effect.sync(dispose),
        );
        const logs = yield* io(() => openLogs(store, detached ?? false));
        const processes = yield* Effect.acquireRelease(
          Effect.sync(() => new Execution(journal, signal, logs)),
          (execution) => Effect.promise(() => execution.stop()),
        );
        const { env, portlessCa, main, applications, services, infrastructure, packages } =
          yield* setup(config, workspace, {
            profile,
            journal,
            processes,
            snapshot: store.snapshotFile,
          }).pipe(Effect.provide(Capture.layer(processes.capture)));
        const options = { cwd: workspace.root, env: sessionEnvironment({ env, portlessCa }) };
        const application = yield* io(async () => {
          if (applications.length) {
            return await processes.startServices(applications, ui);
          }
          if (main !== undefined) {
            return await processes.start(main, options, ui);
          }
          return undefined;
        });
        yield* journal.activate(processes.signal, { services, infrastructure, packages });
        ready({
          env: { ...env },
          profile,
          exec: (command) => processes.capture(command, options),
          workspace,
        });
        return yield* application ? io(() => application.exited) : untilStopped(processes.signal);
      }),
    );

  return yield* withLock(
    store,
    Effect.gen(function* () {
      if (signal.aborted) {
        return yield* Effect.fail(toError(signal.reason));
      }
      yield* recover(store);
      return yield* Effect.acquireUseRelease(
        io(() => Journal.create(workspace, store, profile)),
        run,
        (journal) => journal.cleanup("owner"),
      ).pipe(
        Effect.catchCause((cause) => {
          // The IPC protocol carries both errors when startup and rollback fail together.
          const failures = cause.reasons.filter(Cause.isFailReason).map((failure) => failure.error);
          if (failures.length > 1) {
            return Effect.fail(
              new AggregateError(failures, "Session failed and cleanup failed", {
                cause: failures.at(-1),
              }),
            );
          }
          return Effect.failCause(cause);
        }),
      );
    }),
  );
});
