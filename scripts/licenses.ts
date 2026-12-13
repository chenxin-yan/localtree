import { readFile, readdir } from "node:fs/promises";
import path from "node:path";

import type { TsdownPlugin } from "vite-plus/pack";

// Keep notices next to the distributed code, including transitive dependencies.
export const Licenses: TsdownPlugin = {
  name: "localtree:licenses",
  async generateBundle(_, bundle) {
    const roots = new Set<string>();
    for (const chunk of Object.values(bundle)) {
      if (chunk.type !== "chunk" || !chunk.fileName.endsWith(".js")) {
        continue;
      }
      for (const id of chunk.moduleIds) {
        const match = /^(.*\/node_modules\/(?:@[^/]+\/)?[^/]+)\//u.exec(id.replaceAll("\\", "/"));
        if (match?.[1] && path.isAbsolute(id)) {
          roots.add(match[1]);
        }
      }
    }
    if (!roots.size) {
      return;
    }

    const notices = await Promise.all(
      [...roots].map(async (root) => {
        const file = (await readdir(root)).find((name) => /^licen[cs]e(\.(txt|md))?$/iu.test(name));
        const name = root.slice(root.lastIndexOf("/node_modules/") + "/node_modules/".length);
        // The 0.7.0 npm archives omit the license from anomalyco/opentunnel v0.7.0.
        if (!file && (name === "@opentunnel/client" || name === "@opentunnel/protocol")) {
          const license = new URL("./opentunnel.LICENSE.txt", import.meta.url);
          return `${name}\n\n${(await readFile(license, "utf8")).trim()}`;
        }
        if (!file) {
          throw new Error(`Missing license for bundled dependency ${name}.`);
        }
        return `${name}\n\n${(await readFile(path.join(root, file), "utf8")).trim()}`;
      }),
    );
    this.emitFile({
      type: "asset",
      fileName: "THIRD_PARTY_LICENSES.txt",
      source: notices.sort().join("\n\n---\n\n") + "\n",
    });
  },
};
