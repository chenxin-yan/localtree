import { styleText } from "node:util";
import type { InspectColor } from "node:util";

import { intro, isCI, isTTY, log, note, outro } from "@clack/prompts";

import { output, progress } from "@localtree/cli/ui/command";
import type { UI } from "@localtree/support/ui";

const Colors = { success: "green", error: "red", hint: "cyan", warning: "yellow" } as const;
const Acronyms = new Set(["api", "cdn", "db", "http", "https", "ui", "ws"]);

export type Command = "init" | "start" | "stop" | "prune" | "list" | "status" | "doctor" | "skills";

/** A single command owns its frame. Only application output goes to stdout during a session. */
export function createUI(command: Command, verbose = false): UI {
  const stream =
    command === "start" || command === "stop" || command === "prune"
      ? process.stderr
      : process.stdout;
  const framed = isTTY(stream) && (command !== "start" || isTTY(process.stdout)) && !isCI();
  const options = { output: stream };

  function label(name: string) {
    // Preserve explicit casing in names such as Node.js and custom profiles.
    if (!framed || /[A-Z]/u.test(name)) {
      return name;
    }
    return name.replaceAll(/\b[a-z][a-z0-9]*\b/gu, (word) => {
      // Linked worktrees end in an eight-character checkout hash.
      if (name.endsWith(`-${word}`) && /^[a-f0-9]{8}$/u.test(word)) {
        return word;
      }
      return Acronyms.has(word) ? word.toUpperCase() : word.charAt(0).toUpperCase() + word.slice(1);
    });
  }

  const paint = (color: InspectColor | Array<InspectColor>, text: string) =>
    framed ? styleText(color, text, { stream }) : text;
  const highlight = (text: string) =>
    framed
      ? text.replaceAll(/`([^`\n]+)`/gu, (_, code: string) => paint("blueBright", code))
      : text;

  let active: ReturnType<typeof output> | undefined;
  let consecutive = false;
  if (framed) {
    intro(
      `${paint(["bgCyan", "black"], " Localtree ")}  ${paint("bold", label(command))}`,
      options,
    );
  }

  function message(kind: "info" | "step" | "warn" | "error", text: string) {
    if (!framed) {
      const target = kind === "error" || kind === "warn" ? process.stderr : stream;
      target.write(`${text}\n`);
      return;
    }
    log[kind](highlight(text), { ...options, spacing: consecutive ? 0 : 1 });
    consecutive = true;
  }

  return {
    verbose,
    label,
    progress: (label) => progress(label, framed, command !== "stop" && command !== "prune"),
    info: (text) => message("info", text),
    success: (text) => message("step", text),
    warn: (text) => message("warn", text),
    error: (text) => message("error", text),
    panel(title, fields) {
      const width = Math.max(0, ...Object.keys(fields).map((key) => key.length));
      const rows = Object.entries(fields).map(
        ([key, value]) =>
          `${paint("dim", label(key).padEnd(width))}  ${value.replaceAll("\n", `\n${" ".repeat(width + 2)}`)}`,
      );
      const body = rows.join("\n");
      if (!framed) {
        stream.write(`${title}\n${body}\n`);
      } else if (active) {
        active.ready([title, ...rows].join("\n"));
      } else if (stream.columns < 48) {
        log.step([title, ...rows].join("\n"), options);
      } else {
        note(body, paint("bold", title), options);
      }
      consecutive = false;
    },
    output(text, lines, services) {
      const task = output(text, lines, services, verbose);
      active = task;
      return {
        write: (chunk) => task.write(chunk),
        finish(code, stopped) {
          task.finish(code, stopped);
          active = undefined;
          consecutive = false;
        },
      };
    },
    ready(text) {
      if (active) {
        active.ready(text);
      } else {
        message("step", text);
      }
    },
    end(text, tone = "success") {
      if (framed) {
        outro(paint(Colors[tone], highlight(text)), options);
      } else {
        const target = tone === "error" || tone === "warning" ? process.stderr : stream;
        target.write(`${text}\n`);
      }
    },
  };
}
