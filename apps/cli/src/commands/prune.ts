import { defineCommand } from "crustjs";

export default defineCommand(
  "prune",
  { description: "Finish cleanup for stale sessions across all worktrees" },
  (command) =>
    command.action(async ({ exitCode }) => {
      const { actions, run } = await import("@localtree/cli/run");
      exitCode(await run("prune", actions.prune()));
    }),
);
