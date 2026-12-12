import { Effect } from "effect";

import type { Extension, Profile, ServiceDefinition } from "@localtree/core/config/types";

function definition(service: string | ServiceDefinition): ServiceDefinition {
  return typeof service === "string" ? { path: service } : service;
}

function services(base: Extension["services"], patch?: Profile["services"]) {
  const result: Record<string, ServiceDefinition> = Object.fromEntries(
    Object.entries(base ?? {}).map(([name, service]) => [name, definition(service)]),
  );
  for (const [name, value] of Object.entries(patch ?? {})) {
    if (value === false) {
      delete result[name];
      continue;
    }
    const previous = Object.hasOwn(result, name) ? result[name] : undefined;
    const service = definition(value);
    result[name] = { ...previous, ...service };
    if (service.env) {
      result[name].env = { ...previous?.env, ...service.env };
    }
  }
  return result;
}

export function merge(base: Extension, extension: Extension | Profile): Extension {
  const patch = Object.fromEntries(
    Object.entries(extension).filter(([, value]) => value !== undefined),
  );

  const result: Extension = { ...base, ...patch };

  if (extension.env !== undefined) {
    result.env = { ...base.env, ...extension.env };
  }
  if (extension.hooks !== undefined) {
    result.hooks = { ...base.hooks, ...extension.hooks };
  }
  if (extension.services !== undefined) {
    result.services = services(base.services, extension.services);
  }
  if (extension.compose === false) {
    delete result.compose;
  }
  if ("profiles" in extension && extension.profiles !== undefined) {
    result.profiles = { ...base.profiles, ...extension.profiles };
  }

  return result;
}

export const resolve = Effect.fn("Config.resolve")(function* (
  manifest: Extension,
  file: Extension,
  extension: Extension,
  profile?: string,
) {
  const { profiles: defaults, ...base } = manifest;
  const { profiles, ...project } = file;
  const { profiles: overrides, ...patch } = extension;
  const available = { ...defaults, ...profiles, ...overrides };
  if (profile !== undefined && !Object.hasOwn(available, profile)) {
    const names = Object.keys(available).join(", ") || "none";
    return yield* Effect.fail(
      new Error(`Unknown profile "${profile}". Available profiles: ${names}`),
    );
  }

  // Apply profiles after both project sources, then give the programmatic layer final say.
  function selected(source: Extension["profiles"]) {
    if (profile !== undefined && source && Object.hasOwn(source, profile)) {
      return source[profile] ?? {};
    }
    return {};
  }
  const config = [
    project,
    selected(defaults),
    selected(profiles),
    patch,
    selected(overrides),
  ].reduce<Extension>(merge, base);
  if (config.services) {
    const resolved = services(config.services);
    const routed = Object.entries(resolved).filter(([, service]) => service.proxy !== false);
    if (routed.length === 1 && routed[0]) {
      const [name, service] = routed[0];
      if (service.primary === undefined && !service.subdomain) {
        resolved[name] = { ...service, primary: true };
      }
    }
    if (config.compose && profile !== undefined && !Object.keys(resolved).length) {
      delete config.services;
    } else {
      config.services = resolved;
    }
  }
  return config;
});
