# Configuration

Run `localtree init` from your Git worktree to review a suggested configuration. It detects packages
with `dev` scripts, root scripts such as `dev:web` and `dev:api`, and standard Compose files. It
looks for familiar variable names in `.env.example` and suggests a preview profile when it finds
`build` and `preview` scripts. Review detected packages, especially workers and libraries.

Use `localtree init --json` to print the suggestion without writing files. Use
`localtree init --yes` to create `localtree.json` without prompting. If the project already has
Localtree settings, edit them directly. `init` refuses to overwrite them.

At the worktree root, `localtree.json` overrides the `localtree` field in `package.json`. If
`localtree.json` is absent, Localtree looks for `localtree.config.*` instead. Localtree applies the
selected profile next and programmatic overrides last.

## Services

```json
{
  "name": "studio",
  "env": { "BASE_URL": "${web.url}" },
  "services": {
    "web": {
      "path": "apps/web",
      "primary": true,
      "env": { "VITE_API_URL": "${backend.url}/v1" }
    },
    "backend": {
      "path": "apps/api",
      "subdomain": "api",
      "env": { "CORS_ORIGIN": "${web.url}" }
    },
    "docs": "apps/docs",
    "jobs": { "path": "apps/api", "run": "pnpm worker", "proxy": false }
  }
}
```

`name` is required. Start with a lowercase letter and use up to 43 lowercase letters, digits, and
single hyphens. End with a letter or digit. Localtree appends a hash of the worktree path to the
name for linked worktrees. Moving a worktree changes its identity.

A string service definition sets `path`. Use an object to set other options.

| Field       | Behavior                                                                  |
| ----------- | ------------------------------------------------------------------------- |
| `path`      | Working directory relative to the worktree root. Defaults to the root.    |
| `build`     | Optional shell command to finish before applications start.               |
| `run`       | Command to run in this directory. Defaults to the package’s `dev` script. |
| `primary`   | Use the worktree’s root hostname. Only one service may be primary.        |
| `subdomain` | Use a custom DNS label in place of the service key.                       |
| `env`       | Override project variables for this service’s build and runtime.          |
| `dependsOn` | Wait for the listed host services before launching this command.          |
| `ready`     | Wait for an HTTP response or a log message before reporting readiness.    |
| `proxy`     | Set to `false` for a background worker without an HTTP route.             |

One HTTP service automatically gets the root hostname unless you set a subdomain or
`primary: false`. With multiple HTTP services, each uses `<service>.<worktree>.localhost` unless
marked primary. Omit `subdomain` on a primary service. Workers receive no Portless hostname or port.

Use ordinary commands such as `pnpm preview`, `npm run dev:api`, or `go run .`. Portless wraps HTTP
services automatically. Builds and services can run executables from the service or project
`node_modules/.bin` directory. A single package can define multiple services with different `run`
commands. Set the same `path` on each service, or omit it for the root package. Custom servers
should listen on the assigned `PORT`. Hardcoded ports can conflict.

## Profiles

Run `localtree doctor preview` to check a profile without building or starting anything. Then run
`localtree start preview`. Omit the profile to use the base configuration.

```json
{
  "name": "studio",
  "services": {
    "web": { "path": "apps/web", "primary": true, "env": { "VITE_API_URL": "${api.url}" } },
    "api": "apps/api"
  },
  "profiles": {
    "preview": {
      "services": {
        "web": { "build": "pnpm build", "run": "pnpm preview" }
      }
    },
    "prod": {
      "env": { "NODE_ENV": "production" },
      "services": {
        "web": { "build": "pnpm build", "run": "pnpm preview" },
        "api": { "build": "pnpm build", "run": "pnpm start" }
      }
    },
    "staging": {
      "services": {
        "web": { "env": { "VITE_API_URL": "https://api.staging.example.com" } },
        "api": false
      }
    }
  }
}
```

Choose your own names. A profile changes only the settings you specify. Services merge by key,
including their environment maps. Project `env` and `hooks` merge by key. Compose settings replace
the base Compose settings. Use `compose: false` to skip Docker or set a service to `false` to omit
it. Replace references to any service you disable.

The `prod` example runs locally and uses Vite’s preview server. Check that your production-mode
scripts and environment files point to the intended databases and external services. Profiles share
the worktree’s URLs, build directories, and named volumes. Use separate worktrees to run two
profiles concurrently.

### Single-App Preview

```json
{
  "name": "studio",
  "profiles": {
    "preview": { "build": "pnpm build", "run": "pnpm preview" }
  }
}
```

With only `name` configured, Localtree runs the project’s `dev` script. At workspace roots, it
delegates discovery to Portless. To honor a custom Portless `script` setting, set
`"run": "portless"` at the top level. With `compose` alone, only containers start.

A top-level `build` makes the root app a managed HTTP service. A standalone top-level `run` remains
a shell command, useful for existing orchestrators or custom workers. For multiple apps, set `build`
and `run` on the relevant services.

## Environment and Startup

You choose which application variables Localtree sets. Map the names your apps read to values in
project or service `env`. For example, the [web service above](#services) gets `VITE_API_URL`
because its `env` defines it. Declaring the backend alone creates no such variable. Review any
mappings suggested by `localtree init` before saving them.

Use `${backend.url}` to reference an HTTP service by its key, even if it has a custom subdomain. Use
`${postgres.host}` and `${postgres.port}` for [Compose bindings](docker-compose.md). Other strings
such as `$HOME` stay literal.

### Environment Variable Precedence

When several sources define the same application variable, the first applicable row wins for builds
and running apps. This order assumes your [environment loader](#environment-runners) keeps inherited
values.

| Priority    | Source                                             | Example `LOG_LEVEL`             |
| ----------- | -------------------------------------------------- | ------------------------------- |
| 1 (highest) | Service `env`                                      | `debug` for `web`               |
| 2           | Project `env`                                      | `info` in the `preview` profile |
| 3           | Shell or system environment inherited by Localtree | `warn`                          |
| 4           | `.env` file loaded by your script or framework     | `error`                         |

The selected profile overrides base values within each scope. In this example,
`localtree start preview` gives `web` its base service value of `debug`. Other services inherit
`info` unless they define their own `LOG_LEVEL`.

Localtree neither loads nor edits your app’s `.env` files. Your loader decides which files to read
and in what order.

Project variables are available to `localtree exec` and shutdown hooks. Use
[`localtree run`](sessions.md#package-scripts) for scripts that also need service variables.

### Reserved and Runtime Variables

Portless sets its own runtime variables, including `PORT` and `PORTLESS_URL`, when it launches an
HTTP server. To pass a URL to both a build and a server, define it in `env` using a service
reference such as `${web.url}`.

Localtree reserves three variables for worktree isolation. You cannot override them.

- `WORKSPACE_NAME` identifies the current worktree.
- `PORTLESS_PREFIX` gives custom Portless commands the worktree name.
- `COMPOSE_PROJECT_NAME` is `containers-<name>-<checkout-hash>`.

Set shared Portless options such as TLS, TLDs, and proxy ports at project level. Leave Portless
worktree hostname templates unset.

### Startup Order

1. Resolve the profile and HTTP URLs. With [`--expose`](sessions.md#public-sessions), service URL
   references use public URLs. Run `hooks.bootstrap` at the worktree root.
2. Start Compose and wait for its services. Resolve container ports. Variables that need those ports
   become available after this step.
3. Run `hooks.prepare` at the root with the resolved project variables, even without Compose.
4. Run configured builds in service order with the resolved environment.
5. Start independent apps and workers together. Wait for each dependency before starting its
   dependents. Run readiness checks against local services.
6. With `--expose`, connect the tunnel. The session is now available to `run` and `exec`.

Use `hooks.shutdown` for cleanup after applications stop and before Compose teardown. Hooks should
tolerate retries.

### Preparing a Database and Waiting for Services

Use an existing root script in `hooks.prepare` for work that needs the database before apps start.
It runs on every start. Choose a script that is safe to repeat. Give the database a Compose health
check so the script can connect as soon as Compose finishes.

```json
{
  "name": "studio",
  "compose": {},
  "env": { "PGHOST": "${postgres.host}", "PGPORT": "${postgres.port}", "APP_URL": "${web.url}" },
  "hooks": { "prepare": "pnpm db:migrate" },
  "services": {
    "web": { "path": "apps/web", "ready": { "http": "/sign-in" } },
    "worker": {
      "path": "apps/worker",
      "proxy": false,
      "dependsOn": ["web"],
      "ready": { "log": "worker.started", "timeoutMs": 60000 }
    }
  }
}
```

- `ready.http` takes a path on the service’s own Portless URL. Localtree retries GET until it
  receives a 2xx response. Choose an endpoint that succeeds without authentication or redirects.
- `ready.log` matches a literal substring on stdout or stderr. Choose a message the service emits
  once it can accept work.
- Specify one check per service. The default timeout is 30 seconds from launch. Without a check, a
  service counts as ready when its process starts. Checks run during startup only.
- `dependsOn` lists service keys in the active profile. Dependencies only order host launches. A URL
  reference alone does not create a dependency. `doctor` rejects cycles and missing services.
- A failed prepare hook, an early exit during readiness checks, or a timeout fails startup and
  triggers cleanup. Run `localtree start --verbose` to inspect startup output.

## Environment Runners

Keep your existing scripts, environment files, and secrets provider. Localtree passes variables to
your scripts as if you had exported them in the shell. Your loader decides how to combine them with
values from files.

For example, set `"env": { "VITE_API_URL": "${api.url}" }` on `web` and keep the package scripts
unchanged.

```json
{
  "scripts": {
    "dev": "varlock run -- vite",
    "build": "varlock run -- vite build",
    "test": "varlock run -- vitest",
    "preview": "dotenvx run -- vite preview"
  }
}
```

[Varlock](https://varlock.dev/guides/environments/#process-overrides) and
[dotenv](https://github.com/motdotla/dotenv#override) normally keep inherited values. If `.env`
defines both `VITE_API_URL` and `AWS_PROFILE`, the worktree URL wins and the developer’s profile
still loads. Copying `AWS_PROFILE` into Localtree would override that preference. Keep defaults in
the source your loader already uses. If your loader replaces inherited values, check which keys
overlap. For example, `dotenvx run --overload` can replace a worktree URL with a fixed one.

| Command                    | Working directory     | Variables from Localtree                    |
| -------------------------- | --------------------- | ------------------------------------------- |
| `hooks.bootstrap`          | Worktree root         | Project settings without Compose bindings   |
| `hooks.prepare`            | Worktree root         | Project settings including Compose bindings |
| Service build or start     | Service directory     | Project and service settings                |
| `localtree run web test`   | Web service directory | Project and web settings                    |
| `localtree exec <command>` | Current directory     | Project settings                            |

Restart the session after changing Localtree settings. Localtree saves the resolved project and
service variables at startup.

Values loaded inside a command stay with that process and its children. In this example,
`localtree run web test` runs Varlock again. To load the same files for a standalone script, run
`localtree exec varlock run -- node check.js` from the web package directory.

For a managed HTTPS app with Portless 0.19+, Localtree gets the proxy CA from `portless env --json`
and supplies `NODE_EXTRA_CA_CERTS` to Node.js builds, workers, hooks, `run`, and `exec`. Explicit CA
settings take precedence. Portless 0.18.x lacks this command. Use the same package runner for
`doctor` and `start`. Managed HTTP services use the Portless installation selected at startup even
when a package has its own copy.

Use a single command that forwards arguments to `vite` or `vite preview`. Localtree passes the
assigned port through wrappers such as `varlock run --`, `dotenvx run --`, and `cross-env`. For
shell pipelines or custom launchers, configure the server to read `PORT` and use strict port
binding.

Run `localtree doctor preview` to check the selected profile. It reports conflicting variable names
without printing their values. It checks common environment files and literal file paths within the
worktree. It cannot evaluate dynamic file names, nested scripts, or external secrets.
