import path from "node:path";

import { BaseSequencer } from "vite-plus/test/node";
import type { TestSpecification } from "vite-plus/test/node";

// Approximate Windows durations in seconds. Only process-heavy suites need a hint.
const Seconds = new Map([
  ["lifecycle/hooks", 15],
  ["lifecycle/registry", 21],
  ["lifecycle/compose", 17],
  ["lifecycle/recovery", 6],
  ["lifecycle/session", 13],
  ["services/profile", 8],
  ["services/start", 12],
  ["cli/commands", 11],
  ["cli/output", 7],
  ["api/recovery", 9],
  ["api/exec", 12],
  ["api/run", 14],
  ["api/builder", 9],
  ["lifecycle/ownership", 3],
  ["lifecycle/shutdown", 7],
  ["services/scripts", 6],
  ["process", 2],
]);

const ProxySeconds = 7;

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
    const proxy = process.env.LOCALTREE_TEST_PROXY_SHARD;
    const offsets = Array.from({ length: shard.count }, (_, index) =>
      proxy === `${index + 1}/${shard.count}` ? ProxySeconds : 0,
    );
    // Model the two workers per shard separately. A long suite can leave one worker idle
    // even when the total duration per shard is balanced.
    const loads: Array<number> = [...offsets, ...offsets];
    return ordered.filter((file) => {
      const lightest = Math.min(...loads);
      const index = loads.indexOf(lightest);
      loads[index] = lightest + duration(file);
      return index % shard.count === shard.index - 1;
    });
  }
}
