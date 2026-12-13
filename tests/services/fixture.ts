import { realpath } from "node:fs/promises";
import path from "node:path";

import { execa } from "execa";

import { Store } from "@localtree/core/session/store";
import {
  CliArgs,
  createGitRepo,
  createTempDir,
  prependPath,
  writeExecutable,
} from "@tests/helpers";

export async function fixture(ca?: string) {
  const root = await realpath(await createGitRepo());
  const state = await createTempDir();
  const bin = await createTempDir();
  const env = {
    ...prependPath(process.env, bin),
    LOCALTREE_STATE_DIR: state,
    PORTLESS: "1",
    TSX_TSCONFIG_PATH: path.resolve("tsconfig.json"),
  };
  await writeExecutable(
    bin,
    "portless",
    `
    const [action, name, ...args] = process.argv.slice(2);
    if (action === "--version") console.log(${JSON.stringify(ca ? "0.19.0" : "0.18.1")});
    else if (action === "env" && ${Boolean(ca)}) console.log(JSON.stringify({ NODE_EXTRA_CA_CERTS: ${JSON.stringify(ca)}, UNRELATED: "private-marker" }));
    else if (action === "proxy") console.log("HTTP proxy started on port 8443");
    else if (action === "get") console.log("https://" + name + ".test:8443");
    else if (action === "list") console.log('{"routes":[]}');
    else if (action === "run") {
      const host = process.argv[process.argv.indexOf("--name")+1];
      const url="https://" + host + ".test:8443";
      console.error("\\nportless\\n");
      console.error("  Proxy is running");
      console.error("  " + host + ".test (auto-resolves to 127.0.0.1)");
      console.error("  Warning: check your certificate");
      console.error("  Using port 4567");
      console.error("  -> " + url);
      console.error("Running: PORT=4567 HOST=127.0.0.1 PORTLESS_URL=" + url + " node server.cjs");
      require("node:fs").writeFileSync("route",host);
      require(require("node:path").join(process.cwd(),"server.cjs"));
    } else if (action !== "proxy") process.exit(9);
  `,
  );
  const run = (...command: Array<string>) =>
    execa(process.execPath, [...CliArgs, ...command], {
      cwd: root,
      env,
      reject: false,
      timeout: 30_000,
    });
  const store = new Store({ root }, state);
  return { root, run, store };
}
