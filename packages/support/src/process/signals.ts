import { Effect } from "effect";

import { errno } from "@localtree/support/utils/error";

/** Turns SIGINT/SIGTERM into an abort signal and a conventional exit code until disposed. */
interface Watcher extends Disposable {
  readonly signal: AbortSignal;
  getExitCode: () => number;
}

function watch(): Watcher {
  const controller = new AbortController();
  let code = 0;

  const interrupt = () => {
    code ||= 130;
    controller.abort();
  };

  const terminate = () => {
    code ||= 143;
    controller.abort();
  };

  process.on("SIGINT", interrupt);
  process.on("SIGTERM", terminate);

  const dispose = () => {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", terminate);
  };

  return {
    [Symbol.dispose]: dispose,
    getExitCode: () => code,
    signal: controller.signal,
  };
}

export function alive(pid: number): boolean {
  try {
    return process.kill(pid, 0);
  } catch (error) {
    return errno(error, "EPERM");
  }
}

export const signals = Effect.acquireDisposable(Effect.sync(watch));
