import { defineCommand } from "crustjs";

export default defineCommand(
  "stop",
  { description: "Stop this worktree’s session or all active sessions" },
  (command) =>
    command
      .flags({
        all: {
          type: "boolean",
          negatable: true,
          description: "Stop active sessions across all worktrees",
        },
        volumes: {
          type: "boolean",
          negatable: true,
          description: "Delete this worktree’s Compose volumes and their data",
        },
      })
      .action(async ({ flags, exitCode }) => {
        if (flags.all && flags.volumes) {
          throw new Error("Cannot combine --volumes with --all. Choose a single worktree.");
        }
        const { actions, run } = await import("@localtree/cli/run");
        const action = flags.all ? actions.stopAll() : actions.stop(process.cwd(), flags.volumes);
        exitCode(await run("stop", action));
      }),
);
