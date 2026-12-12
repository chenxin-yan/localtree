import { Context, Data, Effect, Layer } from "effect";

import type { ExecutionOptions, Executor, ProcessResult } from "@localtree/support/process/run";
import { toError } from "@localtree/support/utils/error";

export class CaptureError extends Data.TaggedError("CaptureError")<{
  message: string;
  cause: unknown;
}> {}

/** Run inspections through the session owner so child processes are tracked and reaped. */
export class Capture extends Context.Service<
  Capture,
  (command: Array<string>, options: ExecutionOptions) => Effect.Effect<ProcessResult, CaptureError>
>()("@localtree/core/Capture") {
  static layer(execute: Executor) {
    return Layer.succeed(Capture, (command, options) =>
      Effect.tryPromise({
        try: (signal) =>
          execute(command, {
            ...options,
            shouldCapture: true,
            signal: options.signal ? AbortSignal.any([signal, options.signal]) : signal,
          }),
        catch: (cause) => new CaptureError({ message: toError(cause).message, cause }),
      }),
    );
  }
}
