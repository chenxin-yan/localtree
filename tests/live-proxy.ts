import path from "node:path";

import { execa } from "execa";
import getPort from "get-port";

import { CliArgs, createTempDir } from "@tests/helpers";

export async function createLiveProxy() {
  const state = await createTempDir();
  const port = await getPort({ host: "127.0.0.1" });
  const env = {
    // Let each package manager set its own identifier instead of inheriting the test runner's.
    npm_config_user_agent: undefined,
    LOCALTREE_STATE_DIR: state,
    PORTLESS: "1",
    PORTLESS_PORT: String(port),
    PORTLESS_HTTPS: "0",
    PORTLESS_LAN: "0",
    PORTLESS_STATE_DIR: path.join(state, "portless"),
    PORTLESS_SYNC_HOSTS: "0",
    PORTLESS_TLD: "localhost",
    TSX_TSCONFIG_PATH: path.resolve("tsconfig.json"),
  };
  const run = (cwd: string, ...command: Array<string>) =>
    execa(process.execPath, [...CliArgs, ...command], { cwd, env, reject: false });
  const read = async (hostname: string) => {
    const response = await execa(
      "curl",
      [
        "-fsS",
        "--noproxy",
        "*",
        "--max-time",
        "2",
        "--resolve",
        `${hostname}.localhost:${port}:127.0.0.1`,
        `http://${hostname}.localhost:${port}`,
      ],
      { reject: false },
    );
    return response.stdout;
  };
  const stopProxy = (cwd: string) =>
    execa("portless", ["proxy", "stop"], { cwd, env, reject: false });

  return { port, run, read, stopProxy };
}
