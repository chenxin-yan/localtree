import { Effect, Result } from "effect";

import type { Session } from "@localtree/core/session/schema";
import { stopSession } from "@localtree/core/session/stop";
import { Store } from "@localtree/core/session/store";
import { urls } from "@localtree/core/session/urls";
import { io } from "@localtree/support/io";
import { Silent, Terminal } from "@localtree/support/ui";

const SessionConcurrency = 4;

const inspect = Effect.fn("Sessions.inspect")(function* (session: Session) {
  const alive = yield* io(() => Store.alive(session));
  const status = alive ? session.status : "stale";
  const registered = status === "running" ? yield* urls(session) : [];
  return { status, registered };
});

export const list = Effect.fn("Actions.list")(function* () {
  const ui = yield* Terminal;
  const { sessions, errors } = yield* io(() => Store.discover());
  const rows = yield* Effect.forEach(
    sessions,
    ({ session }) =>
      Effect.result(inspect(session)).pipe(Effect.map((result) => ({ session, result }))),
    { concurrency: SessionConcurrency },
  );
  let hasStale = false;
  for (const { session, result } of rows) {
    if (Result.isFailure(result)) {
      errors.push(new Error(`${session.root} — ${result.failure.message}`));
      continue;
    }
    const { status, registered } = result.success;
    hasStale ||= status === "stale";
    ui.panel(`${ui.label(session.workspace)}  ·  ${ui.label(session.profile ?? "default")}`, {
      Root: session.root,
      Status: ui.label(status),
      ...(status !== "stale" && { PID: String(session.pid) }),
      ...(registered === undefined && { URLs: "Unavailable" }),
      ...(registered?.length && { URLs: registered.join("\n") }),
      ...(status === "running" &&
        session.publicUrls && {
          "Public URLs": Object.values(session.publicUrls).join("\n"),
        }),
    });
  }
  for (const error of errors) {
    ui.error(error.message);
  }
  if (errors.length) {
    ui.end("Some sessions could not be inspected.", "error");
    return 1;
  }
  if (hasStale) {
    ui.end("Run `localtree prune` to clean up stale sessions.", "warning");
  } else {
    ui.end(
      sessions.length ? "Run `localtree status` in a worktree for details." : "No sessions.",
      "hint",
    );
  }
  return 0;
});

const cleanup = Effect.fn("Sessions.cleanup")(function* (mode: "all" | "prune") {
  const ui = yield* Terminal;
  const { sessions, errors } = yield* io(() => Store.discover());
  const pruning = mode === "prune";
  const progress = ui.progress(pruning ? "Cleaning Up Stale Sessions" : "Stopping Active Sessions");
  // Keep concurrent hook output and spinners out of the global report.
  const results = yield* Effect.forEach(
    sessions,
    (entry) =>
      stopSession(entry, mode).pipe(
        Effect.provideService(Terminal, Silent),
        Effect.result,
        Effect.map((result) => ({ session: entry.session, result })),
      ),
    { concurrency: SessionConcurrency },
  ).pipe(Effect.ensuring(Effect.sync(() => progress.finish(0))));
  let count = 0;
  const verb = pruning ? "Pruned" : "Stopped";
  for (const { session, result } of results) {
    if (Result.isFailure(result)) {
      errors.push(new Error(`${session.root} — ${result.failure.message}`));
    } else if (result.success) {
      count += 1;
      ui.success(`${ui.label(session.workspace)}  ·  ${session.root}`);
    }
  }
  for (const error of errors) {
    ui.error(error.message);
  }
  if (errors.length) {
    ui.end("Cleanup incomplete. Run `localtree list` to check remaining sessions.", "error");
    return 1;
  }
  if (count) {
    ui.end(`${verb} ${count} ${count === 1 ? "session" : "sessions"}.`);
  } else {
    ui.end(pruning ? "No stale sessions." : "No active sessions.", "hint");
  }
  return 0;
});

export function stopAll() {
  return cleanup("all");
}

export function prune() {
  return cleanup("prune");
}
