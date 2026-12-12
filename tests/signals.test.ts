import { Effect } from "effect";
import { expect, it } from "vite-plus/test";

import { signals } from "@localtree/support/process/signals";

it("removes both signal handlers when a command is interrupted", async () => {
  const before = [process.listenerCount("SIGINT"), process.listenerCount("SIGTERM")];
  const controller = new AbortController();
  let during: Array<number> = [];
  const command = Effect.gen(function* () {
    yield* signals;
    during = [process.listenerCount("SIGINT"), process.listenerCount("SIGTERM")];
    controller.abort();
    yield* Effect.never;
  });
  const exit = await Effect.runPromiseExit(Effect.scoped(command), { signal: controller.signal });
  expect(during).toEqual(before.map((count) => count + 1));
  expect(exit._tag).toBe("Failure");
  expect([process.listenerCount("SIGINT"), process.listenerCount("SIGTERM")]).toEqual(before);
});
