---
localtree: minor
---

## New Features

### Public URLs With OpenTunnel

Run `localtree start --expose` to share all managed HTTP apps for one session. Anyone with a public
URL can reach the corresponding app. Local URLs remain available, and builds and running apps use
public URLs for service references such as `${api.url}`.
