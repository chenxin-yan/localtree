import { setInterval } from "node:timers/promises";

/** Calls `check` until it returns true or `timeout` ms pass. Resolves to the last result. */
export async function poll(
  check: () => boolean | Promise<boolean>,
  options: { every: number; timeout: number },
): Promise<boolean> {
  const deadline = Date.now() + options.timeout;

  if (await check()) {
    return true;
  }

  for await (const _ of setInterval(options.every)) {
    if (await check()) {
      return true;
    }

    if (Date.now() >= deadline) {
      return false;
    }
  }

  return false;
}
