import { Context } from "effect";

export interface Output {
  write: (chunk: string) => void;
  finish: (code: number, stopped?: boolean) => void;
}

export interface UI {
  readonly verbose: boolean;
  label: (name: string) => string;
  progress: (label: string) => Output;
  output: (command: string, lines: number, services?: boolean) => Output;
  panel: (title: string, fields: Record<string, string>) => void;
  ready: (message: string) => void;
  info: (message: string) => void;
  success: (message: string) => void;
  warn: (message: string) => void;
  error: (message: string) => void;
  end: (message: string, tone?: "success" | "error" | "hint" | "warning") => void;
}

export const Terminal = Context.Service<UI>("@localtree/Terminal");

function ignore(): void {
  // Programmatic sessions do not render terminal UI.
}

export const Silent: UI = {
  verbose: false,
  label: (name) => name,
  progress: () => ({ finish: ignore, write: ignore }),
  end: ignore,
  error: ignore,
  info: ignore,
  output: () => ({ finish: ignore, write: ignore }),
  panel: ignore,
  ready: ignore,
  success: ignore,
  warn: ignore,
};
