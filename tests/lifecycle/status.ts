import { Effect } from "effect";
import { afterEach, vi } from "vite-plus/test";

import { status } from "@localtree/core/actions";
import { Silent, Terminal } from "@localtree/support/ui";

afterEach(() => {
  vi.unstubAllEnvs();
});

// Repeated reads use the real owner, saved environment and route probes in one caller.
export async function inspectStatus(root: string, env: NodeJS.ProcessEnv) {
  const searchPath = Object.keys(env).find((name) => name.toUpperCase() === "PATH") ?? "PATH";
  vi.stubEnv(searchPath, env[searchPath]);
  vi.stubEnv("LOCALTREE_STATE_DIR", env.LOCALTREE_STATE_DIR);
  vi.stubEnv("PORTLESS_STATE_DIR", env.PORTLESS_STATE_DIR);

  const fields: Record<string, string> = {};
  const messages: Array<string> = [];
  const record = (message: string) => messages.push(message);
  const code = await Effect.runPromise(
    status(root).pipe(
      Effect.provideService(Terminal, {
        ...Silent,
        panel: (_, values) => {
          Object.assign(fields, values);
          messages.push(...Object.values(values));
        },
        success: record,
        info: record,
        warn: record,
        end: record,
        error: record,
      }),
    ),
  );
  return { code, fields, output: messages.join("\n") };
}
