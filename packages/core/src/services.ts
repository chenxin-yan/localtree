import { existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { Effect } from "effect";

import type { Config, ServiceDefinition } from "@localtree/core/config/types";
import { Packages } from "@localtree/core/packages";
import type { Workspace } from "@localtree/core/workspace/resolve";
import { io } from "@localtree/support/io";

type Environment = Record<string, string>;
type Bindings = Record<string, { host: string; port: string }>;

const Reference = /\$\{([^{}.\s]+)\.([^{}\s]+)\}/gu;

function route(key: string, service: ServiceDefinition, workspace: Workspace) {
  if (service.proxy === false) {
    return undefined;
  }
  return service.primary ? workspace.name : `${service.subdomain ?? key}.${workspace.name}`;
}

function references(config: Config) {
  const containers = new Set<string>();
  const environments = [
    config.env,
    ...Object.values(config.services ?? {}).map((service) => service.env ?? {}),
  ];
  for (const env of environments) {
    for (const [variable, value] of Object.entries(env)) {
      for (const [token, name, field] of value.matchAll(Reference)) {
        if (!name) {
          continue;
        }
        if (variable.startsWith("PORTLESS_")) {
          throw new Error(`Set ${variable} to a literal value before resolving routes.`);
        }
        if (
          field === "url" &&
          config.services &&
          Object.hasOwn(config.services, name) &&
          config.services[name]?.proxy !== false
        ) {
          continue;
        }
        if ((field === "port" || field === "host") && config.compose) {
          containers.add(name);
          continue;
        }
        throw new Error(
          `Cannot resolve ${token} for ${variable}. Use a proxied service URL or a Compose host or port.`,
        );
      }
    }
  }
  return [...containers];
}

// Bootstrap and Compose run before container ports exist. Defer the entire variable until then.
function environment(env: Environment, urls: Environment, bindings?: Bindings) {
  const result: Environment = {};
  for (const [key, value] of Object.entries(env)) {
    let deferred = false;
    const resolved = value.replaceAll(Reference, (token: string, name: string, field: string) => {
      const binding = bindings && Object.hasOwn(bindings, name) ? bindings[name] : undefined;
      const url = Object.hasOwn(urls, name) ? urls[name] : undefined;
      let replacement = url;
      if (field === "host") {
        replacement = binding?.host;
      } else if (field === "port") {
        replacement = binding?.port;
      }
      if (replacement === undefined) {
        if (bindings) {
          throw new Error(`Cannot resolve ${token} for ${key}`);
        }
        deferred = true;
        return "";
      }
      return replacement;
    });
    if (!deferred) {
      result[key] = resolved;
    }
  }
  return result;
}

// Portless needs the actual executable and arguments to inject Vite's host and port flags.
function argumentsFor(command: string, scripts?: Record<string, string>) {
  if (/^[\w./@:-]+(?:[ \t]+[\w./@:=+-]+)*$/u.test(command.trim())) {
    const args = command.trim().split(/\s+/u);
    const [runner, script] = args;
    // In Portless 0.18, "pnpm preview" can skip flag injection and bind Vite to 4173.
    if (
      runner &&
      Packages.isManager(runner) &&
      script &&
      script !== "run" &&
      scripts &&
      Object.hasOwn(scripts, script)
    ) {
      args.splice(1, 0, "run");
    }
    return args;
  }
  return process.platform === "win32"
    ? ["cmd.exe", "/d", "/s", "/c", command]
    : ["sh", "-c", command];
}

function inspect(input: string, scripts: Record<string, string>) {
  const command = input.trim();
  // Manager flags can select another package. Only require a local script for a plain run.
  const invocation = /^(?:npm|pnpm|yarn|bun)\s+(?:(run)\s+)?([\w:.][\w:.-]*)(?=\s|$)/u.exec(
    command,
  );
  const [local = ""] = command.split(/\s+--(?:\s|$)/u, 1);
  const workspace = /\s(?:-w|--workspaces?|--filter|-F)(?:=|\s|$)/u.test(local);
  const script = workspace ? undefined : invocation?.[2];
  const explicit = invocation?.[1] && invocation[0] === local ? script : undefined;
  const body = script && Object.hasOwn(scripts, script) ? scripts[script] : undefined;
  const port = /(?:^|\s)(?:--port[=\s]+|-p\s+|PORT=)(\d+)\b/u.exec(`${command} ${body ?? ""}`)?.[1];
  return { port, script: body ?? command, missing: body === undefined ? explicit : undefined };
}

// Portless recognizes bare Vite, but a wrapper can hide the server behind its own arguments.
// Append flags only to a single server command, never to a build or a shell pipeline.
function serverArgs(command: Array<string>, script: string) {
  const vite = /(?:^|\s)(?:[\w./-]+\/)?vite(?:\.js)?(?=\s|$)/u.exec(script);
  if (!vite || vite.index === 0 || /[;&|<>\n]/u.test(script)) {
    return command;
  }
  const prefix = script.slice(0, vite.index);
  const options = script.slice(vite.index + vite[0].length);
  if (
    !/(?:^|\s)--$/u.test(prefix) &&
    !/^(?:node|bun|bunx|npx|env|cross-env)(?:\s|$)/u.test(prefix)
  ) {
    return command;
  }
  if (
    /\s(?:build|optimize|--help|--version|--port|--)(?:=|\s|$)/u.test(options) ||
    command.some((arg) => /^--port(?:=|$)/u.test(arg)) ||
    command[0] === "sh" ||
    command[0] === "cmd.exe"
  ) {
    return command;
  }
  const launcher = import.meta.url.endsWith(".ts")
    ? import.meta.resolve("@localtree/support/process/vite")
    : new URL("./vite.js", import.meta.url);
  const args = [...command];
  if (args[0] === "npm" && args[1] === "run" && !args.includes("--")) {
    args.push("--");
  }
  if (!/\s--host(?:=|\s|$)/u.test(options) && !args.some((arg) => /^--host(?:=|$)/u.test(arg))) {
    args.push("--host", "127.0.0.1");
  }
  return [process.execPath, fileURLToPath(launcher), ...args];
}

async function application(
  key: string,
  service: ServiceDefinition,
  workspace: Workspace,
  rootManager?: string,
) {
  const cwd = path.resolve(workspace.root, service.path ?? ".");
  if (!existsSync(cwd) || !(await stat(cwd)).isDirectory()) {
    throw new Error(`Service "${key}" needs a directory at ${cwd}`);
  }
  const hostname = route(key, service, workspace);
  const pkg = await Packages.manifest(cwd);
  if (!service.run && !pkg?.scripts?.dev) {
    throw new Error(
      `Add a dev script to ${path.join(cwd, "package.json")} or set run for "${key}".`,
    );
  }

  const scripts = pkg?.scripts ?? {};
  const runner = Packages.manager(cwd, workspace.root, pkg?.packageManager, rootManager);
  const dev = [runner, "run", "dev"];
  const runtime = inspect(service.run ?? dev.join(" "), scripts);
  const build = service.build ? inspect(service.build, scripts) : undefined;
  const command = hostname
    ? [
        "portless",
        "run",
        "--prefix=",
        "--name",
        hostname,
        ...serverArgs(service.run ? argumentsFor(service.run, scripts) : dev, runtime.script),
      ]
    : (service.run ?? dev);
  return {
    key,
    cwd,
    hostname,
    command,
    build: service.build,
    dependsOn: service.dependsOn,
    ready: service.ready,
    env: service.env ?? {},
    manager: runner,
    script: runtime.script,
    buildScript: build?.script,
    missing: build?.missing ?? runtime.missing,
    fixedPort: hostname && runtime.port,
  };
}

const plan = Effect.fn("Services.plan")(function* (config: Config, workspace: Workspace) {
  return yield* io(async () => {
    const containers = references(config);
    if (config.services) {
      const rootManager = (await Packages.manifest(workspace.root))?.packageManager;
      const services = await Promise.all(
        Object.entries(config.services).map(
          async ([key, service]) => await application(key, service, workspace, rootManager),
        ),
      );
      return { services, containers };
    }
    if (config.build) {
      const service = await application(
        config.name,
        { primary: true, build: config.build, run: config.run },
        workspace,
      );
      return { services: [service], containers };
    }
    if (config.run || config.compose) {
      return { services: [], containers, main: config.run };
    }
    const pkg = await Packages.manifest(workspace.root);
    // Preserve Portless's discovery and orchestration at workspace roots.
    if (pkg?.workspaces || existsSync(path.join(workspace.root, "pnpm-workspace.yaml"))) {
      return { services: [], containers, main: "portless" };
    }
    return { services: [await application(config.name, { primary: true }, workspace)], containers };
  });
});

export const Services = { plan, environment };
