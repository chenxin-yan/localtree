import { defineCommand } from "crustjs";

export default defineCommand(
  "logs",
  { description: "Print recent host application output from a detached session" },
  (command) =>
    command
      .args({ name: "service", type: "string", description: "Show one service’s output" })
      .action(async ({ args, exitCode }) => {
        const { actions, run } = await import("@localtree/cli/run");
        exitCode(await run("logs", actions.logs(process.cwd(), args.service)));
      }),
);
