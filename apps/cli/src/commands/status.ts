import { defineCommand } from "crustjs";

export default defineCommand(
  "status",
  { description: "Show this worktree’s session and application URLs" },
  (command) =>
    command.action(async ({ exitCode }) => {
      const { actions, run } = await import("@localtree/cli/run");
      exitCode(await run("status", actions.status(process.cwd())));
    }),
);
