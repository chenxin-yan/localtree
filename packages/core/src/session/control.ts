import { readFile, writeFile } from "node:fs/promises";
import { setInterval } from "node:timers/promises";

import { Schema } from "effect";

import type { Session } from "@localtree/core/session/schema";
import type { Store } from "@localtree/core/session/store";
import { Identity, IdentitySchema } from "@localtree/support/process/identity";
import { errno } from "@localtree/support/utils/error";

// On Windows, process.kill ends the owner without cleanup. The owner reads a stop request
// from disk and raises SIGTERM itself so both platforms use the same shutdown handlers.
const IsWindows = process.platform === "win32";
const RequestInterval = 250;

/** Asks the session owner to stop and clean up. */
async function request(store: Store, session: Session, handoff = false): Promise<void> {
  if (handoff) {
    await store.requestHandoff(session.id);
  }
  if (IsWindows) {
    await writeFile(store.stopFile, session.id, { mode: 0o600 });
    return;
  }

  try {
    process.kill(session.pid, "SIGTERM");
  } catch (error) {
    if (!errno(error, "ESRCH")) {
      throw error;
    }
  }
}

const decodeOwner = Schema.decodeUnknownSync(Schema.fromJsonString(IdentitySchema));

async function handedOff(store: Store, id: string) {
  try {
    const owner = decodeOwner(await readFile(store.handoffFile(id), "utf8"));
    return owner.pid !== process.pid && (await Identity.matches(owner));
  } catch (error) {
    if (errno(error, "ENOENT")) {
      return false;
    }
    throw error;
  }
}

async function requested(store: Store, id: string) {
  try {
    return (await readFile(store.stopFile, "utf8")) === id;
  } catch (error) {
    if (errno(error, "ENOENT")) {
      return undefined;
    }

    throw error;
  }
}

async function watchRequests(store: Store, id: string, signal: AbortSignal): Promise<void> {
  for await (const _ of setInterval(RequestInterval, undefined, { ref: false, signal })) {
    if (await requested(store, id)) {
      process.emit("SIGTERM", "SIGTERM");
      return;
    }
  }
}

/** Delivers stop requests for this session until the caller disposes the listener. */
function listen(store: Store, id: string): () => void {
  const controller = new AbortController();
  if (IsWindows) {
    void watchRequests(store, id, controller.signal).catch(() => {
      // Disposal aborts the timer. If the file is unreadable, the caller can still use Ctrl+C.
    });
  }

  return () => controller.abort();
}

export const Control = { listen, request, handedOff };
