---
localtree: minor
---

## Improvements

### CLI Argument Parsing

Unknown commands, invalid flags, and missing required arguments now exit with status `2` instead of
`1`. If your scripts check for `1` to catch any failure, check for a nonzero status instead.

Outside `exec` and `run`, words after `--` now count as positional arguments instead of being
ignored. For example, `localtree skills get -- core` prints the core guide.

### Interrupted Commands

`localtree exec` and `localtree run` still forward arguments and return the child’s exit status on
normal completion. If Localtree receives `SIGINT` or `SIGTERM`, it now exits with `130` or `143`,
respectively, even if the child handles the signal and exits with a different status.
