import { fork } from "node:child_process";

import { Effect } from "effect";

import type { Result, Running } from "@localtree/core/session/launch";
import { restore } from "@localtree/core/session/protocol";
import type { Request, Response, SessionOptions } from "@localtree/core/session/protocol";
import { io } from "@localtree/support/io";
import type { ProcessResult } from "@localtree/support/process/run";

const DiagnosticLimit = 8000;

export function scopedSession<A, E, R>(
  options: SessionOptions,
  use: (session: Running) => Effect.Effect<A, E, R>,
): Effect.Effect<A, E | Error, R> {
  return Effect.acquireUseRelease(
    io(() => connect(options)),
    use,
    (session) => Effect.asVoid(io(() => session.stop())),
  );
}

function spawnOwner(detached: boolean) {
  const isSource = import.meta.url.endsWith(".ts");
  const worker = new URL(isSource ? "../worker.ts" : "./worker.js", import.meta.url);

  return fork(worker, [], {
    // Windows ends attached children with their parent, before the owner can clean up after a
    // caller that exits without stopping. Detached, it outlives the caller as on POSIX.
    detached: detached || process.platform === "win32",
    // Keep the caller’s eval and debug flags out of the owner process.
    execArgv: isSource ? ["--import", import.meta.resolve("tsx")] : [],
    stdio: detached ? ["ignore", "ignore", "ignore", "ipc"] : ["inherit", "ignore", "pipe", "ipc"],
    windowsHide: true,
  });
}

// Keep IPC open until the launcher has received readiness and acknowledged ownership transfer.
// Losing the launcher during startup still triggers the worker's ordinary rollback.
export async function detach(options: SessionOptions, signal: AbortSignal) {
  signal.throwIfAborted();
  const child = spawnOwner(true);
  const started = Promise.withResolvers<void>();
  function send(message: Request) {
    child.send(message, (error) => {
      if (error) {
        started.reject(error);
      }
    });
  }
  const stop = () => send({ type: "stop" });
  signal.addEventListener("abort", stop, { once: true });
  child.on("message", (message: Response) => {
    if (message.type === "ready" && !signal.aborted) {
      signal.removeEventListener("abort", stop);
      send({ type: "detach" });
    } else if (message.type === "detached") {
      started.resolve();
    } else if (message.type === "error") {
      started.reject(restore(message.error));
    }
  });
  child.once("error", started.reject);
  child.once("exit", () => started.reject(new Error("Session owner exited before detaching.")));
  try {
    send({ ...options, type: "start", detached: true });
    await started.promise;
    return child.pid;
  } finally {
    signal.removeEventListener("abort", stop);
    if (child.connected) {
      child.disconnect();
    }
    child.unref();
  }
}

export async function connect(options: SessionOptions): Promise<Running> {
  const child = spawnOwner(false);
  const ready = Promise.withResolvers<Running>();
  const completion = Promise.withResolvers<Result>();
  const pending = new Map<number, ReturnType<typeof Promise.withResolvers<ProcessResult>>>();
  let sequence = 0;
  let isFinished = false;
  let isStopping = false;
  let diagnostic = "";
  child.stderr?.on("data", (chunk: Buffer) => {
    diagnostic = (diagnostic + chunk.toString()).slice(-DiagnosticLimit);
  });
  // Completion may precede the caller attaching a handler (including failed startup).
  void completion.promise.catch(() => {
    // The original promise remains rejected for the caller to observe.
  });

  function fail(error: Error): void {
    isFinished = true;
    ready.reject(error);
    completion.reject(error);

    for (const request of pending.values()) {
      request.reject(error);
    }

    pending.clear();
  }

  function send(message: Request): void {
    if (!child.connected) {
      fail(new Error("Session owner disconnected"));

      return;
    }

    child.send(message, (error) => {
      if (error && !isFinished) {
        fail(error);
        child.kill("SIGTERM");
      }
    });
  }

  child.on("message", (message: Response) => {
    switch (message.type) {
      case "ready": {
        ready.resolve({
          ...message.session,
          async exec(command) {
            if (isFinished || isStopping) {
              throw new Error("The session has stopped");
            }

            const request = Promise.withResolvers<ProcessResult>();
            const id = sequence;
            sequence += 1;
            pending.set(id, request);
            send({ command, id, type: "exec" });

            return await request.promise;
          },
          exited: completion.promise,
          stop() {
            if (!isFinished && !isStopping) {
              isStopping = true;
              send({ type: "stop" });
            }

            return completion.promise;
          },
        });
        break;
      }

      case "exit": {
        isFinished = true;
        completion.resolve(message.result);
        break;
      }

      case "error": {
        fail(restore(message.error));
        break;
      }

      case "result": {
        pending.get(message.id)?.resolve(message.result);
        pending.delete(message.id);
        break;
      }

      case "failure": {
        pending.get(message.id)?.reject(restore(message.error));
        pending.delete(message.id);
        break;
      }

      default: {
        fail(new Error("Invalid session response"));
      }
    }
  });
  child.once("error", fail);
  child.once("close", (code, signal) => {
    if (!isFinished) {
      fail(
        new Error(`Session owner exited unexpectedly (${signal ?? code}): ${diagnostic.trim()}`),
      );
    }

    for (const request of pending.values()) {
      request.reject(new Error("The session has stopped"));
    }

    pending.clear();
  });
  send({ ...options, type: "start" });

  return await ready.promise;
}
