import { defineCommand } from "@crustjs/core";

export default defineCommand(
  "list",
  { description: "Show active and stale sessions across all worktrees" },
  (command) =>
    command.action(async () => {
      const { actions, run } = await import("@localtree/cli/run");
      await run("list", actions.list());
    }),
);
