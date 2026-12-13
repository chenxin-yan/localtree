---
localtree: minor
---

## New Features

### Background sessions and host logs

Use `localtree start --detach` to return after startup. Read recent output from detached host
services with `localtree logs` or `localtree logs web`. Output is kept until the next start.

### Reset Compose volumes

Use `localtree stop --volumes` to delete this worktree’s managed Compose volume data during
teardown. Normal stops and automatic cleanup still preserve named volumes.
