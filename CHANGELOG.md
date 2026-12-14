# localtree

## 0.2.0

### New Features

- **Background sessions and host logs** — Use `localtree start --detach` to return after startup.
  Read recent output from detached host services with `localtree logs` or `localtree logs web`.
  Output is kept until the next start. ([#2](https://github.com/gerardsoftware/localtree/pull/2))

- **Reset Compose volumes** — Use `localtree stop --volumes` to delete this worktree’s managed
  Compose volume data during teardown. Normal stops and automatic cleanup still preserve named
  volumes. ([#2](https://github.com/gerardsoftware/localtree/pull/2))

- **Public URLs With OpenTunnel** — Run `localtree start --expose` to share all managed HTTP apps
  for one session. Anyone with a public URL can reach the corresponding app. Local URLs remain
  available, and builds and running apps use public URLs for service references such as
  `${api.url}`. ([#7](https://github.com/gerardsoftware/localtree/pull/7))

- **Prepare a workspace before builds** — Use `hooks.prepare` to run an existing root command after
  Compose bindings resolve and before services build. The hook runs on every start, including
  projects without Compose. ([#2](https://github.com/gerardsoftware/localtree/pull/2))

- **Wait for applications and workers** — Set `ready` to wait for an HTTP response or a log message
  and `dependsOn` to start services in order. The CLI and TypeScript API wait for configured checks
  and clean up after startup failures. ([#2](https://github.com/gerardsoftware/localtree/pull/2))

### Improvements

- **Environment diagnostics** — `localtree doctor` explains when session settings can shadow
  developer defaults and detects dotenv options that can overwrite worktree settings.
  ([#1](https://github.com/gerardsoftware/localtree/pull/1))

### Bug Fixes

- **HTTPS in workers and scripts** — For managed HTTPS apps with Portless 0.19+, Localtree supplies
  the proxy CA to Node.js builds, workers, hooks, and commands run with `localtree run` or
  `localtree exec`. Explicit certificate settings still take precedence. Managed apps use the
  Portless installation checked at startup.
  ([#1](https://github.com/gerardsoftware/localtree/pull/1))

### Documentation

- **Setup with existing scripts** — Use `localtree skills get config` for configuration and startup
  order. The setup and services guides cover secondary scripts, existing environment loaders, and
  verification. ([#1](https://github.com/gerardsoftware/localtree/pull/1))

### Contributors

[@gerardbalaoro](https://github.com/gerardbalaoro)

## 0.1.0

### New Features

- **Worktree Isolation** — Run Git worktrees side by side with separate URLs, ports, and Docker
  Compose projects. Keep your existing development scripts and Compose files.
- **Web and API Services** — Give the primary service a URL like `studio.localhost` and the API
  `api.studio.localhost`. Pass each service the other’s URL through environment variables.
- **Profiles** — Define separate build commands, startup scripts, and environment variables for
  development, Vite preview, and local production builds.
- **Service Scripts** — Run migrations with `localtree run api migrate` using the active worktree’s
  database connection and service environment.
- **Setup and Diagnostics** — Run `localtree init` to generate settings. Use `localtree doctor` to
  find missing tools, fixed ports, and conflicting environment variables.
- **Session Management** — Find running worktrees and their URLs with `localtree list`. Clean up
  stale sessions with `localtree prune`.
- **Agent Skills** — Run `localtree skills` to discover offline guides for the installed version.
- **TypeScript API** — Start and stop sessions from your own tools with `localtree` or
  `localtree/effect`.

### Contributors

[@gerardbalaoro](https://github.com/gerardbalaoro)
