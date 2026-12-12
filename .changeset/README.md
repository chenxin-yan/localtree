# Writing Changesets

Add a changeset when a change warrants a release. Internal changes can skip this step.

1. Run `pnpm changeset` and select `localtree`.
2. Choose `patch` for compatible fixes, `minor` for new features, or `major` for breaking changes.
3. Edit the generated Markdown file using the format below.
4. Run `pnpm check:changesets` and commit the file with your change.

```markdown
---
localtree: minor
---

## New Features

### Service Scripts

Run package scripts with the active worktree’s environment.

- Run migrations with `localtree run api migrate`.
- Test the web app with `localtree run web test`.

## Bug Fixes

### Worktree Isolation

Compose project names now include the worktree hash only once.
```

## Categories and Entries

Use any of these level-two headings. The release notes group entries in this order, regardless of
the version bump or commit message.

- `## Breaking Changes`
- `## New Features`
- `## Improvements`
- `## Bug Fixes`
- `## Performance`
- `## Security`
- `## Documentation`

Give each entry a `###` title and a summary paragraph. Explain what users can do or what they need
to change. Add paragraphs, lists, code blocks, or tables below the summary as needed.

Repeat `###` for another change or `##` for a new category. Choose the bump for the largest change
in the file. The [release workflow](../CONTRIBUTING.md#releases) adds PR links and contributor
credits automatically.
