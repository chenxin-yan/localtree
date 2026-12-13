# TypeScript API

Run `npm install localtree` in your project. For HTTP routing or Docker Compose, also
[install Portless](../README.md#installation).

Use `new Localtree()` for an independent builder. Pass a worktree path to select a different
directory. The named export `localtree` uses the working directory at import time.

## Start and Stop a Session

```ts
import { Localtree } from "localtree";

const project = new Localtree("/projects/myapp")
  .name("myapp")
  .compose({ files: ["compose.dev.yaml"] })
  .env({ LOG_LEVEL: "debug" });

const session = await project.start();
try {
  const result = await session.exec(["docker", "compose", "-f", "compose.dev.yaml", "ps"]);
  console.log(result.stdout);
} finally {
  await session.stop();
}
```

`start()` returns a handle after Compose health checks and configured
[readiness checks](configuration.md#preparing-a-database-and-waiting-for-services) pass. Services
without a check may still be starting.

Use `start(command)` to override the top-level `run` for one session. With `services`, set each
command on its service and call `start()`.

Pass `{ expose: true }` to [share every managed HTTP app publicly](sessions.md#public-sessions) for
one session. Anyone with a public URL can reach the corresponding app. Use
`project.start({ expose: true })`, `project.run({ expose: true }, callback)`, or
`project.withSession(use, { expose: true })` with Effect.

| Handle member | Behavior                                                                       |
| ------------- | ------------------------------------------------------------------------------ |
| `profile`     | Selected profile name or `undefined` for the base configuration.               |
| `workspace`   | Worktree paths, project name, and workspace name.                              |
| `env`         | Resolved project variables and generated workspace variables.                  |
| `publicUrls`  | Public URLs by service key, or `undefined` for a local session.                |
| `exec(argv)`  | Run a command from the worktree root and capture its output.                   |
| `exited`      | Promise that resolves to `{ code }` after cleanup or rejects if cleanup fails. |
| `stop()`      | Request shutdown once and return the same promise as `exited`.                 |

`exec` returns `{ code, stdout, stderr }` even for nonzero exit codes. The promise rejects if
execution fails or combined output exceeds 1 MiB. Localtree stops any outstanding `exec` commands
before teardown.

## Configuration and Profiles

`name()`, `compose()`, `env()`, `hooks()`, `services()`, `profiles()`, and `extend()` configure
future sessions and return the builder. Localtree applies these overrides after loading the
[worktree configuration](configuration.md). Use `.profile("preview")` to select a named profile.
Call `.profile()` to return to the base settings.

```ts
import { Localtree } from "localtree";

const studio = new Localtree()
  .name("studio")
  .services({
    web: { path: "apps/web", primary: true, env: { VITE_API_URL: "${api.url}" } },
    api: "apps/api",
  })
  .profiles({ preview: { services: { web: { build: "pnpm build", run: "pnpm preview" } } } })
  .profile("preview");

const result = await studio.run((session) => session.exec(["pnpm", "test"]));
```

## Session Lifetime and Errors

`run()` waits for exit and cleanup, then returns `{ code }`. With a callback, it stops the session
when the callback completes and returns the callback’s result. An optional command can precede the
callback. Localtree preserves callback errors. If both the callback and cleanup fail, it throws an
`AggregateError`.

Programmatic sessions run in a child process. You can run `localtree stop` without terminating the
parent application. The child attempts cleanup if the parent disconnects. Forced termination may
require [recovery](sessions.md#cleanup). Localtree suppresses application and hook output for
programmatic sessions.

Check the error’s `name` when a session fails.

| Name                  | Meaning                                                                                    |
| --------------------- | ------------------------------------------------------------------------------------------ |
| `SessionRunningError` | The worktree already has a running or starting session.                                    |
| `ConfigError`         | The configuration is invalid.                                                              |
| `CleanupError`        | An `AggregateError` lists failed cleanup steps in `errors`. Run `localtree stop` to retry. |

Localtree exports the types `Config`, `Extension`, `Profile`, `ServiceDefinition`, `Running`,
`Result`, `StartOptions`, and `ProcessResult`.

## Effect

For `withSession(use, options?)`, install Effect 4.2.1 or later in the 4.x series. Import
`localtree` or `Localtree` from `localtree/effect`. The CLI and Promise API work without installing
Effect.

```sh
npm install localtree effect@^4.2.1
```

Each execution starts a session and waits for cleanup on success, failure, or interruption. The
optional command overrides `run` for that session.

```ts
import { Effect } from "effect";
import { localtree } from "localtree/effect";

const test = localtree.withSession((session) =>
  Effect.tryPromise(() => session.exec(["npm", "test"])),
);

const result = await Effect.runPromise(test);
```
