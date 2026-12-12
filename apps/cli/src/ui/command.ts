import { styleText } from "node:util";

import { isCI, isTTY, log, spinner, taskLog } from "@clack/prompts";

import { Tail } from "@localtree/cli/ui/follow";

const FailureLines = 30;

export function output(text: string, lines: number, services = false, verbose = false) {
  const stream = process.stderr;
  const title = services ? "Application Logs" : `$ ${text}`;
  const tail = new Tail();
  const interactive = !verbose && isTTY(process.stdout) && isTTY(stream) && !isCI();
  const open = () =>
    taskLog({
      title: styleText("blueBright", title, { stream }),
      output: stream,
      limit: lines,
      retainLog: false,
      spacing: 0,
    });
  let live = interactive && !services ? open() : undefined;
  if (!interactive && !services) {
    stream.write(`${title}\n`);
  }

  return {
    ready(message: string) {
      if (!interactive) {
        stream.write(`${message}\n`);
        return;
      }
      if (!live) {
        log.step(message, { output: stream });
        return;
      }
      // Each redraw owns the bottom of the terminal. Keep readiness above that region.
      live.success(message);
      live = open();
      const buffered = tail.getLines(lines);
      if (buffered.length) {
        live.message(buffered.join("\n"));
      }
    },
    finish(code: number, stopped = false) {
      if (!live) {
        if (code && !stopped) {
          stream.write(`Command exited with code ${code}\n`);
        }
        return;
      }
      if (stopped) {
        live.success(services ? `Stopped  ${text}` : "Application stopped.");
        return;
      }
      if (code === 0) {
        live.success(`Completed  ${text}`);
        return;
      }
      const summary = `${title} exited with code ${code}`;
      live.error([summary, ...tail.getLines(FailureLines)].join("\n"), { showLog: false });
    },
    write(chunk: string) {
      if (!interactive) {
        process.stdout.write(chunk);
        return;
      }
      const completed = tail.write(chunk);
      if (completed.length) {
        live ??= open();
        live.message(completed.join("\n"));
      }
    },
  };
}

// Keep only a bounded diagnostic tail, even for long image pulls or builds.
export function progress(label: string, interactive: boolean, announce: boolean) {
  const stream = process.stderr;
  const tail = new Tail(FailureLines);
  const warnings: Array<string> = [];
  const busy = interactive ? spinner({ output: stream, withGuide: false }) : undefined;
  if (busy) {
    busy.start(label);
  } else if (announce) {
    stream.write(`${label}…\n`);
  }
  function write(chunk: string) {
    for (const line of tail.write(chunk)) {
      if (/\bwarn(?:ing)?\b|⚠/iu.test(line)) {
        warnings.push(line);
        if (warnings.length > FailureLines) {
          warnings.shift();
        }
      }
    }
  }
  return {
    write,
    finish(code: number, stopped = false) {
      busy?.clear();
      if (stopped) {
        return;
      }
      if (!code) {
        // Include a final warning even when the command omitted its trailing newline.
        write("\n");
      }
      const details = code ? tail.getLines(FailureLines) : warnings;
      if (!details.length) {
        return;
      }
      const text = details.join("\n");
      if (interactive) {
        log[code ? "error" : "warn"](text, { output: stream });
      } else {
        stream.write(`${text}\n`);
      }
    },
  };
}
