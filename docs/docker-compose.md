# Docker Compose

Enable managed Compose with `"compose": {}`. To select custom files and profiles, set `files` and
`profiles` in your configuration. In this `package.json` example, `"web": "."` runs the `dev` script
at the worktree root.

```json
{
  "localtree": {
    "name": "myapp",
    "compose": { "files": ["compose.dev.yaml"], "profiles": ["web"] },
    "services": { "web": "." }
  }
}
```

Omit `services` and `run` when all applications run in containers. The session stays active until
stopped.

Localtree runs `portless compose up -d --wait --wait-timeout 120` for an isolated project named
`containers-<name>-<checkout-hash>`. Each checkout uses the configured name and one hash of its
path. For example, the linked workspace `studio-0bc70680` uses `containers-studio-0bc70680`.

Portless chooses HTTP host ports and publishes service URLs. Configure service routing through
[Portless Compose labels](https://portless.sh/commands#docker-compose). Use the printed URLs.
Container URLs have a separate namespace from host applications.

Compose waits for services to be running, or healthy when they declare health checks. Run
`localtree status` to see the worktree’s Compose project and registered URLs. From the project root,
run `localtree exec docker compose ps` to check service health. For the example above, use
`localtree exec docker compose -f compose.dev.yaml --profile web ps`.

## Database Connections

Containers connect through Compose service names and container ports. Host applications can use the
published address of a Compose service in project or service `env`. This example uses
`localtree.json`.

```json
{
  "name": "studio",
  "compose": {},
  "services": {
    "api": {
      "path": "apps/api",
      "env": {
        "PGHOST": "${postgres.host}",
        "PGPORT": "${postgres.port}",
        "REDIS_URL": "redis://${cache.host}:${cache.port}"
      }
    }
  }
}
```

Declare one TCP port for each referenced service under `ports` or, when no TCP port is published,
under `expose`. These services cannot use host networking. Use `localtree doctor [profile]` to check
these requirements.

For referenced services, Localtree replaces the binding in its private Compose snapshot with an
ephemeral port on `127.0.0.1`. A fixed mapping such as `5432:5432` in your original file stays
unchanged. Unreferenced fixed bindings can still conflict across worktrees.

`localtree status` shows the resolved addresses. Project-level variables are also available to
`localtree exec`. Keep credentials in your existing secret store.

## Cleanup

Stopping the session stops host processes, runs the shutdown hook, and calls
`portless compose down`. Named volumes are retained. Failed teardown keeps its recovery record for
`localtree stop` to retry.

### Resetting a database

**`localtree stop --volumes` deletes data.** Use it instead of a normal stop when you want to reset
the running worktree’s Compose volumes. Profiles in that worktree share the same volumes. Compose
also removes anonymous volumes attached to the containers. External volumes remain intact. Localtree
refuses custom names that could refer to a shared volume, checks Docker’s Compose ownership labels,
and rejects `--all` with `--volumes`.

The command needs the session’s saved Compose snapshot. If cleanup fails, repeat the flag to request
deletion again. A plain `localtree stop`, automatic recovery and `prune` retain remaining volumes. A
completed stop removes the snapshot.

### Saved Compose configuration

Before startup, Localtree saves the resolved Compose configuration in the
[session state directory](sessions.md#session-state). Cleanup uses that snapshot, the original
project name, and the saved environment even if project configuration changes. The snapshot is
removed after successful cleanup. Do not manage the generated project independently with another
`compose up` command.
