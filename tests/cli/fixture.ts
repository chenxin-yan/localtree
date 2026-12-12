import path from "node:path";
import { pathToFileURL } from "node:url";

import { execa } from "execa";

import { Cli, CliArgs, createTempDir } from "@tests/helpers";

export async function invoke(args: Array<string>, cwd: string, state?: string) {
  return await execa(process.execPath, [...CliArgs, ...args], {
    cwd,
    env: {
      LOCALTREE_STATE_DIR: state ?? (await createTempDir()),
      NO_COLOR: "1",
      TSX_TSCONFIG_PATH: path.resolve("tsconfig.json"),
    },
    reject: false,
  });
}

export async function terminal(args: Array<string>, cwd: string, columns = 80) {
  return await execa(
    process.execPath,
    [
      ...CliArgs.slice(0, -1),
      "--input-type=module",
      "-e",
      `for (const stream of [process.stdout, process.stderr]) {
        Object.defineProperties(stream, { isTTY: { value: true }, columns: { value: ${columns} } });
      }
      await import(process.argv[1]);`,
      pathToFileURL(Cli).href,
      ...args,
    ],
    {
      cwd,
      env: {
        CI: "false",
        NO_COLOR: "1",
        FORCE_COLOR: undefined,
        LOCALTREE_STATE_DIR: await createTempDir(),
        TSX_TSCONFIG_PATH: path.resolve("tsconfig.json"),
      },
    },
  );
}
