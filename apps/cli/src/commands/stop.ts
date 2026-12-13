import { defineCommand } from "@crustjs/core";

export default defineCommand(
  "stop",
  { description: "Stop this worktree’s session or all active sessions" },
  (command) =>
    command
      .flags(
        {
          name: "all",
          type: "boolean",
          description: "Stop active sessions across all worktrees",
        },
        {
          name: "volumes",
          type: "boolean",
          description: "Delete this worktree’s Compose volumes and their data",
        },
      )
      .action(async ({ flags }) => {
        if (flags.all && flags.volumes) {
          throw new Error("Cannot combine --volumes with --all. Choose a single worktree.");
        }
        const { actions, run } = await import("@localtree/cli/run");
        await run(
          "stop",
          flags.all ? actions.stopAll() : actions.stop(process.cwd(), flags.volumes),
        );
      }),
);
