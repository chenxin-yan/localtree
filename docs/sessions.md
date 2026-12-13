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

Normal exit, Ctrl+C, and `localtree stop` stop managed application processes, run shutdown hooks,
and tear down managed Compose resources. The shared Portless proxy and Compose named volumes remain
available.

Recovery verifies process creation identity before signaling a process tree. Failed cleanup retains
its state, and another start waits for successful recovery. `stop`, `status`, `run`, and `exec` do
not reload project configuration. After a crash or forced termination, run `localtree stop` to
finish cleanup.

Bootstrap failures attempt shutdown. Compose failures attempt teardown if startup was armed.
Completed cleanup steps are recorded so retries do not repeat successful hooks. Shutdown hooks have
a 30-second limit. Compose teardown has a 120-second limit. If `localtree stop` reports that the
session is still shutting down, let it finish or retry.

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
