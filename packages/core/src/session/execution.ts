import { stripVTControlCharacters } from "node:util";

import { Portless } from "@localtree/core/portless";
import type { Journal } from "@localtree/core/session/lifecycle";
import { run } from "@localtree/support/process/run";
import type { ExecutionOptions, Executor, ProcessResult } from "@localtree/support/process/run";
import type { Output, UI } from "@localtree/support/ui";

interface Application {
  key?: string;
  url?: string;
  command: string | Array<string>;
  options: ExecutionOptions;
}

const MaxPendingLine = 4000;
const ServiceLogLines = 12;

// Buffer each stream separately so partial stderr banners never consume application stdout.
function serviceLog(
  output: Output,
  stopping?: AbortSignal,
  key?: string,
  hidden?: (line: string) => boolean,
) {
  const pending = { stdout: "", stderr: "" };
  function emit(line: string, channel: "stdout" | "stderr", ending: string) {
    // pnpm reports the SIGTERM we sent as a lifecycle failure, even on a clean stop.
    if (
      stopping?.aborted &&
      /^(?:ELIFECYCLE|\[ELIFECYCLE\])\s+Command failed(?: with exit code (?:130|143))?\.$/u.test(
        stripVTControlCharacters(line).trim(),
      )
    ) {
      return;
    }
    if (channel === "stderr" && hidden?.(line)) {
      return;
    }
    if (!key) {
      output.write(line + ending);
      return;
    }
    if (line.trim()) {
      output.write(`[${key}] ${line}\n`);
    }
  }
  return {
    write: (chunk: string, channel: "stdout" | "stderr") => {
      if (!key && !stopping?.aborted && (!hidden || channel === "stdout")) {
        output.write(chunk);
        return;
      }
      const lines = (pending[channel] + chunk).split(/\r?\n/u);
      pending[channel] = lines.pop() ?? "";
      for (const line of lines) {
        emit(line, channel, "\n");
      }
      if (pending[channel].length > MaxPendingLine) {
        emit(pending[channel], channel, "");
        pending[channel] = "";
      }
    },
    flush: () => {
      for (const channel of ["stdout", "stderr"] as const) {
        if (pending[channel]) {
          emit(pending[channel], channel, "");
        }
      }
    },
  };
}

/** Runs a session's processes: recorded in the journal and stopped together. */
export class Execution {
  private readonly journal: Journal;
  private readonly controller = new AbortController();
  private readonly pending = new Set<Promise<ProcessResult>>();
  private isBusy = false;
  readonly signal: AbortSignal;

  constructor(journal: Journal, signal?: AbortSignal) {
    this.journal = journal;
    this.signal = signal
      ? AbortSignal.any([signal, this.controller.signal])
      : this.controller.signal;
  }

  /** Runs one step of the session (hook, Compose, application). Steps never overlap. */
  readonly run: Executor = async (command, options) => await this.execute(command, options, true);

  /** Runs a captured command alongside other work, such as a check or `exec`. */
  readonly capture: Executor = async (command, options) =>
    await this.execute(command, { ...options, shouldCapture: true }, false);

  start(command: string, options: ExecutionOptions, ui: UI) {
    return this.startServices([{ command, options }], ui);
  }

  /** Share one log viewport. Any service exit ends the session and reaps its siblings. */
  async startServices(applications: ReadonlyArray<Application>, ui: UI) {
    if (this.isBusy || !applications.length) {
      throw new Error("Expected at least one application and an idle session");
    }
    this.isBusy = true;
    const title = applications
      .map(({ key, command }) => {
        if (key) {
          return ui.label(key);
        }
        return typeof command === "string" ? command : command.join(" ");
      })
      .join(", ");
    const output = ui.output(
      title,
      ServiceLogLines,
      applications.some((app) => app.key !== undefined),
    );
    const siblings = new AbortController();
    const stopping = ui.verbose ? undefined : AbortSignal.any([this.signal, siblings.signal]);
    const tasks = applications.map(({ command, key, url, options }) => {
      const ready = Promise.withResolvers<void>();
      const quiet =
        !ui.verbose &&
        (url !== undefined || (typeof command === "string" && /^portless(?:\s|$)/u.test(command)));
      const log = serviceLog(output, stopping, key, quiet ? Portless.preamble(url) : undefined);
      const task = this.execute(
        command,
        {
          ...options,
          env: quiet ? { ...options.env, PORTLESS_QUIET: "1" } : options.env,
          onOutput: log.write,
          signal: siblings.signal,
        },
        false,
        ready.resolve,
      );
      return { ready: ready.promise, task, key, flush: log.flush };
    });
    const exited = (async () => {
      let code = 1;
      try {
        const first = await Promise.race(
          tasks.map(async ({ task, key }) => ({ result: await task, key })),
        );
        code = first.result.code;
        if (first.key && !this.signal.aborted) {
          output.write(`[${first.key}] exited with code ${code}\n`);
        }
        return code;
      } finally {
        const stopped = this.signal.aborted;
        siblings.abort();
        await Promise.allSettled(tasks.map((task) => task.task));
        for (const task of tasks) {
          task.flush();
        }
        output.finish(code, stopped);
        this.isBusy = false;
      }
    })();
    await Promise.race([Promise.all(tasks.map((task) => task.ready)), exited]);
    return { exited };
  }

  async stop(): Promise<void> {
    this.controller.abort();
    await Promise.allSettled(this.pending);
  }

  private async execute(
    command: string | Array<string>,
    options: ExecutionOptions,
    isStep: boolean,
    onReady?: () => void,
  ): Promise<ProcessResult> {
    if (this.signal.aborted) {
      throw new Error("The session has stopped");
    }

    if (isStep && this.isBusy) {
      throw new Error("A managed process is already active in this session");
    }

    if (isStep) {
      this.isBusy = true;
    }

    const task = run(command, {
      ...options,
      onSettled: this.journal.release,
      onSpawn: async (pid, token) => {
        await this.journal.record(pid, token);
        onReady?.();
      },
      signal: options.signal ? AbortSignal.any([this.signal, options.signal]) : this.signal,
    });

    this.pending.add(task);

    try {
      return await task;
    } finally {
      this.pending.delete(task);

      if (isStep) {
        this.isBusy = false;
      }
    }
  }
}
