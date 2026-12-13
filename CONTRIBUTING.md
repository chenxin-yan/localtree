# Contributing

Use Git 2.32+, Node.js `^24.11.0 || >=26`, and the pnpm version in `package.json`.

We use [mise](https://mise.jdx.dev) to pin Node.js and pnpm versions.

```sh
pnpm install --frozen-lockfile
pnpm check
pnpm test
pnpm build
```

Run `pnpm fix` to apply formatting and lint fixes before committing.

## CLI Development

Run `pnpm dev --help` to try the CLI from source. To test a build in another project, run
`node /absolute/path/to/localtree/dist/cli.js` from that project’s Git worktree.

Declare dependencies in the workspace that imports them. Keep Effect types behind the
`localtree/effect` entry point so the CLI and Promise API work without the optional peer.

## Agent Skills

Run `pnpm exec arc sync --yes` to restore missing project skills. To change the selection, edit
`.agents/agents.toml`, sync again, and commit the manifest and `.agents/agents.lock`.

Edit the CLI’s built-in guides in `apps/cli/src/skills.ts`. Check them with `pnpm dev skills` and
`pnpm dev skills get core`.

## Live Tests

Run `pnpm build` first. Put the required tools on `PATH`.

- `pnpm test:proxy` checks routing and shutdown. It requires Portless 0.18.1+ and curl.
- `pnpm test:live` includes the proxy check and also requires Docker Compose, Vite, Varlock,
  dotenvx, and Bun. The Compose test may pull `nginx:alpine` and `redis:alpine`.

To run individual checks in a POSIX shell, select the test files directly.

```sh
LOCALTREE_TEST_LIVE=1 LOCALTREE_TEST_CLI=dist/cli.js pnpm test tests/compose-live.test.ts
LOCALTREE_TEST_LIVE=1 LOCALTREE_TEST_RUNNERS=1 LOCALTREE_TEST_CLI=dist/cli.js \
  pnpm test tests/preview-live.test.ts tests/runners-live.test.ts
```

## Releases

For changes that warrant a release, [write a changeset](.changeset/README.md). Run
`pnpm check:changesets` to validate it and `pnpm changeset status` to preview version bumps.

Review the version and changelog in the release pull request before merging. After checks pass on
`main`, the Release workflow publishes to npm and creates a GitHub release. To retry, run the
workflow manually on `main`.
