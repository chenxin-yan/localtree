import { composeProject } from "@localtree/core/workspace/name";
import type { Workspace } from "@localtree/core/workspace/resolve";
import { inherit } from "@localtree/support/process/env";

export const GeneratedVariables = [
  "COMPOSE_PROJECT_NAME",
  "PORTLESS_PREFIX",
  "WORKSPACE_NAME",
] as const;

type Generated = Record<(typeof GeneratedVariables)[number], string>;

/** Each invocation keeps its own shell, including an explicit CA bundle. */
export function sessionEnvironment({
  env,
  portlessCa,
}: {
  env: Record<string, string>;
  portlessCa?: string;
}) {
  const inherited = inherit();
  if (portlessCa) {
    inherited.NODE_EXTRA_CA_CERTS ??= portlessCa;
  }
  return { ...inherited, ...env };
}

export function variables(workspace: Pick<Workspace, "name" | "project" | "root">): Generated {
  return {
    COMPOSE_PROJECT_NAME: composeProject(workspace),
    PORTLESS_PREFIX: workspace.name,
    WORKSPACE_NAME: workspace.name,
  };
}
