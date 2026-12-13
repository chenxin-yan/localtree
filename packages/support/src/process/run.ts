import { randomUUID } from "node:crypto";
import { constants } from "node:os";
import { StringDecoder } from "node:string_decoder";

import { Group, TerminationGraceMs } from "@localtree/support/process/group";
import { errno } from "@localtree/support/utils/error";

export interface RunOptions {
  cwd: string;
  env: Record<string, string>;
  signal?: AbortSignal;
  shouldCapture?: boolean;
  shouldInherit?: boolean;
  onOutput?: (chunk: string, channel: "stdout" | "stderr") => void;
  onSpawn?: (pid: number, groupToken: string) => Promise<void>;
  onExit?: () => void;
  onSettled?: (groupToken: string) => Promise<void>;
}

export interface ProcessResult {
  code: number;
  stdout: string;
  stderr: string;
}

export type ExecutionOptions = Omit<RunOptions, "onSpawn" | "onSettled">;

export type Executor = (
  command: string | Array<string>,
  options: ExecutionOptions,
) => Promise<ProcessResult>;

const MaxCapture = 1024 * 1024;

// How long Windows waits for output to close after the root exits before scanning for the
// descendants holding it open. The scan is slow, and most commands close output as they exit.
const OrphanGrace = 250;

function exitCode(code: number | null, signal: NodeJS.Signals | null): number {
  if (code !== null) {
    return code;
  }

  return signal ? 128 + constants.signals[signal] : 1;
}

/**
 * Runs a string through the shell or preserves argument boundaries for an array.
 * Reaps the process tree when the command exits or the signal aborts.
 */
export async function run(
  command: string | Array<string>,
  options: RunOptions,
): Promise<ProcessResult> {
  options.signal?.throwIfAborted();
  const [file, ...args] = Array.isArray(command) ? command : [command];

  if (!file) {
    throw new Error("A command is required");
  }

  const token = randomUUID();
  const output = options.shouldInherit ? "inherit" : "pipe";

  // On Windows, cross-spawn resolves npm's .cmd shims with PATHEXT and escapes arguments.
  // Shell commands skip it because its missing-command check treats exit code 1 as ENOENT.
  const { spawn } =
    Group.isWindows && Array.isArray(command)
      ? await import("cross-spawn")
      : await import("node:child_process");

  // A sibling can fail or the session can stop while the spawn module loads.
  options.signal?.throwIfAborted();
  const since = Date.now();

  const child = spawn(file, args, {
    cwd: options.cwd,
    detached: Group.detached,
    env: { ...options.env, LOCALTREE_PROCESS_TOKEN: token },
    shell: !Array.isArray(command),
    stdio: ["inherit", output, output],
    windowsHide: true,
  });

  const { pid } = child;

  if (pid === undefined) {
    const failed = Promise.withResolvers<Error>();
    child.once("error", failed.resolve);
    const error = await failed.promise;

    throw new Error(`Unable to execute ${file}: ${error.message}`, { cause: error });
  }

  const root = { child, pid, since };
  const captured = { bytes: 0, stderr: "", stdout: "" };
  let missing: Error | undefined;
  let hasOverflow = false;
  let killTimer: NodeJS.Timeout | undefined;
  let orphanTimer: NodeJS.Timeout | undefined;

  const abort = () => {
    Group.signal(root, "SIGTERM");
    killTimer ??= setTimeout(() => {
      Group.signal(root, "SIGKILL");
    }, TerminationGraceMs).unref();
  };

  // Like a terminal, a parent that exits takes its children with it.
  const orphan = () => {
    Group.signal(root, "SIGTERM");
  };

  const sink = (channel: "stdout" | "stderr") => {
    const decoder = new StringDecoder("utf8");

    return (chunk: Buffer) => {
      const text = decoder.write(chunk);
      options.onOutput?.(text, channel);

      if (!options.shouldCapture || hasOverflow) {
        return;
      }

      captured.bytes += chunk.length;

      if (captured.bytes > MaxCapture) {
        hasOverflow = true;
        abort();

        return;
      }

      captured[channel] += text;
    };
  };

  // On Windows, cross-spawn reports a missing command once its cmd.exe wrapper exits. Other errors
  // (such as a failed kill) are settled by waiting for the tree to exit.
  child.on("error", (error) => {
    if (errno(error, "ENOENT")) {
      missing = error;
    }
  });
  child.stdout?.on("data", sink("stdout"));
  child.stderr?.on("data", sink("stderr"));
  const closed = Promise.withResolvers<[number | null, NodeJS.Signals | null]>();
  child.once("close", (code, signal) => {
    clearTimeout(orphanTimer);
    closed.resolve([code, signal]);
  });
  // Reap descendants that keep stdout open after the root exits.
  child.once("exit", () => {
    options.onExit?.();
    if (Group.isWindows) {
      orphanTimer = setTimeout(abort, OrphanGrace);

      return;
    }

    abort();
  });
  options.signal?.addEventListener("abort", abort, { once: true });
  process.once("exit", orphan);

  try {
    try {
      await options.onSpawn?.(pid, token);
    } catch (error) {
      abort();
      await closed.promise;
      throw error;
    }

    const [code, signal] = await closed.promise;
    await Group.terminate(root);

    if (missing) {
      throw new Error(`Unable to execute ${file}: ${missing.message}`, { cause: missing });
    }

    if (hasOverflow) {
      throw new Error("Command output exceeded the 1 MiB capture limit");
    }

    return { code: exitCode(code, signal), stderr: captured.stderr, stdout: captured.stdout };
  } finally {
    clearTimeout(killTimer);
    clearTimeout(orphanTimer);
    options.signal?.removeEventListener("abort", abort);
    process.off("exit", orphan);
    await options.onSettled?.(token);
  }
}
