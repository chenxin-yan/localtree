import { Effect } from "effect";

import { toError } from "@localtree/support/utils/error";

/** Keep the original Node error, including its code, when crossing into Effect. */
export function io<A>(operation: (signal: AbortSignal) => Promise<A>) {
  return Effect.tryPromise({ try: operation, catch: toError });
}
