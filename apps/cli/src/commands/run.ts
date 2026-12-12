import { defineCommand } from "@crustjs/core";

export default defineCommand(
  "run",
  {
    description: "Run a package script with the active service environment",
    usage: "localtree run [service] <script> [-- <args...>]",
    sections: [
      {
        title: "Examples",
        body: "localtree run api migrate\nlocaltree run web test -- --watch\nlocaltree run migrate",
      },
    ],
  },
  (command) =>
    command
      .args({
        name: "target",
        type: "string",
        variadic: true,
        required: true,
        description: "Script name, preceded by the service name when several are active",
      })
      .action(async ({ args, rawArgs }) => {
        const { actions, run } = await import("@localtree/cli/run");
        await run("run", actions.script(process.cwd(), args.target, rawArgs));
      }),
);
