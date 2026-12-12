import { existsSync } from "node:fs";
import { readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { Schema } from "effect";
import { execa } from "execa";

import { getAttributions } from "./github";
import { insertRelease, parseNotes, renderNotes } from "./notes";

const decodePackage = Schema.decodeUnknownSync(Schema.Struct({ version: Schema.String }));

async function main() {
  const [, , command, ...staged] = process.argv;
  // Versioning consumes every pending changeset, even when the caller passes paths.
  const paths =
    command === "check" && staged.length
      ? staged
      : (await readdir(".changeset")).map((name) => path.join(".changeset", name));
  const files = paths
    .filter((file) => {
      const name = path.basename(file);
      return (
        name.endsWith(".md") &&
        !name.startsWith(".") &&
        name.toLowerCase() !== "readme.md" &&
        !["AGENTS.md", "CLAUDE.md", "GEMINI.md"].includes(name)
      );
    })
    .sort();
  const changesets = await Promise.all(
    files.map(async (file) => parseNotes(file, await readFile(file, "utf8"))),
  );
  if (command !== "version" || !files.length) {
    return;
  }

  const credits = await getAttributions(files);
  const notes = renderNotes(
    changesets.map((entries, index) => ({ entries, attribution: credits[index] })),
  );
  // Format just this release so earlier entries stay byte-for-byte intact.
  const { stdout } = await execa("vp", ["fmt", "--stdin-filepath=CHANGELOG.md"], {
    input: notes,
    preferLocal: true,
  });
  const history = existsSync("CHANGELOG.md") ? await readFile("CHANGELOG.md", "utf8") : "";

  await execa("changeset", ["version"], { preferLocal: true, stdio: "inherit" });
  const { version } = decodePackage(JSON.parse(await readFile("package.json", "utf8")));
  await writeFile("CHANGELOG.md", insertRelease(history, version, stdout));
}

try {
  await main();
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
