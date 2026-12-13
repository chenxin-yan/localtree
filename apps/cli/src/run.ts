import type { Scope } from "effect";
import { Effect } from "effect";

import { createUI } from "@localtree/cli/ui/index";
import type { Command } from "@localtree/cli/ui/index";
import { exec, logs, script, start, status, stop } from "@localtree/core/actions";
import { Capture } from "@localtree/core/capture";
import { doctor as diagnose } from "@localtree/core/doctor";
import { list, prune, stopAll } from "@localtree/core/sessions";
import { run as execute } from "@localtree/support/process/run";
import type { UI } from "@localtree/support/ui";
import { Silent, Terminal } from "@localtree/support/ui";

function doctor(cwd: string, profile?: string) {
  return diagnose(cwd, profile).pipe(Effect.provide(Capture.layer(execute)));
}

export const actions = { doctor, exec, list, logs, prune, script, start, status, stop, stopAll };

export async function run(
  command: Command | "logs" | "exec" | "run",
  action: Effect.Effect<number, Error, UI | Scope.Scope>,
  verbose = false,
) {
  const passthrough = command === "logs" || command === "exec" || command === "run";
  const ui = passthrough ? Silent : createUI(command, verbose);
  const program = action.pipe(Effect.scoped, Effect.provideService(Terminal, ui));
  process.exitCode = await Effect.runPromise(
    passthrough
      ? program
      : program.pipe(
          Effect.match({
            onFailure(error) {
              ui.error(error.message);
              ui.end(`localtree ${command} failed.`, "error");
              return 1;
            },
            onSuccess: (code) => code,
          }),
        ),
  );
}
