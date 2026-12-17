import { defineCommand } from "crustjs";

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
      .args({ name: "args", type: "string", variadic: "afterDoubleDash" })
      .action(async ({ args: { target, args }, signal, exitCode }) => {
        const { actions, run } = await import("@localtree/cli/run");
        exitCode(await run("run", actions.script(process.cwd(), target, args ?? [], signal)));
      }),
);
