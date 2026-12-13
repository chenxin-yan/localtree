import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { connect, createServer } from "node:net";
import type { Socket } from "node:net";

import { Effect, Schedule, Stream } from "effect";

import type { Session } from "@localtree/core/session/schema";
import { ownedRoutes } from "@localtree/core/session/urls";
import { io } from "@localtree/support/io";
import { listener } from "@localtree/support/process/listener";
import type { ExecutionOptions } from "@localtree/support/process/run";
import { Terminal } from "@localtree/support/ui";
import { toError } from "@localtree/support/utils/error";
import { hash } from "@localtree/support/utils/hash";

const Poll = Schedule.spaced("250 millis");

// Keep the SDK pointed at a port we own, even while a dev server is restarting.
async function forward(
  port: number,
  target: { host: string; owns: (socket: Socket) => Promise<boolean> },
) {
  const clients = new Set<Socket>();
  const server = createServer({ allowHalfOpen: true }, (client) => {
    clients.add(client);
    const upstream = connect({ host: target.host, port, allowHalfOpen: true });
    const close = () => {
      clients.delete(client);
      client.destroy();
      upstream.destroy();
    };
    client.on("error", close).on("close", close);
    upstream.on("error", close).on("close", close);
    // Check the accepted socket before sending any bytes in either direction.
    void once(upstream, "connect")
      .then(async () => {
        if (await target.owns(upstream)) {
          client.pipe(upstream).pipe(client);
        } else {
          close();
        }
      })
      .catch(close);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    throw new Error("Could not bind the OpenTunnel forwarding port.");
  }
  return {
    address: `127.0.0.1:${address.port}`,
    close() {
      server.close();
      for (const client of clients) {
        client.destroy();
      }
    },
  };
}

const targets = Effect.fn("OpenTunnel.targets")(function* (
  routes: Array<{ name: string; url: string }>,
  processes: Session["processes"],
  options: ExecutionOptions,
) {
  const ports = yield* ownedRoutes(options, processes).pipe(
    Effect.map((owned) =>
      routes.flatMap(({ name, url }) => {
        const route = owned.find((entry) => entry.url === url);
        return route ? [{ name, route }] : [];
      }),
    ),
    Effect.repeat({ schedule: Poll, until: (found) => found.length === routes.length }),
  );
  const entries = yield* Effect.forEach(
    ports,
    Effect.fn(function* ({ name, route }) {
      while (true) {
        const target = yield* io(() => listener(processes, route));
        if (target) {
          const proxy = yield* Effect.acquireRelease(
            io(() => forward(route.port, target)),
            (proxy) => Effect.sync(() => proxy.close()),
          );
          return [name, proxy.address] as const;
        }
        yield* Effect.sleep("250 millis");
      }
    }),
    { concurrency: 4 },
  );
  return Object.fromEntries(entries);
});

export const prepareTunnel = Effect.fn("OpenTunnel.prepare")(function* (
  urls: Record<string, string>,
  root: string,
  signal: AbortSignal,
) {
  // The worktree lock also serializes the SDK's multi-file identity writes.
  const profile = `localtree-${hash(root).slice(0, 16)}`;
  const ui = yield* Terminal;
  ui.warn(`Anyone with a public URL can access these apps: ${Object.keys(urls).join(", ")}.`);
  const { OpenTunnelClient, publicUrl } = yield* io(() => import("@opentunnel/client/effect"));
  const client = yield* OpenTunnelClient.pipe(Effect.provide(OpenTunnelClient.layer()));
  const stopped = Effect.callback<never, Error>((resume) => {
    const stop = () => resume(Effect.fail(toError(signal.reason)));
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) {
      stop();
    }
    return Effect.sync(() => signal.removeEventListener("abort", stop));
  });
  const progress = ui.progress("Preparing OpenTunnel");
  const identity = yield* client.tunnel.ensure({ profile }).pipe(
    Effect.timeout("2 minutes"),
    Effect.ensuring(Effect.sync(() => progress.finish(0))),
    Effect.raceFirst(stopped),
    Effect.mapError((error) => new Error(`Could not prepare OpenTunnel. ${error.message}`)),
  );
  // Reuse the worktree certificate but give each session fresh public routes.
  const routes = Object.entries(urls).map(([key, url]) => ({
    key,
    url,
    name: randomBytes(16).toString("hex"),
  }));
  const publicUrls = Object.fromEntries(
    routes.map(({ key, name }) => [key, publicUrl(name, identity.hostname)]),
  );

  const connect = Effect.fn("OpenTunnel.connect")(function* (
    processes: Session["processes"],
    options: ExecutionOptions,
  ) {
    const addresses = yield* targets(routes, processes, options).pipe(
      Effect.raceFirst(stopped),
      Effect.timeout("60 seconds"),
      Effect.catchTag("TimeoutError", () =>
        Effect.fail(
          new Error("Timed out waiting for the exposed apps to listen on their Portless ports."),
        ),
      ),
    );
    const connection = yield* client.tunnel.connect({ profile, routes: addresses }).pipe(
      Effect.timeout("60 seconds"),
      Effect.raceFirst(stopped),
      Effect.mapError((error) => new Error(`Could not connect to OpenTunnel. ${error.message}`)),
    );
    if (connection.tunnel.hostname !== identity.hostname) {
      return yield* Effect.fail(
        new Error("OpenTunnel hostname changed during startup. Restart the session."),
      );
    }
    // The SDK queues every visitor event. Drain it even when no reconnects occur.
    yield* connection.events.pipe(
      Stream.dropWhile((event) => event.type !== "disconnected"),
      Stream.runForEach((event) =>
        Effect.sync(() => {
          if (event.type === "disconnected") {
            ui.ready("OpenTunnel disconnected. Reconnecting…");
          } else if (event.type === "connected") {
            ui.ready("OpenTunnel reconnected.");
          }
        }),
      ),
      Effect.forkScoped,
    );
    return connection;
  });
  return { publicUrls, connect };
});
