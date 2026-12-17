import { defineCommand } from "crustjs";

export default defineCommand(
  "list",
  { description: "Show active and stale sessions across all worktrees" },
  (command) =>
    command.action(async ({ exitCode }) => {
      const { actions, run } = await import("@localtree/cli/run");
      exitCode(await run("list", actions.list()));
    }),
);
