import { defineCommand } from "@crustjs/core";

export default defineCommand(
  "exec",
  {
    description: "Run a command with the active session’s environment",
    sections: [
      {
        body: "Start a session first. Pass the command after exec, optionally preceded by --. The child receives all remaining arguments, including --help and --version.",
        title: "Argument Forwarding",
      },
    ],
    usage: "localtree exec <command...>",
  },
  (command) =>
    command.action(async ({ rawArgs }) => {
      const { actions, run } = await import("@localtree/cli/run");
      await run("exec", actions.exec(process.cwd(), rawArgs));
    }),
);
