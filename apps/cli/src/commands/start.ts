import { defineCommand } from "@crustjs/core";

export default defineCommand(
  "start",
  { description: "Start development in this worktree" },
  (command) =>
    command
      .args({ name: "profile", type: "string", description: "Configuration profile to start" })
      .flags(
        { name: "detach", type: "boolean", description: "Run in the background after startup" },
        {
          name: "expose",
          type: "boolean",
          description: "Share all managed HTTP apps publicly through OpenTunnel",
        },
        {
          name: "verbose",
          type: "boolean",
          description: "Show full commands and tool output during startup and shutdown",
        },
      )
      .action(async ({ args, flags }) => {
        const { actions, run } = await import("@localtree/cli/run");
        await run("start", actions.start(process.cwd(), args.profile, flags), flags.verbose);
      }),
);
