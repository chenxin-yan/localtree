---
localtree: minor
---

## New Features

### Prepare a workspace before builds

Use `hooks.prepare` to run an existing root command after Compose bindings resolve and before
services build. The hook runs on every start, including projects without Compose.

### Wait for applications and workers

Set `ready` to wait for an HTTP response or a log message and `dependsOn` to start services in
order. The CLI and TypeScript API wait for configured checks and clean up after startup failures.
