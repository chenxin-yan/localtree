import { defineCommand } from "@crustjs/core";

export default defineCommand(
  "init",
  { description: "Discover applications and suggest a worktree configuration" },
  (command) =>
    command
      .flags(
        {
          name: "json",
          type: "boolean",
          description: "Print suggested configuration without writing files",
        },
        {
          name: "yes",
          short: "y",
          type: "boolean",
          description: "Save new settings without prompting",
        },
      )
      .action(async ({ flags, stdout }) => {
        const { Effect } = await import("effect");
        const { Init } = await import("@localtree/core/init");
        const { confirm, isTTY } = await import("@clack/prompts");
        const { createUI } = await import("@localtree/cli/ui/index");
        const ui = flags.json ? undefined : createUI("init");
        const action = Effect.gen(function* () {
          const { root, config } = yield* Init.discover(process.cwd());
          const contents = JSON.stringify(config, null, 2);
          if (!ui) {
            stdout(contents);
            return;
          }
          ui.info(contents);
          const interactive = isTTY(process.stdin) && isTTY(process.stdout);
          const save =
            flags.yes ||
            (interactive &&
              (yield* Effect.promise(() => confirm({ message: `Save ${Init.filename}?` }))) ===
                true);
          if (save) {
            yield* Init.save(root, config);
            ui.end(`Created ${Init.filename}. Run localtree doctor to check the settings.`);
          } else {
            ui.end("No files written. Use --yes to save these settings.", "hint");
          }
        });
        await Effect.runPromise(
          action.pipe(
            Effect.catch((error) =>
              Effect.sync(() => {
                process.exitCode = 1;
                if (ui) {
                  ui.error(error.message);
                  ui.end("Setup stopped.", "error");
                } else {
                  process.stderr.write(`${error.message}\n`);
                }
              }),
            ),
          ),
        );
      }),
);
