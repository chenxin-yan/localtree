import path from "node:path";

import { BaseSequencer } from "vite-plus/test/node";
import type { TestSpecification } from "vite-plus/test/node";

// Approximate Windows durations in seconds. Only process-heavy suites need a hint.
const Seconds = new Map([
  ["lifecycle/hooks", 20],
  ["lifecycle/registry", 20],
  ["lifecycle/compose", 15],
  ["lifecycle/recovery", 15],
  ["lifecycle/session", 14],
  ["services/profile", 13],
  ["services/start", 13],
  ["cli/commands", 12],
  ["cli/output", 12],
  ["api/recovery", 12],
  ["api/exec", 10],
  ["api/run", 10],
  ["api/builder", 9],
  ["lifecycle/ownership", 9],
  ["lifecycle/shutdown", 9],
  ["services/scripts", 8],
  ["process", 4],
  ["session", 3],
  ["config", 2],
]);

function duration(file: TestSpecification) {
  const name = path
    .relative("tests", file.moduleId)
    .replaceAll("\\", "/")
    .replace(/\.test\.ts$/u, "");
  return Seconds.get(name) ?? 1;
}

export class BalancedSequencer extends BaseSequencer {
  override async sort(files: Array<TestSpecification>) {
    // shard() already put the longest suites first. Keep both workers busy from the start.
    return this.ctx.config.shard ? files : super.sort(files);
  }

  override async shard(files: Array<TestSpecification>) {
    const shard = this.ctx.config.shard;
    if (!shard) {
      return files;
    }
    // All runners must partition the same list, regardless of local timing caches.
    const ordered = files.toSorted(
      (a, b) => duration(b) - duration(a) || a.moduleId.localeCompare(b.moduleId),
    );
    const loads = Array.from({ length: shard.count }, () => 0);
    return ordered.filter((file) => {
      const lightest = Math.min(...loads);
      const index = loads.indexOf(lightest);
      loads[index] = lightest + duration(file);
      return index === shard.index - 1;
    });
  }
}
