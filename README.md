<picture>
  <source type="image/svg+xml" srcset="./assets/icon.svg">
  <img src="./assets/icon.png" width="80" height="80" alt="">
</picture>

# Localtree

Run Git worktrees side by side with isolated URLs, ports, and Docker Compose services.

![A coding agent starts two worktrees with Localtree and previews the command palette and dark mode at separate local URLs.](https://github.com/user-attachments/assets/a0a3cfb7-c880-4e88-a9ae-f3377f8718b5)

## Installation

Localtree requires Node.js 24+ and Git 2.31+ on macOS, Linux, or Windows. HTTP routing and Docker
Compose require [Portless](https://portless.sh) 0.18.1+. For containers, install Docker with
Compose.

### For Agents

Paste this into your coding agent.

```md
# Set Up Localtree

1. Check Node.js 24+, Git 2.31+, and both project and global installs of Localtree and Portless. A
   project dependency can shadow a newer global version. Reuse compatible installs and add missing
   tools as dev dependencies. Verify Portless 0.18.1+ for HTTP or Compose.
2. Follow `localtree skills get setup`. Compare the proposal with existing development scripts,
   workers, emulators, environment schemas, migrations, and seed steps. Preserve scripts and
   loaders.
3. Resolve `localtree doctor` failures. Verify apps and workers, then stop sessions you started for
   verification unless asked to leave them running. Report URLs, session state, and blockers.
4. Add **Local Development** to `AGENTS.md` or `CLAUDE.md` with commands to start apps, find URLs,
   and list guides. For project installs, use the project’s runner (e.g. `pnpm exec localtree` or
   `npx localtree`) for every command you run and document.
```

### Manual Installation

| Scope   | Install                                     | Check the Installation |
| ------- | ------------------------------------------- | ---------------------- |
| Project | `npm install --save-dev localtree portless` | `npx localtree --help` |
| Global  | `npm install --global localtree portless`   | `localtree --help`     |

For project installs, prefix the commands below with `npx` or `pnpm exec`. For HTTPS,
[trust the Portless certificate](https://portless.sh).

## Get Started

Run these commands in a Git worktree. Skip `init` if Localtree is already configured.

```sh
localtree init
localtree doctor
localtree start
```

`init` suggests settings for `localtree.json` and asks before saving. For one app with a `dev`
script, adding `"localtree": { "name": "studio" }` to `package.json` is enough.

Open the URL printed by `start`. Press Ctrl+C to stop.

To keep working in the same terminal, use `localtree start --detach`. Read recent output with
`localtree logs` or `localtree logs web`. Run `localtree stop` when you finish.

## Public URLs

Run `localtree start --expose` to share all managed HTTP apps through
[OpenTunnel](https://github.com/anomalyco/opentunnel). Anyone with a public URL can reach that app.
Review which apps you want to share before starting.

Local URLs keep working. In your `env` settings, references like `${api.url}` now resolve to public
URLs. `--expose` adds no environment variables. If your server checks hostnames, allow the public
hostname in its configuration. See the [Vite example](docs/sessions.md#vite-hostnames).

Run `localtree status` to find both sets of URLs. Press Ctrl+C or run `localtree stop` to close the
tunnel. See [Public Sessions](docs/sessions.md#public-sessions) for details.

## Web and API

You choose which environment variables each app receives from Localtree. Use the names your apps
already read. If a name appears in several places, check
[environment variable precedence](docs/configuration.md#environment-variable-precedence).

Here, `localtree.json` passes each app the other’s URL and keeps both `dev` scripts.

```json
{
  "name": "studio",
  "services": {
    "web": {
      "path": "apps/web",
      "primary": true,
      "env": { "VITE_API_URL": "${api.url}" }
    },
    "api": {
      "path": "apps/api",
      "env": { "CORS_ORIGIN": "${web.url}" }
    }
  },
  "profiles": {
    "preview": {
      "services": {
        "web": { "build": "pnpm build", "run": "pnpm preview" }
      }
    }
  }
}
```

| Checkout        | Web                                 | API                                     |
| --------------- | ----------------------------------- | --------------------------------------- |
| Main            | `https://studio.localhost`          | `https://api.studio.localhost`          |
| Linked worktree | `https://studio-0bc70680.localhost` | `https://api.studio-0bc70680.localhost` |

Portless assigns ports automatically for frameworks like Vite. Custom servers must listen on `PORT`.

### Wait for Services

To wait for the API before starting the web app, set `"ready": { "http": "/health" }` on the API and
`"dependsOn": ["api"]` on the web app. Workers can signal readiness with a log message.

For [database migrations](docs/configuration.md#preparing-a-database-and-waiting-for-services), use
`hooks.prepare`. It runs on every start after Compose is ready and before builds.

## Package Scripts

Run these commands in the same worktree while the session is active.

```sh
localtree run api migrate
localtree run web test
localtree run web test -- --watch
```

With one service, use `localtree run migrate`. Localtree runs the script in the service’s directory
with its package manager and the session’s project and service variables.

Keep your [environment loader](docs/configuration.md#environment-runners) and scripts. In the web
example, `varlock run -- vite` receives `VITE_API_URL` as if you exported it in the shell. Varlock
and dotenv normally keep that URL and load other values as usual. Leave defaults that developers can
override in their existing source.

## Profiles

Stop the development session before running `localtree start preview`. The example builds the web
app with the current API URL and keeps the API in development mode.

Each worktree runs one [profile](docs/configuration.md#profiles) at a time. Profiles inherit base
settings and can override commands, services, and environment variables.

## Docker Compose

For a container-only project, use `{ "name": "studio", "compose": {} }` in `localtree.json`.

Here, `"api": "."` runs the worktree root’s `dev` script. The API connects to Postgres in Docker.

```json
{
  "name": "studio",
  "compose": {},
  "services": { "api": "." },
  "env": { "PGHOST": "${postgres.host}", "PGPORT": "${postgres.port}" }
}
```

If `postgres` declares one TCP port, Localtree assigns each worktree a separate loopback port. Your
[Compose files](docs/docker-compose.md) stay unchanged.

## Commands

| Command                              | Description                                                   |
| ------------------------------------ | ------------------------------------------------------------- |
| `localtree init`                     | Suggest settings. Use `--json` to preview or `--yes` to save. |
| `localtree doctor [profile]`         | Check dependencies, configuration, and session health.        |
| `localtree start [profile]`          | Start this worktree’s session.                                |
| `localtree start [profile] --expose` | Share all managed HTTP apps publicly.                         |
| `localtree start [profile] --detach` | Return after startup and leave the session running.           |
| `localtree logs [service]`           | Print recent output from detached host services.              |
| `localtree stop --volumes`           | Stop and delete this worktree’s managed Compose volume data.  |
| `localtree stop`                     | Stop the session or finish cleanup after a crash.             |
| `localtree status`                   | Show this worktree’s session and URLs.                        |
| `localtree list`                     | List sessions and URLs across worktrees.                      |
| `localtree stop --all`               | Stop your sessions across all projects.                       |
| `localtree prune`                    | Retry cleanup for stale sessions only.                        |
| `localtree run [service] <script>`   | Run a package script in the service’s environment.            |
| `localtree exec <command...>`        | Run any command in the session’s environment.                 |
| `localtree skills`                   | List built-in agent guides.                                   |

`list`, `stop --all`, and `prune` work from any directory. Review
[your sessions](docs/sessions.md#sessions-across-projects) with `localtree list` before stopping all
projects.

Use `localtree start --verbose` for full Portless, Compose, build, and shutdown hook output.

`localtree doctor` flags fixed ports and conflicting environment variables without starting
services. It exits with code `1` if a required check fails.

## Agent Skills

The guides ship with the installed CLI and work offline. Add this block to `AGENTS.md` or
`CLAUDE.md`. For a project install, prefix each command with your runner, such as `pnpm exec`.

```md
## Local Development

Run `localtree status` to find the session and URLs. Reuse a matching session. If idle, run
`localtree start --detach`. Use `localtree stop` only for sessions you started.

Run `localtree skills` to list guides for the installed version. Start with
`localtree skills get core` for commands and `localtree skills get config` for settings and startup
order.
```

## Documentation

- [Configuration](docs/configuration.md)
- [Docker Compose](docs/docker-compose.md)
- [Sessions and Recovery](docs/sessions.md)
- [TypeScript API](docs/api.md)

[Contributing](CONTRIBUTING.md) · [MIT License](LICENSE)
