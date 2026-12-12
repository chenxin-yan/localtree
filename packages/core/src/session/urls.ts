import { Effect } from "effect";

import { Capture } from "@localtree/core/capture";
import { Compose } from "@localtree/core/compose";
import { Portless } from "@localtree/core/portless";
import type { Session } from "@localtree/core/session/schema";
import { io } from "@localtree/support/io";
import { inherit } from "@localtree/support/process/env";
import { Identity } from "@localtree/support/process/identity";
import { run } from "@localtree/support/process/run";

const registered = Effect.fn("Session.registered")(function* (session: Session) {
  const routes = yield* Portless.list({
    cwd: session.root,
    env: { ...inherit(), ...session.env },
  });

  // Portless lists the entire proxy. Even unrelated projects can use the same workspace name.
  const candidates = [...new Set(routes.map(({ pid }) => pid).filter((pid) => pid > 0))];
  const groups = yield* Effect.forEach(session.processes, (identity) =>
    io(() => Identity.ownedPids(identity, candidates)),
  );
  const pids = new Set(groups.flat());
  const selected = routes.filter(
    (route) => pids.has(route.pid) || (session.compose && Compose.owns(session.compose, route)),
  );
  return [...new Set(selected.map(({ url }) => url))].sort();
});

export function urls(session: Session) {
  const entries = Object.values(session.services ?? {});
  if (entries.length && entries.every((url) => url === null) && !session.compose) {
    return Effect.succeed([]);
  }
  return registered(session).pipe(
    Effect.provide(Capture.layer(run)),
    Effect.timeout("3 seconds"),
    Effect.catch(() => Effect.succeed(undefined)),
  );
}
