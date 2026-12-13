import { appendFileSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { mkdir, readdir, readFile, rm } from "node:fs/promises";
import path from "node:path";

import type { Store } from "@localtree/core/session/store";
import { errno } from "@localtree/support/utils/error";

const Limit = 1024 * 1024;

function directory(store: Store) {
  return path.join(store.directory, "logs");
}

// Reset only after taking the owner lock. A competing start must not erase live output.
export async function openLogs(store: Store, detached: boolean) {
  const dir = directory(store);
  await rm(dir, { force: true, recursive: true });
  if (!detached) {
    return;
  }
  await mkdir(dir, { mode: 0o700 });
  return (key?: string) => {
    // Service keys are DNS labels. Prefix even reserved Windows device names (e.g. CON).
    const file = path.join(dir, `service-${key ?? "main"}.log`);
    writeFileSync(file, "", { flag: "wx", mode: 0o600 });
    let size = 0;
    let failed = false;
    return (chunk: string) => {
      if (failed) {
        return;
      }
      try {
        const bytes = Buffer.byteLength(chunk);
        if (size + bytes > Limit) {
          const tail = Buffer.concat([readFileSync(file), Buffer.from(chunk)]).subarray(-Limit / 2);
          const temporary = `${file}.tmp`;
          writeFileSync(temporary, tail, { flag: "wx", mode: 0o600 });
          renameSync(temporary, file);
          size = tail.length;
        } else {
          appendFileSync(file, chunk);
          size += bytes;
        }
      } catch {
        // A full disk must not crash the session owner from an output event handler.
        failed = true;
      }
    };
  };
}

export type Logs = Awaited<ReturnType<typeof openLogs>>;

export async function readLogs(store: Store, service?: string) {
  const dir = directory(store);
  const files = await readdir(dir, { withFileTypes: true }).catch((error: unknown) => {
    if (errno(error, "ENOENT")) {
      return [];
    }
    throw error;
  });
  const logs = files.filter(
    (entry) => entry.isFile() && /^service-[a-z0-9-]+\.log$/u.test(entry.name),
  );
  if (!logs.length) {
    throw new Error("No host application logs. Start a session with `localtree start --detach`.");
  }
  const selected = logs.filter((entry) => !service || entry.name === `service-${service}.log`);
  if (!selected.length) {
    throw new Error(`No logs for service "${service}".`);
  }
  for (const entry of selected) {
    const contents = await readFile(path.join(dir, entry.name), "utf8");
    if (!service) {
      process.stdout.write(`[${entry.name.slice("service-".length, -4)}]\n`);
    }
    process.stdout.write(contents);
    if (contents && !contents.endsWith("\n")) {
      process.stdout.write("\n");
    }
  }
}
