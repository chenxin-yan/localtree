import { stripVTControlCharacters } from "node:util";

import { Data, Effect, Schema } from "effect";

import { Capture } from "@localtree/core/capture";
import type { ExecutionOptions } from "@localtree/support/process/run";

const MinimumVersion = [0, 18, 1] as const;
const CheckTimeout = 15_000;

export class PortlessError extends Data.TaggedError("PortlessError")<{ message: string }> {}

const RouteSchema = Schema.Struct({
  hostname: Schema.String,
  pid: Schema.Int,
  port: Schema.Int,
  url: Schema.String.check(
    Schema.makeFilter((value) => URL.canParse(value), { message: "Expected a URL" }),
  ),
});

const decodeRoutes = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ routes: Schema.Array(RouteSchema) })),
);

export type Route = typeof RouteSchema.Type;

function isSupported(version: Array<number>): boolean {
  // The first differing component decides the comparison.
  const difference = version
    .map((part, index) => part - (MinimumVersion[index] ?? 0))
    .find(Boolean);

  return (difference ?? 0) >= 0;
}

const check = Effect.fn("Portless.check")(function* (options: ExecutionOptions) {
  const execute = yield* Capture;
  const timeout = AbortSignal.timeout(CheckTimeout);
  const result = yield* execute(["portless", "--version"], {
    ...options,
    signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
  });

  const version = /(?:^|\s)v?(\d+\.\d+\.\d+)/u.exec(result.stdout.trim())?.[1];

  if (result.code || !version || !isSupported(version.split(".").map(Number))) {
    const found = version ? ` (found ${version})` : "";
    return yield* new PortlessError({
      message: `Install Portless ${MinimumVersion.join(".")} or newer before starting this session${found}`,
    });
  }

  if (["0", "false", "skip"].includes(options.env.PORTLESS ?? "")) {
    return yield* new PortlessError({ message: "PORTLESS must be enabled for managed sessions" });
  }

  return version;
});

const list = Effect.fn("Portless.list")(function* (options: ExecutionOptions) {
  const execute = yield* Capture;
  const result = yield* execute(["portless", "list", "--json"], options);

  if (result.code) {
    return yield* new PortlessError({
      message: `Cannot inspect Portless routes: ${result.stderr}`,
    });
  }

  const { routes } = yield* decodeRoutes(result.stdout);
  return routes;
});

const url = Effect.fn("Portless.url")(function* (name: string, options: ExecutionOptions) {
  const execute = yield* Capture;
  const result = yield* execute(["portless", "get", name, "--no-worktree"], options);
  const value = result.stdout.trim();
  if (result.code || !URL.canParse(value) || !/^https?:\/\//u.test(value)) {
    return yield* new PortlessError({ message: `Cannot resolve the Portless URL for ${name}` });
  }
  return value;
});

// Portless 0.18 ignores PORTLESS_QUIET. Newer releases still print the route.
// Limit filtering to the wrapper's stderr preamble, before the application runs.
function preamble(url?: string) {
  let banner = false;
  let finished = false;
  return (line: string) => {
    if (finished) {
      return false;
    }
    const text = stripVTControlCharacters(line).trim();
    if (text === "portless") {
      banner = true;
      return true;
    }
    if (/^-> https?:\/\//u.test(text)) {
      finished = !banner;
      return text === `-> ${url}`;
    }
    if (!banner) {
      return !text;
    }
    if (/^Running: .*PORTLESS_URL=/u.test(text)) {
      finished = true;
      return true;
    }
    return (
      !text ||
      text === "Proxy is running" ||
      /^(?:Name|Prefix) ".+" \(from .+\)$/u.test(text) ||
      /^Using port \d+(?: \(fixed\))?$/u.test(text) ||
      / \(auto-resolves to 127\.0\.0\.1\)$/u.test(text)
    );
  };
}

export const Portless = { check, list, url, preamble };
