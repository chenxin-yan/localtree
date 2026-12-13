import path from "node:path";

import { BaseSequencer } from "vite-plus/test/node";
import type { TestSpecification } from "vite-plus/test/node";

// Approximate Windows durations in seconds. Only process-heavy suites need a hint.
const Seconds = new Map([
  ["lifecycle/hooks", 17],
  ["lifecycle/registry", 22],
  ["lifecycle/compose", 19],
  ["lifecycle/recovery", 8],
  ["lifecycle/session", 16],
  ["services/profile", 8],
  ["services/start", 12],
  ["cli/commands", 13],
  ["cli/output", 10],
  ["api/recovery", 10],
  ["api/exec", 15],
  ["api/run", 16],
  ["api/builder", 9],
  ["lifecycle/ownership", 3],
  ["lifecycle/shutdown", 5],
  ["services/scripts", 6],
  ["process", 2],
  ["workspace", 2],
]);

// The separate cold proxy step occupies both Windows workers for about ten seconds.
const ProxyWeight = 2 * 10;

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
    const loads = Array.from({ length: shard.count }, (_, index) =>
      proxy === `${index + 1}/${shard.count}` ? ProxyWeight : 0,
    );
    return ordered.filter((file) => {
      const lightest = Math.min(...loads);
      const index = loads.indexOf(lightest);
      loads[index] = lightest + duration(file);
      return index === shard.index - 1;
    });
  }
}
