import { defineCommand } from "@crustjs/core";

export default defineCommand(
  "status",
  { description: "Show this worktree’s session and application URLs" },
  (command) =>
    command.action(async () => {
      const { actions, run } = await import("@localtree/cli/run");
      await run("status", actions.status(process.cwd()));
    }),
);
