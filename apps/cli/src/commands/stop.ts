import { defineCommand } from "@crustjs/core";

export default defineCommand(
  "stop",
  { description: "Stop this worktree’s session or all active sessions" },
  (command) =>
    command
      .flags({
        name: "all",
        type: "boolean",
        description: "Stop active sessions across all worktrees",
      })
      .action(async ({ flags }) => {
        const { actions, run } = await import("@localtree/cli/run");
        await run("stop", flags.all ? actions.stopAll() : actions.stop(process.cwd()));
      }),
);
