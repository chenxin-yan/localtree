import { constants } from "node:os";

import spawn from "cross-spawn";

// This process starts inside Portless, after it has reserved the route and chosen PORT.
// Keep the original package script and its environment loader in the same process group.
const [file, ...args] = process.argv.slice(2);
const { PORT } = process.env;
if (!file || !PORT) {
  throw new Error("Expected a Vite command and a Portless-assigned port.");
}
const child = spawn(file, [...args, "--port", PORT, "--strictPort"], { stdio: "inherit" });
child.on("error", (error) => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
});
child.on("exit", (code, signal) => {
  process.exitCode = code ?? (signal ? 128 + constants.signals[signal] : 1);
});
