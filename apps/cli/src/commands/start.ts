import { defineCommand } from "crustjs";

export default defineCommand(
  "start",
  { description: "Start development in this worktree" },
  (command) =>
    command
      .args({ name: "profile", type: "string", description: "Configuration profile to start" })
      .flags({
        detach: {
          type: "boolean",
          negatable: true,
          description: "Run in the background after startup",
        },
        expose: {
          type: "boolean",
          negatable: true,
          description: "Share all managed HTTP apps publicly through OpenTunnel",
        },
        verbose: {
          type: "boolean",
          negatable: true,
          description: "Show full commands and tool output during startup and shutdown",
        },
      })
      .action(async ({ args, flags, signal, exitCode }) => {
        const { actions, run } = await import("@localtree/cli/run");
        signal.throwIfAborted();
        exitCode(
          await run("start", actions.start(process.cwd(), args.profile, flags), flags.verbose),
        );
      }),
);
