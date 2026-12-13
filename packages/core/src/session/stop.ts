import { Effect, Schedule } from "effect";

import { Compose } from "@localtree/core/compose";
import { Control } from "@localtree/core/session/control";
import { Journal } from "@localtree/core/session/lifecycle";
import { withLock } from "@localtree/core/session/lock";
import { Store } from "@localtree/core/session/store";
import type { StoredSession } from "@localtree/core/session/store";
import { io } from "@localtree/support/io";
import { Terminal } from "@localtree/support/ui";

/** Never act on a replacement that started since discovery. Prune never requests a stop. */
export const stopSession = Effect.fn("Session.stop")(function* (
  { store, session }: StoredSession,
  mode: "current" | "volumes" | "all" | "prune",
) {
  const ui = yield* Terminal;
  const latest = yield* io(() => store.read());
  if (latest?.id !== session.id) {
    return false;
  }
  const alive = yield* io(() => Store.alive(latest));
  if ((mode === "prune" && alive) || (mode === "all" && !alive)) {
    return false;
  }

  const volumes = mode === "volumes";
  if (volumes) {
    if (alive && latest.status !== "running") {
      return yield* Effect.fail(
        new Error("Wait for session startup or shutdown to finish before removing volumes."),
      );
    }
    yield* io(() => Compose.volumeNames(latest.compose, store.snapshotFile));
  }

  const isCurrent = io(async () => (await store.read())?.id === session.id);
  if (alive) {
    // An owner already performing recovery may itself be a stop or prune command.
    if (latest.status !== "stopping") {
      yield* io(() => Control.request(store, latest, volumes));
    }
    const finished = Effect.gen(function* () {
      return !(yield* io(() => Store.alive(latest))) || !(yield* isCurrent);
    });
    const waiting = ui.progress(`Stopping ${ui.label(session.workspace)}`);
    yield* finished.pipe(
      Effect.repeat({ schedule: Schedule.spaced("100 millis"), until: Boolean }),
      Effect.timeout("45 seconds"),
      Effect.ensuring(Effect.sync(() => waiting.finish(0))),
      Effect.catchTag("TimeoutError", () =>
        Effect.fail(
          new Error(`Session ${latest.pid} is still shutting down. Inspect its terminal.`),
        ),
      ),
    );
  }

  // Take over only if the owner exited without removing the same journal.
  if (yield* isCurrent) {
    return yield* withLock(
      store,
      Effect.gen(function* () {
        const current = yield* io(() => store.read());
        if (current?.id !== session.id) {
          return !volumes;
        }
        if (yield* io(() => Store.alive(current))) {
          return yield* Effect.fail(
            new Error("The session is still running. Run `localtree status` for details."),
          );
        }
        if (volumes && !current.compose) {
          return false;
        }
        yield* new Journal(current, store).cleanup(volumes ? "volumes" : undefined);
        return true;
      }),
    );
  }
  return !volumes;
});
