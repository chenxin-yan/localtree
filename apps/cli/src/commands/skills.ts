import { defineCommand } from "@crustjs/core";

async function show({ stdout }: { stdout: (text: string) => void }, names?: ReadonlyArray<string>) {
  const { Effect } = await import("effect");
  const { list, get } = await import("@localtree/cli/skills");
  if (names) {
    stdout(await Effect.runPromise(get(names)));
    return;
  }

  const { createUI } = await import("@localtree/cli/ui/index");
  await Effect.runPromise(list(createUI("skills")));
}

export default defineCommand(
  "skills",
  {
    aliases: ["skill"],
    description: "List agent guides for this CLI version",
    sections: [{ title: "Getting Started", body: "localtree skills get core" }],
  },
  (command) =>
    command
      .add(
        defineCommand("list", { description: "List available guides" }, (sub) =>
          sub.action((context) => show(context)),
        ),
      )
      .add(
        defineCommand("get", { description: "Print one or more guides as Markdown" }, (sub) =>
          sub
            .args({ name: "name", type: "string", required: true, variadic: true })
            .action((context) => show(context, context.args.name)),
        ),
      )
      .action((context) => show(context)),
);
