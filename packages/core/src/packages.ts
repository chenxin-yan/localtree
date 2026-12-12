import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";

import { Schema } from "effect";

import { errno } from "@localtree/support/utils/error";

export const ManagerSchema = Schema.Literals(["npm", "pnpm", "yarn", "bun"]);
const isManager = Schema.is(ManagerSchema);
const Lockfiles = {
  "pnpm-lock.yaml": "pnpm",
  "yarn.lock": "yarn",
  "bun.lock": "bun",
  "bun.lockb": "bun",
  "package-lock.json": "npm",
} as const;

const decodeManifest = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      name: Schema.optional(Schema.String),
      localtree: Schema.optional(Schema.Unknown),
      scripts: Schema.optional(Schema.Record(Schema.String, Schema.String)),
      workspaces: Schema.optional(Schema.Unknown),
      packageManager: Schema.optional(Schema.String),
    }),
  ),
);

async function manifest(cwd: string) {
  const file = path.join(cwd, "package.json");
  try {
    return decodeManifest(await readFile(file, "utf8"));
  } catch (error) {
    if (errno(error, "ENOENT")) {
      return undefined;
    }
    throw new Error(`Cannot read package manifest at ${file}`, { cause: error });
  }
}

function detect(cwd: string, declared?: string) {
  const name = declared?.split("@")[0];
  if (isManager(name)) {
    return name;
  }
  for (const [file, manager] of Object.entries(Lockfiles)) {
    if (existsSync(path.join(cwd, file))) {
      return manager;
    }
  }
  return undefined;
}

// A service's declaration and lockfiles take precedence over the workspace defaults.
function manager(cwd: string, root: string, declared?: string, rootManager?: string) {
  const local = detect(cwd, declared);
  if (local || cwd === root) {
    return local ?? "npm";
  }
  return detect(root, rootManager) ?? "npm";
}

function localEnvironment(env: Record<string, string>, cwd: string, root: string) {
  const key =
    process.platform === "win32"
      ? (Object.keys(env).find((name) => name.toUpperCase() === "PATH") ?? "PATH")
      : "PATH";
  const bins = [...new Set([cwd, root])].map((dir) => path.join(dir, "node_modules", ".bin"));
  return { ...env, [key]: [...bins, env[key]].filter(Boolean).join(path.delimiter) };
}

export const Packages = { isManager, localEnvironment, manager, manifest };
