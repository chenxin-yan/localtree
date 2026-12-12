import { existsSync } from "node:fs";
import { readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { Effect } from "effect";

import { ConfigFilename } from "@localtree/core/config/load";
import type { Extension, ServiceDefinition } from "@localtree/core/config/types";
import { Packages } from "@localtree/core/packages";
import { NameLimit } from "@localtree/core/workspace/name";
import { Workspaces } from "@localtree/core/workspace/resolve";
import { io } from "@localtree/support/io";
import { capture } from "@localtree/support/process/capture";

function label(name: string) {
  return (
    name
      .toLowerCase()
      .replaceAll(/[^a-z0-9]+/gu, "-")
      .replace(/^[^a-z]+/u, "")
      .slice(0, NameLimit)
      .replace(/-$/u, "") || "app"
  );
}

async function mappings(dir: string, web?: string, api?: string) {
  const file = path.join(dir, ".env.example");
  if (!existsSync(file)) {
    return {};
  }
  const env: Record<string, string> = {};
  const contents = await readFile(file, "utf8");
  for (const [, key] of contents.matchAll(/^\s*(?:export\s+)?([A-Z_][A-Z_0-9]*)\s*=/gmu)) {
    if (api && key && /^(?:VITE_|NEXT_PUBLIC_|PUBLIC_)?API_(?:BASE_)?URL$/u.test(key)) {
      env[key] = `\${${api}.url}`;
    }
    if (web && key && /^(?:CORS_ORIGIN|WEB_URL|FRONTEND_URL)$/u.test(key)) {
      env[key] = `\${${web}.url}`;
    }
  }
  return env;
}

const discover = Effect.fn("Init.discover")(function* (cwd: string) {
  const { root } = yield* Workspaces.git(cwd);
  return yield* io(async () => {
    const pkg = await Packages.manifest(root);
    const files = await readdir(root);
    if (
      pkg?.localtree !== undefined ||
      files.includes(ConfigFilename) ||
      files.some((file) => file.startsWith("localtree.config."))
    ) {
      throw new Error(
        "This project already has Localtree settings. Run `localtree doctor` to check them.",
      );
    }
    const name = label(path.posix.basename(pkg?.name ?? path.basename(root)));
    const compose = files.some((file) => /^(?:docker-)?compose\.ya?ml$/u.test(file));
    const config: Extension = { name, ...(compose && { compose: {} }) };
    const candidates = await capture(
      "git",
      [
        "ls-files",
        "-z",
        "--cached",
        "--others",
        "--exclude-standard",
        "--",
        "*/package.json",
        ":(exclude,glob)**/node_modules/**",
      ],
      { cwd: root },
    );
    const services: Record<string, ServiceDefinition> = {};
    const previews: Record<string, ServiceDefinition> = {};
    const rootManager = Packages.manager(root, root, pkg?.packageManager);
    for (const filename of new Set(candidates.split("\0").filter(Boolean))) {
      const dir = path.posix.dirname(filename);
      if (/^(?:examples|fixtures|tests|dist|vendor)\//u.test(dir)) {
        continue;
      }
      const serviceRoot = path.join(root, dir);
      const app = await Packages.manifest(serviceRoot);
      if (!app?.scripts?.dev) {
        continue;
      }
      const key = label(path.posix.basename(dir));
      if (Object.hasOwn(services, key)) {
        throw new Error(
          `Several packages map to "${key}". Set distinct service names in ${ConfigFilename}.`,
        );
      }
      services[key] = { path: dir };
      if (app.scripts.build && app.scripts.preview) {
        const runner = Packages.manager(serviceRoot, root, app.packageManager, pkg?.packageManager);
        previews[key] = { build: `${runner} run build`, run: `${runner} run preview` };
      }
    }
    if (!Object.keys(services).length) {
      for (const script of Object.keys(pkg?.scripts ?? {})) {
        const key = /^dev:(web|frontend|api|backend|server|client|worker)$/u.exec(script)?.[1];
        if (key) {
          services[key] = { run: `${rootManager} run ${script}` };
        }
      }
    }
    if (!Object.keys(services).length && pkg?.scripts?.dev && compose) {
      services.web = { path: "." };
      if (pkg.scripts.build && pkg.scripts.preview) {
        previews.web = { build: `${rootManager} run build`, run: `${rootManager} run preview` };
      }
    }
    if (Object.keys(services).length) {
      const web = ["web", "frontend", "client"].find((key) => Object.hasOwn(services, key));
      const api = ["api", "backend", "server"].find((key) => Object.hasOwn(services, key));
      for (const [key, service] of Object.entries(services)) {
        if (key === web && Object.keys(services).length > 1) {
          service.primary = true;
        }
        if (key === "worker" || key === "jobs") {
          service.proxy = false;
        }
        const env = await mappings(path.join(root, service.path ?? "."), web, api);
        if (Object.keys(env).length) {
          service.env = env;
        }
      }
      config.services = services;
      if (Object.keys(previews).length) {
        config.profiles = { preview: { services: previews } };
      }
    } else if (!compose && !pkg?.scripts?.dev) {
      throw new Error(
        "No dev script or Compose file found. Run `localtree skills get setup` to configure a custom command.",
      );
    } else if (!compose && pkg?.scripts?.build && pkg.scripts.preview) {
      config.profiles = {
        preview: { build: `${rootManager} run build`, run: `${rootManager} run preview` },
      };
    }
    return { root, config };
  });
});

function save(root: string, config: Extension) {
  return io(() =>
    writeFile(path.join(root, ConfigFilename), `${JSON.stringify(config, null, 2)}\n`, {
      flag: "wx",
    }),
  );
}

export const Init = { discover, save, filename: ConfigFilename };
