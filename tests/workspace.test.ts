import { mkdir, symlink } from "node:fs/promises";
import path from "node:path";

import { Effect } from "effect";
import { execa } from "execa";
import { describe, expect, it } from "vite-plus/test";

import { Compose } from "@localtree/core/compose";
import { variables } from "@localtree/core/workspace/env";
import { workspaceName } from "@localtree/core/workspace/name";
import { Workspaces } from "@localtree/core/workspace/resolve";
import { createCommittedRepo, createTempDir } from "@tests/helpers";

describe("workspace", () => {
  it("uses Git semantics for main checkouts, nested directories, and linked worktrees", async () => {
    const root = await createCommittedRepo();
    await mkdir(path.join(root, "nested"));
    const main = await Effect.runPromise(Workspaces.resolve("project", path.join(root, "nested")));
    expect(main).toMatchObject({ isLinked: false, name: "project" });
    const worktree = path.join(await createTempDir(), "feature");
    await execa("git", ["-C", root, "worktree", "add", "-qb", "feature", worktree]);
    const linked = await Effect.runPromise(Workspaces.resolve("project", worktree));
    const name: unknown = expect.stringMatching(/^project-[a-f0-9]{8}$/u);
    expect(linked).toMatchObject({ isLinked: true, name });
    const workspace = await Effect.runPromise(Workspaces.resolve("project", worktree));
    expect(linked.name).toBe(workspace.name);
    const other = path.join(await createTempDir(), "other");
    await execa("git", ["-C", root, "worktree", "add", "-qb", "other", other]);
    const otherWorkspace = await Effect.runPromise(Workspaces.resolve("project", other));
    expect(otherWorkspace.name).not.toBe(linked.name);
    const alias = path.join(await createTempDir(), "alias");
    await symlink(worktree, alias, process.platform === "win32" ? "junction" : "dir");
    const aliasedWorkspace = await Effect.runPromise(Workspaces.resolve("project", alias));
    expect(aliasedWorkspace.name).toBe(linked.name);
  });

  it.each([false, true])(
    "adds the checkout hash exactly once to Compose names (linked: %s)",
    (isLinked) => {
      const root = "/work/project/feature-a";
      const workspace = {
        root,
        project: "project",
        name: workspaceName("project", root, isLinked),
      };
      const expected = "containers-project-f86c5220";
      expect(Compose.prepare({ files: [], profiles: [] }, workspace).project).toBe(expected);
      expect(variables(workspace).COMPOSE_PROJECT_NAME).toBe(expected);
    },
  );

  it("rejects non-Git directories", async () => {
    await expect(
      Effect.runPromise(Workspaces.resolve("project", await createTempDir())),
    ).rejects.toThrow("Git working tree");
  });

  it("a main checkout with a separate Git directory remains the main checkout", async () => {
    const parent = await createTempDir();
    const root = path.join(parent, "repo");
    await execa("git", ["init", "-q", "--separate-git-dir", path.join(parent, "metadata"), root]);
    const workspace = await Effect.runPromise(Workspaces.resolve("project", root));
    expect(workspace.name).toBe("project");
  });

  it.each([
    { root: "/work/project/feature-a", want: "project-f86c5220" },
    { root: "/work/project/feature-b", want: "project-3c30cd5a" },
  ])("derives a worktree name from its canonical root: $root", ({ root, want }) => {
    expect(workspaceName("project", root, true)).toBe(want);
  });
});
