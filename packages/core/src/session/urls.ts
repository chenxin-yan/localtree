import { Effect } from "effect";

import { Capture } from "@localtree/core/capture";
import { Compose } from "@localtree/core/compose";
import { Portless } from "@localtree/core/portless";
import type { Session } from "@localtree/core/session/schema";
import { io } from "@localtree/support/io";
import { inherit } from "@localtree/support/process/env";
import { Identity } from "@localtree/support/process/identity";
import type { ExecutionOptions } from "@localtree/support/process/run";
import { run } from "@localtree/support/process/run";

export const ownedRoutes = Effect.fn("Session.ownedRoutes")(function* (
  options: ExecutionOptions,
  processes: Session["processes"],
  compose?: Session["compose"],
) {
  const routes = yield* Portless.list(options);

  // Portless lists the entire proxy. Even unrelated projects can use the same workspace name.
  const candidates = [...new Set(routes.map(({ pid }) => pid).filter((pid) => pid > 0))];
  const pids = new Set(yield* io(() => Identity.ownedPids(processes, candidates)));
  return routes.filter((route) => pids.has(route.pid) || (compose && Compose.owns(compose, route)));
});

const registered = Effect.fn("Session.registered")(function* (session: Session) {
  const selected = yield* ownedRoutes(
    { cwd: session.root, env: { ...inherit(), ...session.env } },
    session.processes,
    session.compose,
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
