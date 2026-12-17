import { Effect, Result } from "effect";

import { detach } from "@localtree/core/session/connect";
import { launch } from "@localtree/core/session/launch";
import { readLogs } from "@localtree/core/session/logs";
import { packageScript } from "@localtree/core/session/script";
import { stopSession } from "@localtree/core/session/stop";
import { Store } from "@localtree/core/session/store";
import { urls } from "@localtree/core/session/urls";
import { sessionEnvironment } from "@localtree/core/workspace/env";
import { Workspaces } from "@localtree/core/workspace/resolve";
import { io } from "@localtree/support/io";
import { run } from "@localtree/support/process/run";
import { signals } from "@localtree/support/process/signals";
import { Terminal } from "@localtree/support/ui";
import { toError } from "@localtree/support/utils/error";

function open(cwd: string) {
  return Effect.map(Workspaces.git(cwd), (git) => new Store(git));
}

export const logs = Effect.fn("Actions.logs")(function* (cwd: string, service?: string) {
  const store = yield* open(cwd);
  yield* io(() => readLogs(store, service));
  return 0;
});

export const start = Effect.fn("Actions.start")(function* (
  cwd: string,
  profile?: string,
  { detach: detached, expose }: { detach?: boolean; expose?: boolean } = {},
) {
  const ui = yield* Terminal;
  const watcher = yield* signals;
  if (detached) {
    if (ui.verbose) {
      return yield* Effect.fail(new Error("Choose either --detach or --verbose."));
    }
    if (expose) {
      ui.warn("Anyone with a public URL can access the exposed apps.");
    }
    const pid = yield* io(() => detach({ cwd, profile, expose, config: {} }, watcher.signal));
    return yield* status(cwd, pid);
  }
  return yield* launch(
    cwd,
    {},
    watcher.signal,
    () => {
      ui.ready("Session running. Press Ctrl+C to stop and clean up.");
    },
    profile,
    { expose },
  ).pipe(
    Effect.match({
      onFailure(error) {
        if (error instanceof AggregateError) {
          // A failed rollback carries both the startup error and the cleanup report.
          const messages =
            error.name === "CleanupError"
              ? [error.message]
              : error.errors.map((cause: unknown) => toError(cause).message);
          ui.error(messages.join("\n"));
          ui.end("Cleanup incomplete. Run `localtree stop` to retry.", "error");
        } else if (watcher.signal.aborted) {
          ui.end("Session stopped.");
        } else {
          ui.error(error.message);
          ui.end("Session failed. Run `localtree doctor` to check the worktree.", "error");
        }
        return watcher.getExitCode() || 1;
      },
      onSuccess(code) {
        if (code && !watcher.signal.aborted) {
          ui.end("Application failed. Cleanup complete.", "error");
        } else {
          ui.end("Cleanup complete.");
        }
        return watcher.getExitCode() || code;
      },
    }),
  );
});

const passthrough = Effect.fn("Actions.passthrough")(function* (
  cwd: string,
  command: Array<string>,
  env: Record<string, string>,
  signal: AbortSignal,
) {
  // Forward arguments unchanged. Only an explicit shell should interpret them.
  const result = yield* io((interruption) =>
    run(command, {
      cwd,
      env,
      shouldInherit: true,
      signal: AbortSignal.any([signal, interruption]),
    }),
  );
  return result.code;
});

export const exec = Effect.fn("Actions.exec")(function* (
  cwd: string,
  command: Array<string>,
  signal: AbortSignal,
) {
  if (!command.length) {
    return yield* Effect.fail(new Error("Usage: localtree exec <command...>"));
  }
  const store = yield* open(cwd);
  const session = yield* io(() => store.running());
  return yield* passthrough(cwd, command, sessionEnvironment(session), signal);
});

export const script = Effect.fn("Actions.script")(function* (
  cwd: string,
  target: Array<string>,
  args: Array<string>,
  signal: AbortSignal,
) {
  const store = yield* open(cwd);
  const session = yield* io(() => store.running());
  const task = yield* io(() => packageScript(session, target, args));
  return yield* passthrough(task.cwd, task.command, task.env, signal);
});

export const status = Effect.fn("Actions.status")(function* (cwd: string, detachedPid?: number) {
  const ui = yield* Terminal;
  const store = yield* open(cwd);
  const session = yield* io(() => store.read());
  const alive = session && (yield* io(() => Store.alive(session)));
  if (detachedPid && (!alive || session?.status !== "running" || session.pid !== detachedPid)) {
    return yield* Effect.fail(new Error("Session already exited. Check `localtree logs`."));
  }
  if (!session) {
    ui.info(`Worktree  ${store.workspace.root}`);
    ui.end("No active session. Run `localtree start` to begin.", "hint");
    return 0;
  }
  if (detachedPid) {
    ui.ready("Session running in the background. Use `localtree logs` for application output.");
  }
  ui.panel("Session", {
    Workspace: ui.label(session.workspace),
    Profile: ui.label(session.profile ?? "default"),
    Root: store.workspace.root,
    Status: ui.label(alive ? session.status : "stopped"),
    ...(alive && { PID: String(session.pid) }),
    ...(session.compose && { Compose: session.compose.project }),
  });
  if (!alive) {
    ui.end("Unfinished cleanup. Run `localtree stop` to clean up.", "warning");
  } else if (session.status === "running") {
    const entries = Object.entries(session.services ?? {});
    if (session.infrastructure) {
      ui.panel("Infrastructure", session.infrastructure);
    }
    const registered = yield* urls(session);
    const remaining = new Set(registered);
    if (entries.length) {
      const fields = Object.fromEntries(
        entries.map(([key, url]) => {
          if (url === null) {
            return [key, "Worker"];
          }
          if (remaining.delete(url) || detachedPid) {
            return [key, url];
          }
          return [key, registered ? "Awaiting Route" : "Route Unavailable"];
        }),
      );
      ui.panel("Services", fields);
    }
    if (session.publicUrls) {
      ui.panel("Public URLs", session.publicUrls);
    }
    if (!registered) {
      ui.end("Application URLs unavailable. Run `localtree doctor` to check Portless.", "warning");
    } else if (!registered.length && !entries.length) {
      ui.end("No application URLs registered for this session.", "hint");
    } else {
      if (remaining.size) {
        ui.success(["Application URLs", ...remaining].join("\n"));
      }
      ui.end("Run `localtree stop` to end this session.", "hint");
    }
  } else {
    ui.end("Check the session terminal for progress.", "hint");
  }
  return 0;
});

export const stop = Effect.fn("Actions.stop")(function* (cwd: string, volumes = false) {
  const ui = yield* Terminal;
  const store = yield* open(cwd);
  const session = yield* io(() => store.read());
  if (!session) {
    ui.end("No active session.", "hint");
    return 0;
  }

  const workspace = ui.label(session.workspace);
  const name = session.profile ? `${workspace} (${ui.label(session.profile)})` : workspace;
  const result = yield* Effect.result(
    stopSession({ store, session }, volumes ? "volumes" : "current"),
  );
  if (Result.isFailure(result)) {
    if (!(result.failure instanceof AggregateError)) {
      return yield* Effect.fail(result.failure);
    }
    ui.error(result.failure.message);
    ui.end(
      volumes
        ? "Cleanup incomplete. Retry with `localtree stop --volumes` to remove volumes or `localtree stop` to keep them."
        : "Cleanup incomplete. Run `localtree stop` to retry.",
      "error",
    );
    return 1;
  }
  if (volumes && !result.success) {
    return yield* Effect.fail(new Error("The session changed before volume removal."));
  }
  ui.end(volumes ? `Stopped ${name} and removed its Compose volumes.` : `Stopped ${name}.`);
  return 0;
});
