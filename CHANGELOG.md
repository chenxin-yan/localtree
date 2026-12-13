# localtree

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
