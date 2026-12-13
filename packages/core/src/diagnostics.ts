import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { parseEnv } from "node:util";

import type { Effect } from "effect";

import type { Services } from "@localtree/core/services";
import { GeneratedVariables } from "@localtree/core/workspace/env";
import { errno } from "@localtree/support/utils/error";

type Service = Effect.Success<ReturnType<typeof Services.plan>>["services"][number];

const PortlessKeys = ["PORT", "HOST", "PORTLESS_URL"];
const ProxyOptions = ["PORTLESS_PORT", "PORTLESS_HTTPS", "PORTLESS_TLD", "PORTLESS_STATE_DIR"];
const MaxFileSize = 1024 * 1024;

// Only inspect literal paths in the active scripts. Never expand shell syntax or run an env loader.
function sources(script: string) {
  const files = new Set<string>();
  const wrapper = /(?:^|\s)(?:(dotenvx|varlock)\s+run\b|(dotenv)(?=\s+run\b|\s+-))/u.exec(script);
  const loader = wrapper?.[1] ?? wrapper?.[2];
  let args = wrapper ? (script.slice(wrapper.index).split(/\s+--(?:\s|$)/u)[0] ?? "") : "";
  if (loader === "dotenv") {
    // dotenv run accepts a child command without a -- separator.
    const tokens = args.trim().split(/\s+/u);
    let end = tokens[1] === "run" ? 2 : 1;
    while (tokens[end]?.startsWith("-")) {
      end += ["-e", "-f", "--file"].includes(tokens[end] ?? "") ? 2 : 1;
    }
    args = tokens.slice(0, end).join(" ");
  }
  let override: string | undefined;
  if (loader === "dotenvx" && /\s(?:--overload|-o)(?:\s|$)/u.test(args)) {
    override = "dotenvx --overload";
  } else if (loader === "dotenv" && /\s(?:--override|-o)(?:\s|$)/u.test(args)) {
    override = "dotenv --override";
  }
  const flags =
    loader === "varlock"
      ? /\s(?:--path|-p)(?:=|\s+)(\S+)/gu
      : loader === "dotenv"
        ? /\s(?:--file|-f|-e)(?:=|\s+)(\S+)/gu
        : /\s(?:--file|--env-file|-f)(?:=|\s+)(\S+)/gu;
  for (const [, file] of args.matchAll(flags)) {
    if (file) {
      files.add(file);
    }
  }
  if (wrapper && !files.size) {
    files.add(".env");
    if (loader === "varlock") {
      files.add(".env.local");
    }
  }

  const bun = /(?:^|\s)bun\s/u.test(script);
  if (bun || /(?:^|\s)node\s/u.test(script)) {
    for (const [, file] of script.matchAll(/\s--env-file(?:-if-exists)?(?:=|\s+)(\S+)/gu)) {
      if (file) {
        files.add(file);
      }
    }
    if (bun && !/\s--(?:no-)?env-file\b/u.test(script)) {
      files.add(".env");
      files.add(".env.local");
    }
  }
  if (/(?:^|\s)vite(?:\s|$)/u.test(script)) {
    const mode =
      /\s--mode[=\s]+([\w-]+)/u.exec(script)?.[1] ??
      (/\bvite\s+(?:build|preview)\b/u.test(script) ? "production" : "development");
    files.add(".env");
    files.add(".env.local");
    files.add(`.env.${mode}`);
    files.add(`.env.${mode}.local`);
  }
  return { files, override };
}

async function keys(root: string, cwd: string, file: string) {
  const name = file.replaceAll(/^["']|["']$/gu, "");
  if (!/^[\w./-]+$/u.test(name)) {
    return [];
  }
  try {
    const resolved = await realpath(path.resolve(cwd, name));
    const relative = path.relative(root, resolved);
    if (relative.startsWith("..") || path.isAbsolute(relative)) {
      return [];
    }
    const info = await stat(resolved);
    if (!info.isFile() || info.size > MaxFileSize) {
      return [];
    }
    // parseEnv handles comments and multiline strings without modifying process.env.
    return Object.keys(parseEnv(await readFile(resolved, "utf8")));
  } catch (error) {
    if (errno(error, "ENOENT", "ENOTDIR")) {
      return [];
    }
    throw new Error("Could not inspect an environment file. Check its permissions and format.", {
      cause: error,
    });
  }
}

export async function environmentWarnings(
  service: Service,
  root: string,
  project: Record<string, string>,
  inherited: Record<string, string>,
) {
  const warnings = new Set<string>();
  const label = `Service "${service.key}"`;
  const configured = new Set([...Object.keys(project), ...Object.keys(service.env)]);
  const reserved = service.hostname ? PortlessKeys : [];
  if (service.hostname) {
    const overrides = ProxyOptions.filter(
      (key) =>
        Object.hasOwn(service.env, key) && service.env[key] !== (project[key] ?? inherited[key]),
    );
    if (overrides.length) {
      warnings.add(
        `${label} overrides ${overrides.join(", ")}. Set shared Portless options in project env so service URLs match the proxy.`,
      );
    }
  }
  const conflicts = reserved.filter((key) => configured.has(key) || Object.hasOwn(inherited, key));
  if (conflicts.length) {
    warnings.add(
      `${label} already sets ${conflicts.join(", ")}. Remove these settings from the shell or configuration so Portless can assign them.`,
    );
  }
  for (const [step, script] of [
    ["run", service.script],
    ["build", service.buildScript],
  ] as const) {
    if (!script) {
      continue;
    }
    const session = new Set([
      ...configured,
      ...GeneratedVariables,
      ...(step === "run" ? reserved : []),
    ]);
    const { files, override } = sources(script);
    const collisions = new Set<string>();
    for (const file of files) {
      for (const key of await keys(root, service.cwd, file)) {
        if (session.has(key)) {
          collisions.add(key);
        }
      }
    }
    const keysInFiles = [...collisions];
    const names = keysInFiles.join(", ");
    if (override) {
      warnings.add(
        `${label} uses ${override} during ${step}. This can replace inherited session values.${names ? ` Check the source of ${names}.` : ""}`,
      );
    } else if (keysInFiles.some((key) => configured.has(key))) {
      warnings.add(
        `${label} also defines ${names} in its environment files. Loaders that preserve inherited values use the session settings. Omit developer defaults from Localtree env.`,
      );
    } else if (collisions.size) {
      warnings.add(
        `${label} also defines ${names} in its environment files. Keep the inherited session values to avoid worktree conflicts.`,
      );
    }
    for (const [, key] of script.matchAll(/(?:^|\s)([A-Za-z_]\w*)=/gu)) {
      if (key && session.has(key) && !(key === "PORT" && service.fixedPort)) {
        warnings.add(
          `${label} assigns ${key} in its ${step} script. Remove that assignment to inherit the session value.`,
        );
      }
    }
  }
  return [...warnings];
}
