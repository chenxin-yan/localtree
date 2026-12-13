---
localtree: patch
---

## Bug Fixes

### HTTPS in workers and scripts

For managed HTTPS apps with Portless 0.19+, Localtree supplies the proxy CA to Node.js builds,
workers, hooks, and commands run with `localtree run` or `localtree exec`. Explicit certificate
settings still take precedence. Managed apps use the Portless installation checked at startup.

## Improvements

### Environment diagnostics

`localtree doctor` explains when session settings can shadow developer defaults and detects dotenv
options that can overwrite worktree settings.

## Documentation

### Setup with existing scripts

Use `localtree skills get config` for configuration and startup order. The setup and services guides
cover secondary scripts, existing environment loaders, and verification.
