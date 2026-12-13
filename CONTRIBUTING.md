# Contributing

Use Git 2.32+, Node.js 24.11+ or 26+, and the pnpm version in `package.json`. Clone
[the repository](https://github.com/gerardsoftware/localtree) and run these commands from its root.

```sh
pnpm install --frozen-lockfile
pnpm check
pnpm test
pnpm build
```

Installation activates the Vite+ Git hooks. Run `pnpm fix` to apply formatting and lint fixes before
committing. The pre-commit hook checks staged files.

Use `pnpm dev --help` to run the CLI from source. To try the build in another project, run
`node /absolute/path/to/localtree/dist/cli.js` from that project’s Git worktree.

## Workspace

- `apps/cli` defines Crust commands and renders terminal output.
- `packages/core` owns the Effect actions, session worker, and public API.
- `packages/support` provides process management and shared interfaces.

Declare dependencies in the workspace that imports them. Vite+ bundles the CLI and Promise API so
consumers install no runtime dependencies. Keep Effect types behind the `localtree/effect` entry
point, where they resolve against the consumer’s optional Effect peer.

## Agent Skills

Install agentsrc with `npm install --global agentsrc`. Run `arc sync` to install contributor skills.
Edit `.agents/agents.toml` to change the selection, then run `arc sync` again. Commit changes to the
manifest and `.agents/agents.lock`. Git tracks the local `writing-changesets` skill and ignores
downloaded skills and `skills-lock.json`.

The CLI’s built-in guides live in `apps/cli/src/skills.ts`. Check them with `pnpm dev skills` and
`pnpm dev skills get core`.

## Tests

Run `pnpm test` to test the source. Run `pnpm build` before running the live tests.

- `pnpm test:proxy` runs the Windows CI proxy check on any supported platform. It requires Portless
  0.18.1+ and curl on `PATH`.
- `pnpm test:live` runs all live tests, including the proxy check. It also requires Docker with
  Compose, Vite, Varlock, dotenvx, and Bun.

The proxy check requests the app through its assigned URL and verifies that the private proxy
survives `localtree stop`. The Compose test checks routing across two worktrees and may pull
`nginx:alpine` and `redis:alpine`. The tests stop their projects and proxies when they finish.

To run just the Compose test or check Vite preview and environment loaders separately, use these
commands in a POSIX shell.

```sh
LOCALTREE_TEST_LIVE=1 LOCALTREE_TEST_CLI=dist/cli.js pnpm test tests/compose-live.test.ts
LOCALTREE_TEST_LIVE=1 LOCALTREE_TEST_RUNNERS=1 LOCALTREE_TEST_CLI=dist/cli.js \
  pnpm test tests/preview-live.test.ts tests/runners-live.test.ts
```

## Releases

### Changesets

For changes that warrant a release, [write a changeset](.changeset/README.md). Agents can use the
`writing-changesets` skill after `arc sync`. Edit its
[source](.agents/skills/writing-changesets/SKILL.md) to update the instructions.

Run `pnpm check:changesets` to validate pending files and `pnpm changeset status` to preview version
bumps. The pre-commit hook checks staged changesets. CI checks all pending files.

After checks pass on `main`, the Release workflow opens or updates a version pull request. Review
the version and changelog before merging. Once checks pass again, the workflow publishes `localtree`
to npm and creates a `localtree@<version>` GitHub release. The three private workspaces stay at
`0.0.0`.

The workflow runs `pnpm run version-packages` to validate changesets and generate the changelog. The
release app opens the version PR and looks up merged PR authors, direct commit authors, and
recognized co-authors. Local runs without `GITHUB_TOKEN` omit links and credits. After the merge,
the workflow uses its built-in GitHub token to tag the release and publish the same notes.

To retry a release with fresh checks, run the Release workflow manually on `main`.

### One-Time Setup

1. Give the release GitHub App write access to contents and pull requests for
   `gerardsoftware/localtree`.
2. Set `RELEASE_APP_CLIENT_ID` and `RELEASE_APP_PRIVATE_KEY` as Actions secrets for version PRs.
   Private repositories on GitHub Free require repository secrets.
3. If `localtree` is unpublished, publish the initial version from an authenticated npm account with
   `pnpm publish --access public`.
4. Before merging the first version PR, configure
   [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/) for
   `gerardsoftware/localtree` and `release.yml`. Allow direct publishing.
