import path from "node:path";

import { BaseSequencer } from "vite-plus/test/node";
import type { TestSpecification } from "vite-plus/test/node";

// Approximate Windows durations in seconds. Only process-heavy suites need a hint.
const Seconds = new Map([
  ["cli", 15],
  ["services/profile", 14],
  ["services/start", 13],
  ["lifecycle/session", 12],
  ["api/builder", 12],
  ["api/exec", 10],
  ["api/run", 10],
  ["api/recovery", 10],
  ["lifecycle/compose", 10],
  ["services/scripts", 9],
  ["lifecycle/registry", 9],
  ["lifecycle/ownership", 8],
  ["lifecycle/recovery", 8],
  ["lifecycle/hooks", 8],
]);

function duration(file: TestSpecification) {
  const name = path
    .relative("tests", file.moduleId)
    .replaceAll("\\", "/")
    .replace(/\.test\.ts$/u, "");
  return Seconds.get(name) ?? 1;
}

export class BalancedSequencer extends BaseSequencer {
  override async shard(files: Array<TestSpecification>) {
    const shard = this.ctx.config.shard;
    if (!shard) {
      return files;
    }
    // All runners must partition the same list, regardless of local timing caches.
    const ordered = files.toSorted(
      (a, b) => duration(b) - duration(a) || a.moduleId.localeCompare(b.moduleId),
    );
    return ordered.filter((_, index) => index % shard.count === shard.index - 1);
  }
}
