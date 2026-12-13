import type { Extension } from "@localtree/core/config/types";
import type { Result, Running } from "@localtree/core/session/launch";
import type { ProcessResult } from "@localtree/support/process/run";

export interface SessionOptions {
  cwd: string;
  config: Extension;
  profile?: string;
  expose?: boolean;
}

export type Request =
  | ({ type: "start"; detached?: boolean } & SessionOptions)
  | { type: "detach" }
  | { type: "exec"; id: number; command: Array<string> }
  | { type: "stop" };

/** An error as it crosses the owner process boundary. `name` identifies the failure. */
export interface Failure {
  name: string;
  message: string;
  errors?: Array<Failure>;
}

export type Response =
  | { type: "detached" }
  | { type: "ready"; session: Pick<Running, "workspace" | "env" | "profile" | "publicUrls"> }
  | { type: "exit"; result: Result }
  | { type: "error"; error: Failure }
  | { type: "result"; id: number; result: ProcessResult }
  | { type: "failure"; id: number; error: Failure };

export function failure(error: Error): Failure {
  const result: Failure = { message: error.message, name: error.name };

  if (error instanceof AggregateError) {
    result.errors = error.errors.map(failure);
  }

  return result;
}

export function restore(error: Failure): Error {
  const restored = error.errors
    ? new AggregateError(error.errors.map(restore), error.message)
    : new Error(error.message);

  restored.name = error.name;

  return restored;
}
