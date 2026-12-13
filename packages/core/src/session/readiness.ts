import { readFile } from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import { setTimeout } from "node:timers/promises";
import { getCACertificates } from "node:tls";
import { stripVTControlCharacters } from "node:util";

import type { ServiceDefinition } from "@localtree/core/config/types";
import type { ExecutionOptions } from "@localtree/support/process/run";

const DefaultTimeoutMs = 30_000;
const RetryMs = 200;

async function waitForHttp(
  route: string,
  endpoint: string,
  options: ExecutionOptions,
  signal: AbortSignal,
  portlessCa?: string,
) {
  const url = new URL(route);
  const secure = url.protocol === "https:";
  // The launcher probes the proxy itself, outside Portless's child process.
  const certificates = new Set([options.env.NODE_EXTRA_CA_CERTS, portlessCa]);
  const ca = secure ? [...getCACertificates("default")] : undefined;
  if (ca) {
    for (const certificate of certificates) {
      if (certificate) {
        ca.push(
          await readFile(path.resolve(options.cwd, certificate), { encoding: "utf8", signal }),
        );
      }
    }
  }

  // Connect directly to the local proxy even when *.localhost doesn't resolve.
  // Preserve the route for both HTTP virtual hosting and TLS verification.
  const request = {
    hostname: "127.0.0.1",
    port: url.port || undefined,
    headers: { host: url.host },
    servername: url.hostname,
    path: endpoint,
    agent: false as const,
    signal,
    ca,
  };
  const get = secure ? https.get : http.get;
  const probe = () =>
    new Promise<boolean>((resolve) => {
      get(request, (response) => {
        const status = response.statusCode ?? 0;
        response.destroy();
        resolve(status >= 200 && status < 300);
      }).on("error", () => resolve(false));
    });
  while (!(await probe())) {
    await setTimeout(RetryMs, undefined, { signal });
  }
}

export function readiness(
  check: NonNullable<ServiceDefinition["ready"]>,
  key: string,
  url: string | undefined,
  options: ExecutionOptions,
  portlessCa?: string,
) {
  const matched = Promise.withResolvers<void>();
  const tails = { stdout: "", stderr: "" };
  let pending = "log" in check ? check.log : undefined;
  return {
    // Output can arrive before the journal finishes recording the process.
    write(chunk: string, channel: "stdout" | "stderr") {
      if (!pending) {
        return;
      }
      // A pipe can split a color sequence even between ESC and the opening bracket.
      // Preserve only a bounded, unfinished sequence for this stream's next chunk.
      const raw = tails[channel] + chunk;
      const escape = raw.lastIndexOf("\u001B");
      const partial =
        escape >= 0 &&
        raw.length - escape <= 128 &&
        /^(?:\[[0-?]*[ -/]*)?$/u.test(raw.slice(escape + 1))
          ? raw.slice(escape)
          : "";
      const text = stripVTControlCharacters(raw.slice(0, raw.length - partial.length));
      if (text.includes(pending)) {
        pending = undefined;
        matched.resolve();
      } else {
        tails[channel] = text.slice(-pending.length) + partial;
      }
    },
    async wait(stopping: AbortSignal) {
      const timeoutMs = check.timeoutMs ?? DefaultTimeoutMs;
      const timeout = AbortSignal.timeout(timeoutMs);
      const signal = AbortSignal.any([stopping, timeout]);
      signal.throwIfAborted();
      try {
        if ("http" in check) {
          if (!url) {
            throw new Error(`Service "${key}" has no HTTP route`);
          }
          await waitForHttp(url, check.http, options, signal, portlessCa);
        } else {
          const abort = () => matched.reject(signal.reason);
          signal.addEventListener("abort", abort, { once: true });
          try {
            await matched.promise;
          } finally {
            signal.removeEventListener("abort", abort);
          }
        }
      } catch (error) {
        if (timeout.aborted) {
          throw new Error(`Service "${key}" did not become ready within ${timeoutMs}ms`, {
            cause: error,
          });
        }
        throw error;
      }
    },
  };
}
