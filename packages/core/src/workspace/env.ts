import { composeProject } from "@localtree/core/workspace/name";
import type { Workspace } from "@localtree/core/workspace/resolve";

export const GeneratedVariables = [
  "COMPOSE_PROJECT_NAME",
  "PORTLESS_PREFIX",
  "WORKSPACE_NAME",
] as const;

type Generated = Record<(typeof GeneratedVariables)[number], string>;

export function variables(workspace: Pick<Workspace, "name" | "project" | "root">): Generated {
  return {
    COMPOSE_PROJECT_NAME: composeProject(workspace),
    PORTLESS_PREFIX: workspace.name,
    WORKSPACE_NAME: workspace.name,
  };
}
