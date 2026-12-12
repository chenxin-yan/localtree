import type { ExecutionOptions, Executor } from "@localtree/support/process/run";
import type { UI } from "@localtree/support/ui";

export interface Foreground extends ExecutionOptions {
  ui: UI;
  progress?: string;
  execute: Executor;
  /** Lines of live output kept on screen. */
  lines?: number;
}

/** Runs a command while streaming its output to the UI. Resolves to the exit code. */
export async function foreground(
  command: string | Array<string>,
  options: Foreground,
): Promise<number> {
  const { ui, execute, lines = 8, progress, ...execution } = options;
  const output =
    progress && !ui.verbose
      ? ui.progress(progress)
      : ui.output(Array.isArray(command) ? command.join(" ") : command, lines);

  try {
    const result = await execute(command, {
      ...execution,
      onOutput: (chunk) => {
        output.write(chunk);
      },
    });

    output.finish(result.code, execution.signal?.aborted);

    return result.code;
  } catch (error) {
    output.finish(1, execution.signal?.aborted);
    throw error;
  }
}
