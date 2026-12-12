import type { Workspace } from "@localtree/core/workspace/resolve";
import { hash } from "@localtree/support/utils/hash";

const SuffixLength = 8;

const ComposePrefix = "containers-";

const DnsLabelLimit = 63;

// A Compose project occupies one DNS label, including the prefix and one checkout suffix.
export const NameLimit = DnsLabelLimit - ComposePrefix.length - 1 - SuffixLength;

function checkoutName(project: string, root: string): string {
  return `${project}-${hash(root).slice(0, SuffixLength)}`;
}

export function workspaceName(project: string, root: string, isLinked: boolean): string {
  return isLinked ? checkoutName(project, root) : project;
}

export function composeProject({ project, root }: Pick<Workspace, "project" | "root">): string {
  return `${ComposePrefix}${checkoutName(project, root)}`;
}
