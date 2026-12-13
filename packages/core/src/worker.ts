import { Effect } from "effect";

import { launch } from "@localtree/core/session/launch";
import type { Active } from "@localtree/core/session/launch";
import { failure } from "@localtree/core/session/protocol";
import type { Request, Response } from "@localtree/core/session/protocol";
import { signals } from "@localtree/support/process/signals";
import { Silent, Terminal } from "@localtree/support/ui";
import { toError } from "@localtree/support/utils/error";

const controller = new AbortController();
let session: Active | undefined;
let isStarted = false;
let detached = false;

function send(message: Response): void {
  if (process.connected) {
    process.send?.(message, () => {
      // The caller may have disconnected before receiving the response.
    });
  }
}

async function receive(message: Request): Promise<void> {
  if (message.type === "detach") {
    if (session) {
      detached = true;
      send({ type: "detached" });
    }
    return;
  }

  if (message.type === "stop") {
    controller.abort();

    return;
  }

  if (message.type === "exec") {
    try {
      if (!session) {
        throw new Error("The session is not running");
      }

      send({
        id: message.id,
        result: await session.exec(message.command),
        type: "result",
      });
    } catch (error) {
      send({
        error: failure(toError(error)),
        id: message.id,
        type: "failure",
      });
    }

    return;
  }

  if (isStarted) {
    return;
  }

  isStarted = true;

  try {
    const owner = Effect.gen(function* () {
      const watcher = yield* signals;
      const signal = AbortSignal.any([watcher.signal, controller.signal]);
      const code = yield* launch(
        message.cwd,
        message.config,
        signal,
        (active) => {
          session = active;
          const { env, profile, publicUrls, workspace } = active;
          send({ session: { env, profile, publicUrls, workspace }, type: "ready" });
        },
        message.profile,
        message,
      );
      return watcher.getExitCode() || code;
    });
    const code = await Effect.runPromise(
      Effect.scoped(owner).pipe(Effect.provideService(Terminal, Silent)),
    );
    send({ result: { code }, type: "exit" });
  } catch (error) {
    send({
      error: failure(toError(error)),
      type: "error",
    });
  } finally {
    if (process.connected) {
      process.disconnect?.();
    }
  }
}

process.on("message", (message: Request) => {
  void receive(message);
});

process.once("disconnect", () => {
  if (!detached) {
    controller.abort();
  }
});
