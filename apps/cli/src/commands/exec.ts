import { defineCommand } from "crustjs";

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
    command
      .args({ name: "command", type: "string", variadic: "afterDoubleDash" })
      .action(async ({ args, signal, exitCode }) => {
        const { actions, run } = await import("@localtree/cli/run");
        exitCode(await run("exec", actions.exec(process.cwd(), args.command ?? [], signal)));
      }),
);
