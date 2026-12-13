# Sessions and Recovery

Each worktree runs one session, including its selected profile. Check `localtree status` before
switching profiles. Stop the current session or use another worktree. Profiles in the same worktree
share named Compose volumes.

`localtree start [profile]` stays attached. When any managed application or worker exits, the
session stops its siblings and returns the first exit code. Compose-only sessions stay attached
until stopped.

## Background Sessions

`localtree start [profile] --detach` waits for the same startup checks as a foreground start, then
prints the session details and returns. Services without a readiness check can still be starting.
Use `localtree status` to check the session and `localtree stop` to shut it down. For detailed
startup diagnostics, run `localtree start --verbose` in the foreground.

`localtree logs` prints a snapshot of recent output grouped by host service. Use
`localtree logs web` for a single service or `localtree logs main` for a standalone top-level
command. For container logs, run `localtree exec docker compose logs` from the project root,
including the same file and profile options as your project.

Only detached sessions save host application logs. Localtree keeps up to 1 MiB per service in the
worktree’s [session state directory](#session-state). Logs can contain sensitive application output.
They remain available after stop until the next start in that worktree.

## Public Sessions

Run `localtree start --expose` or `localtree start preview --expose` to share the selected profile’s
HTTP apps through [OpenTunnel](https://github.com/anomalyco/opentunnel). Localtree includes the
OpenTunnel client. Anyone with a public URL can reach the app, so check your apps for private data
and development tools before sharing.

Localtree shares the single root app or every HTTP app in `services`, including non-primary apps.
Workers with `proxy: false` and Compose containers stay local. If you rely on workspace discovery or
a standalone `run` command, [declare your apps](configuration.md#services) before using `--expose`.
Localtree requires at least one managed HTTP app. On macOS and Linux, Localtree uses `lsof` to
verify which app owns each port. Install it if it is missing.

Each session gets new public URLs. In the [web and API example](../README.md#web-and-api),
`${api.url}` and `${web.url}` resolve to public URLs for both builds and running apps. This also
affects server-to-server requests. `--expose` adds no environment variables. Choose which URLs each
app receives in [project or service `env`](configuration.md#environment-and-startup).

OpenTunnel stores its certificate and credentials in a separate profile for each worktree. Localtree
reuses this identity across sessions. The tunnel starts forwarding once startup checks pass and all
HTTP apps listen on their assigned ports. Builds and readiness checks must work before public URLs
are reachable. Use `localtree start --expose --detach` to keep sharing in the background.

Use `localtree status` or `localtree list` to find local and public URLs. Stop the session to close
the tunnel. Omit `--expose` on the next start to use local URLs again.

### Vite Hostnames

If Vite rejects the public hostname, pass the web app its own URL. If you run a single root app
without `services`, [declare it as a service](configuration.md#services) first. For a service named
`web`, add `"APP_URL": "${web.url}"` to its `env` in `localtree.json`. You can choose any variable
name.

In `vite.config.ts`, read that variable and allow the exact hostname. Keep any existing entries. If
you set `preview.allowedHosts` separately, add the hostname there too.

```ts
const appUrl = process.env.APP_URL;

export default {
  server: {
    allowedHosts: appUrl ? [new URL(appUrl).hostname] : [],
  },
};
```

## Package Scripts

Use `localtree run api migrate` to run the `migrate` script from the active `api` package. Use the
service key from your configuration, even if its subdomain differs. With one service, run
`localtree run migrate`. With no declared services, this form uses the root package.

The session saves each service’s directory, package manager, and resolved environment at startup.
The CLI checks the package manager declaration and lockfiles in the service directory, then the
worktree root. It defaults to npm. The current package script runs with the active profile’s project
and service variables overlaid on your shell. Restart to apply configuration changes.

Pass script arguments after `--`, as in `localtree run web test -- --watch`. The command returns the
package manager’s exit code. A failed script leaves the session running.

## Other Commands

`localtree exec` runs from your current directory with the saved session environment overlaid on
your shell. Arguments, including `--help`, are forwarded unchanged. On macOS and Linux, use an
explicit shell for commands with operators like `&&`.

```sh
localtree exec sh -c 'echo "$WORKSPACE_NAME" && npm run db:migrate'
```

Application-specific variables assigned inside Portless, including `PORT`, belong to its children.
They are not available through `localtree exec`. Run `localtree status` to see the URLs registered
for this worktree’s host apps and Compose services. If an app is still starting, check again after
it registers its URL. Workers and databases may have no HTTP URL.

## Sessions Across Projects

Run `localtree list` from any directory to see sessions in your user account’s state directory. Each
entry shows the workspace, profile, worktree path, and status. Running sessions also show their
registered application URLs when Portless is available.

- `localtree stop --all` asks every active session to shut down, including sessions in other
  repositories. Use `localtree stop` inside a worktree to target just that session.
- `localtree prune` retries cleanup for sessions marked `stale`. Their owner processes have exited.
  Cleanup can stop leftover processes, run saved shutdown hooks, and tear down Compose resources.
  Active sessions keep running.

Both commands work outside Git. They leave the shared Portless proxy and named volumes intact. If a
session record is unreadable or cleanup fails, the commands continue with other worktrees and exit
with code `1`. Failed cleanup retains its record. Fix the reported problem and retry.

## Cleanup

Press Ctrl+C or run `localtree stop` to stop applications, run shutdown hooks, and tear down Compose
resources. The shared proxy and named volumes remain available. To
[reset a database](docker-compose.md#resetting-a-database), use `localtree stop --volumes` instead.

After a crash or forced termination, run `localtree stop` to finish cleanup. Localtree uses the
saved configuration and skips completed steps. If cleanup fails, fix the reported problem and retry.
A new session can start once recovery succeeds.

Shutdown hooks can run even if bootstrap fails. They have a 30-second limit. Compose teardown has a
120-second limit. If `localtree stop` reports that the session is still shutting down, let it finish
or retry.

## Session State

Localtree stores configured `env` values and the resolved Compose configuration, which may contain
secrets. On macOS and Linux, only the owner can read these files. On Windows, files inherit the
access rules of your user profile.

| Platform | State directory                                                       |
| -------- | --------------------------------------------------------------------- |
| macOS    | `~/Library/Application Support/localtree`                             |
| Linux    | `$XDG_STATE_HOME/localtree`, defaulting to `~/.local/state/localtree` |
| Windows  | `%LOCALAPPDATA%\localtree`                                            |

Set `LOCALTREE_STATE_DIR` to override the location. Use the same directory in every terminal that
manages the session.

## Platform Differences

Hooks and top-level `run` commands use `/bin/sh` on macOS and Linux, and `cmd.exe` on Windows.
Choose syntax that works across your team’s platforms. `localtree exec` runs commands directly. On
Windows, it also finds `.cmd` and `.bat` commands such as `npm`.

On Windows, Localtree uses parent process IDs to find leftover processes after a crash. If a parent
exited before the crash, you may need to end its children in Task Manager.
