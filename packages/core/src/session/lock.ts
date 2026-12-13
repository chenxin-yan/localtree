import { setTimeout } from "node:timers/promises";

import { Effect } from "effect";
import lockfile from "proper-lockfile";

import type { Store } from "@localtree/core/session/store";
import { io } from "@localtree/support/io";
import { errno } from "@localtree/support/utils/error";

// Poll quickly while a competing start publishes its journal, then back off over ~7 seconds.
const RetryDelaysMs = [50, 100, 150, 250, 500, 1000, 1000, 1000, 1000, 1000, 1000];

export function running(workspace: string, pid?: number): Error {
  const error = new Error(
    `Workspace "${workspace}" is already running or starting.${pid === undefined ? "" : `\nPID: ${pid}`}\nRun \`localtree status\` for details.`,
  );

  error.name = "SessionRunningError";

  return error;
}

/** Takes the worktree lock. Resolves to its release function. */
export async function acquire(store: Store): Promise<() => Promise<void>> {
  await store.prepare();

  // A competing start can publish its journal while we wait for the lock.
  for (let attempt = 0; ; attempt++) {
    const active = await store.active();
    if (active) {
      throw running(active.workspace, active.pid);
    }

    try {
      return await lockfile.lock(store.lockTarget, {
        realpath: false,
        stale: 5000,
        update: 1000,
      });
    } catch (error) {
      const delay = RetryDelaysMs[attempt];
      if (delay === undefined) {
        if (!errno(error, "ELOCKED")) {
          throw error;
        }
        const session = await store.read();
        throw running(session?.workspace ?? store.workspace.root, session?.pid);
      }
      await setTimeout(delay);
    }
  }
}

/** Keep the worktree locked until every shutdown step has completed. */
export function withLock<A, E, R>(store: Store, use: Effect.Effect<A, E, R>) {
  return Effect.acquireUseRelease(
    io(() => acquire(store)),
    () => use,
    (release) => io(() => release()),
  );
}
