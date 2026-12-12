import { defineCommand } from "@crustjs/core";

export default defineCommand(
  "prune",
  { description: "Finish cleanup for stale sessions across all worktrees" },
  (command) =>
    command.action(async () => {
      const { actions, run } = await import("@localtree/cli/run");
      await run("prune", actions.prune());
    }),
);
