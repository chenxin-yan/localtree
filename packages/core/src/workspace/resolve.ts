import { realpath } from "node:fs/promises";

import { Data, Effect } from "effect";

import { workspaceName } from "@localtree/core/workspace/name";
import { capture } from "@localtree/support/process/capture";
import { toError } from "@localtree/support/utils/error";

export interface GitWorkspace {
  root: string;
  gitDir: string;
  commonDir: string;
  isLinked: boolean;
}

export interface Workspace extends GitWorkspace {
  name: string;
  project: string;
}

export class WorkspaceError extends Data.TaggedError("WorkspaceError")<{
  message: string;
  cause: unknown;
}> {}

// One call reports all three paths, one per line (Git 2.31+).
const Flags = ["--path-format=absolute", "--show-toplevel", "--git-dir", "--git-common-dir"];

const git = Effect.fn("Workspaces.git")(function* (cwd: string = process.cwd()) {
  const stdout = yield* Effect.tryPromise({
    try: () => capture("git", ["rev-parse", ...Flags], { cwd }),
    catch: (cause) =>
      new WorkspaceError({ message: "Run localtree inside a Git working tree.", cause }),
  });

  // Canonical paths keep symlinked checkouts on the same session and lock.
  const [root = "", gitDir = "", commonDir = ""] = yield* Effect.forEach(
    stdout.trim().split(/\r?\n/u),
    (entry) =>
      Effect.tryPromise({
        try: () => realpath(entry),
        catch: (cause) => new WorkspaceError({ message: toError(cause).message, cause }),
      }),
    { concurrency: "unbounded" },
  );

  return { commonDir, gitDir, isLinked: gitDir !== commonDir, root };
});

function name(project: string, checkout: GitWorkspace): Workspace {
  return {
    ...checkout,
    name: workspaceName(project, checkout.root, checkout.isLinked),
    project,
  };
}

function resolve(project: string, cwd = process.cwd()) {
  return Effect.map(git(cwd), (checkout) => name(project, checkout));
}

export const Workspaces = { git, name, resolve };
