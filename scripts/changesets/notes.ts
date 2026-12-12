import { parseChangesetFile } from "@changesets/parse";
import type { Heading, Paragraph, RootContent } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown, gfmToMarkdown } from "mdast-util-gfm";
import { toMarkdown } from "mdast-util-to-markdown";
import { gfm } from "micromark-extension-gfm";

import type { Attribution } from "./github";

const Categories = [
  "Breaking Changes",
  "New Features",
  "Improvements",
  "Bug Fixes",
  "Performance",
  "Security",
  "Documentation",
] as const;

interface Entry {
  category: (typeof Categories)[number];
  title: Heading;
  summary: Paragraph;
  details: Array<RootContent>;
}

export function parseNotes(file: string, contents: string): Array<Entry> {
  const { releases, summary } = readFrontmatter(file, contents);
  if (releases.length !== 1 || releases[0]?.name !== "localtree" || releases[0].type === "none") {
    throw new Error(`${file}:2: Set localtree to patch, minor, or major in the frontmatter.`);
  }

  const { children } = fromMarkdown(summary, {
    extensions: [gfm()],
    mdastExtensions: [gfmFromMarkdown()],
  });
  const offset = contents.trimEnd().slice(0, -summary.length).split("\n").length - 1;
  const entries: Array<Entry> = [];
  let category: Entry["category"] | undefined;
  let entry: Entry | undefined;

  for (const [index, node] of children.entries()) {
    const location = `${file}:${offset + (node.position?.start.line ?? 1)}`;
    const next = children[index + 1];
    if (node.type === "heading" && node.depth === 2) {
      const [label] = node.children;
      category = Categories.find(
        (name) => node.children.length === 1 && label?.type === "text" && label.value === name,
      );
      if (!category) {
        throw new Error(`${location}: Choose a ## category from ${Categories.join(", ")}.`);
      }
      if (next?.type !== "heading" || next.depth !== 3) {
        throw new Error(`${location}: Add a ### change title under ${category}.`);
      }
    } else if (!category || (node.type === "heading" && node.depth === 1)) {
      throw new Error(`${location}: Start a section with a ## category, such as ## Bug Fixes.`);
    } else if (node.type === "heading" && node.depth === 3) {
      if (!node.children.length) {
        throw new Error(`${location}: Add a change title after ###.`);
      }
      if (next?.type !== "paragraph") {
        throw new Error(`${location}: Write a summary paragraph immediately after the title.`);
      }
      entry = { category, title: node, summary: next, details: [] };
      entries.push(entry);
    } else if (entry && node !== entry.summary) {
      entry.details.push(node);
    }
  }
  if (!entries.length) {
    throw new Error(`${file}: Add a ## category, ### change title, and summary paragraph.`);
  }
  return entries;
}

function readFrontmatter(file: string, contents: string) {
  if (!contents.trimStart().startsWith("---")) {
    throw new Error(`${file}:1: Start with --- and the localtree version bump.`);
  }
  try {
    return parseChangesetFile(contents);
  } catch (error) {
    throw new Error(`${file}:1: ${error instanceof Error ? error.message : String(error)}`, {
      cause: error,
    });
  }
}

export function renderNotes(
  changesets: Array<{ entries: Array<Entry>; attribution?: Attribution }>,
) {
  const groups = new Map<string, Array<string>>();
  const contributors = new Map<string, string>();
  for (const { entries, attribution } of changesets) {
    for (const login of attribution?.contributors ?? []) {
      contributors.set(login.toLowerCase(), login);
    }
    for (const entry of entries) {
      const group = groups.get(entry.category) ?? [];
      group.push(renderEntry(entry, attribution?.pr));
      groups.set(entry.category, group);
    }
  }
  const sections = Categories.flatMap((category) => {
    const group = groups.get(category);
    return group ? [`### ${category}\n\n${group.join("\n\n")}`] : [];
  });
  if (contributors.size) {
    const links = [...contributors.values()]
      .sort((a, b) => a.localeCompare(b, "en", { sensitivity: "base" }))
      .map((login) => `[@${login}](https://github.com/${login})`);
    sections.push(`### Contributors\n\n${links.join(", ")}`);
  }
  return sections.join("\n\n");
}

function renderEntry({ title, summary, details }: Entry, pr?: number) {
  const paragraph: Paragraph = {
    type: "paragraph",
    children: [
      { type: "strong", children: title.children },
      { type: "text", value: " — " },
      ...summary.children,
    ],
  };
  if (pr) {
    paragraph.children.push(
      { type: "text", value: " (" },
      {
        type: "link",
        url: `https://github.com/gerardsoftware/localtree/pull/${pr}`,
        children: [{ type: "text", value: `#${pr}` }],
      },
      { type: "text", value: ")" },
    );
  }
  const body = toMarkdown(
    { type: "root", children: [paragraph, ...details] },
    {
      extensions: [gfmToMarkdown()],
      bullet: "-",
      listItemIndent: "one",
      fences: true,
    },
  );
  return body
    .trimEnd()
    .split("\n")
    .map((line, index) => {
      if (!line) {
        return "";
      }
      return index === 0 ? `- ${line}` : `  ${line}`;
    })
    .join("\n");
}

export function insertRelease(history: string, version: string, notes: string) {
  const first = fromMarkdown(history).children.find(
    (node) => node.type === "heading" && node.depth === 2,
  );
  const start = first?.position?.start.offset ?? history.length;
  const header = history.slice(0, start).trimEnd() || "# localtree";
  const previous = history.slice(start);
  return `${header}\n\n## ${version}\n\n${notes.trimEnd()}\n${previous ? `\n${previous}` : ""}`;
}
