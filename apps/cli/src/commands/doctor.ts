import { defineCommand } from "crustjs";

export default defineCommand(
  "doctor",
  { description: "Check dependencies, project configuration, and session health" },
  (command) =>
    command
      .args({ name: "profile", type: "string", description: "Configuration profile to check" })
      .action(async ({ args, exitCode }) => {
        const { actions, run } = await import("@localtree/cli/run");
        exitCode(await run("doctor", actions.doctor(process.cwd(), args.profile)));
      }),
);
