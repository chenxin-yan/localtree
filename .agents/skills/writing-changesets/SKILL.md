---
name: writing-changesets
description:
  Write or review Localtree changesets for user-facing releases. Use when choosing a version bump,
  drafting release notes, or validating pending changesets.
---

# Writing Changesets

Add a changeset when a change warrants a release. Skip internal work such as CI or test maintenance.
Check pending files for an existing entry that covers the same change.

Run `pnpm changeset` and edit the generated file, or create `.changeset/<short-name>.md`. Use one
bump for `localtree` based on the largest impact in the file.

- `patch` for compatible fixes, including corrections to published documentation.
- `minor` for compatible new functionality.
- `major` for incompatible changes. Include migration steps.

Choose categories independently of the bump and commit messages. Use these exact level-two headings
as needed, in release order.

- **Breaking Changes** for changes that require migration.
- **New Features** for new capabilities.
- **Improvements** for refinements to existing behavior.
- **Bug Fixes** for corrected behavior.
- **Performance** for speed or resource savings.
- **Security** for security fixes.
- **Documentation** for changes to published guidance.

Give each change a short level-three title and a first paragraph explaining the effect on users. Put
examples, lists, tables, and migration details in subsequent blocks. Repeat level-three headings for
more entries. Start a new category with a level-two heading. Omit empty sections, commit prefixes,
hashes, PR numbers, and credits. Release automation adds links and contributor names.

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

Run `pnpm check:changesets` and fix any reported files. Use `pnpm changeset status` to check the
planned bump. Commit the Markdown file with the change. Leave versioning to the release workflow.
