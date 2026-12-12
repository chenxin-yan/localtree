import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";
import { describe, expect, it } from "vite-plus/test";

import { attribution } from "@scripts/changesets/github";
import { insertRelease, parseNotes, renderNotes } from "@scripts/changesets/notes";

function changeset(body: string) {
  return parseNotes("example.md", `---\nlocaltree: patch\n---\n\n${body}`);
}

describe("changesets", () => {
  it("rejects frontmatter that would consume a note without bumping the published package", () => {
    const body = "## Bug Fixes\n\n### Proxy\n\nKeep the proxy alive.";
    expect(() => parseNotes("proxy.md", `---\nlocaltree: none\n---\n\n${body}`)).toThrow(
      "proxy.md:2: Set localtree to patch, minor, or major",
    );
  });

  it.each([
    ["## Fixes", "example.md:5: Choose a ## category"],
    ["### Missing category", "example.md:5: Start a section"],
    ["## Bug Fixes\n\n## Improvements", "example.md:5: Add a ### change title"],
    ["## Bug Fixes\n\n###\n\nText.", "example.md:7: Add a change title"],
    ["## Bug Fixes\n\n### Fix\n\n- Details", "example.md:7: Write a summary paragraph"],
  ])("rejects invalid release notes in %s", (body, message) => {
    expect(() => changeset(body)).toThrow(message);
  });

  it("groups changes across files and keeps supporting blocks inside the correct bullet", () => {
    const entries = changeset(`## Bug Fixes

### Isolation

Use the worktree hash once.

## New Features

### Service Scripts

Run \`localtree run\` with [profiles](https://example.com).

Choose a service.

- Web
- API

\`\`\`sh
## This is a comment
localtree run web test
\`\`\`

| Service | Script |
| ------- | ------ |
| web     | test   |

### Routes

Open the app URL.`);
    const notes = renderNotes([
      { entries, attribution: { pr: 42, contributors: ["zoe", "Alice"] } },
      {
        entries: changeset("## Bug Fixes\n\n### Proxy\n\nKeep the proxy alive."),
        attribution: { contributors: ["zoe"] },
      },
    ]);
    expect(notes).toContain(
      "- **Service Scripts** — Run `localtree run` with [profiles](https://example.com). ([#42](https://github.com/gerardsoftware/localtree/pull/42))",
    );
    expect(notes).toContain("- **Proxy** — Keep the proxy alive.\n\n### Contributors");
    expect(notes.split("### Contributors\n\n")[1]).toBe(
      "[@Alice](https://github.com/Alice), [@zoe](https://github.com/zoe)",
    );
    const { children } = fromMarkdown(notes, {
      extensions: [gfm()],
      mdastExtensions: [gfmFromMarkdown()],
    });
    expect(
      children.flatMap((node) => (node.type === "heading" ? [node.children] : [])),
    ).toMatchObject([
      [{ value: "New Features" }],
      [{ value: "Bug Fixes" }],
      [{ value: "Contributors" }],
    ]);
    const lists = children.filter((node) => node.type === "list");
    expect(lists.map((list) => list.children.length)).toEqual([2, 2]);
    expect(lists[0]?.children[0]?.children.map((node) => node.type)).toEqual([
      "paragraph",
      "paragraph",
      "list",
      "code",
      "table",
    ]);
  });

  it("inserts a release after the preamble without rewriting previous entries", () => {
    const header = "# localtree\n\nSee [releases](https://example.com).\n\n";
    const previous = "## 0.1.0\n\n- Original *notes*.\n";
    const notes = "### Bug Fixes\n\n- **Proxy** — Keep the proxy alive.";
    expect(insertRelease(header + previous, "0.1.1", notes)).toBe(
      `${header}## 0.1.1\n\n${notes}\n\n${previous}`,
    );
  });

  it("credits a merged PR author and recognized co-authors, falling back to a direct push author", () => {
    const authors = {
      nodes: [
        { user: { login: "committer" } },
        { user: { login: "coauthor" } },
        { user: null },
        { user: { login: "app[bot]" } },
      ],
    };
    const open = { number: 7, merged: false, author: { kind: "User", login: "other" } };
    const merged = { number: 42, merged: true, author: { kind: "User", login: "author" } };
    expect(attribution({ authors, associatedPullRequests: { nodes: [open, merged] } })).toEqual({
      pr: 42,
      contributors: ["author", "coauthor"],
    });
    expect(attribution({ authors, associatedPullRequests: { nodes: [open] } })).toEqual({
      pr: undefined,
      contributors: ["committer", "coauthor"],
    });
    expect(
      attribution({
        authors,
        associatedPullRequests: { nodes: [{ ...merged, author: { kind: "Bot", login: "app" } }] },
      }),
    ).toEqual({
      pr: 42,
      contributors: ["coauthor"],
    });
  });
});
