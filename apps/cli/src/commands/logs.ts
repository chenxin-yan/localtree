import { defineCommand } from "@crustjs/core";

export default defineCommand(
  "logs",
  { description: "Print recent host application output from a detached session" },
  (command) =>
    command
      .args({ name: "service", type: "string", description: "Show one service’s output" })
      .action(async ({ args }) => {
        const { actions, run } = await import("@localtree/cli/run");
        await run("logs", actions.logs(process.cwd(), args.service));
      }),
);
