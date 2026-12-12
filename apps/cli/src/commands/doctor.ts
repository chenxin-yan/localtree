import { defineCommand } from "@crustjs/core";

export default defineCommand(
  "doctor",
  { description: "Check dependencies, project configuration, and session health" },
  (command) =>
    command
      .args({ name: "profile", type: "string", description: "Configuration profile to check" })
      .action(async ({ args }) => {
        const { actions, run } = await import("@localtree/cli/run");
        await run("doctor", actions.doctor(process.cwd(), args.profile));
      }),
);
