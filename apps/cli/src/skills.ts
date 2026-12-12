import { Effect } from "effect";

import type { UI } from "@localtree/support/ui";

import Metadata from "../../../package.json" with { type: "json" };

const Guides = [
  {
    name: "core",
    description: "Run apps and find their URLs.",
    content: `1. Run \`localtree status\` in the Git worktree. Reuse a running session with the requested profile.
2. If idle, run \`localtree start\` in a separate terminal. Use \`localtree start <profile>\` for a named profile. Keep the process running.
3. Run \`localtree status\` to find this worktree’s application URLs. Verify the app responds before sharing its URL.
4. Run existing scripts with \`localtree run api migrate\` or \`localtree run web test\`. With one service, use \`localtree run migrate\`. Pass arguments after \`--\`.
5. For arbitrary commands, run \`localtree exec <command...>\` in the desired directory with the project environment.
6. Stop only sessions you started. Press Ctrl+C in the owning terminal or run \`localtree stop\` in the same worktree.

Run \`localtree list\` from any directory to find sessions across projects.
If startup fails or cleanup is pending, run \`localtree skills get recovery\`.`,
  },
  {
    name: "setup",
    description: "Configure this worktree.",
    content: `1. Check the worktree root for \`localtree.json\`, \`package.json\`, and Compose files.
   If \`localtree.json\` is absent, check for \`localtree.config.*\`. The config file takes precedence over \`package.json\`.
2. If the project has no Localtree settings, run \`localtree init --json\`. Review the proposal and save it with \`localtree init --yes\` if it fits.
   For manual setup, set a short lowercase project name starting with a letter. For example, add
   \`"localtree": { "name": "myapp" }\` to \`package.json\`. Replace \`myapp\` with the project name.
3. For one app with a \`dev\` script, the name is enough. Portless assigns the app a URL.
   For a custom HTTP command, add \`"services": { "web": { "run": "node server.js" } }\`.
   Make sure the server listens on \`PORT\`.
   For multiple apps or profiles, read \`localtree skills get services\`.
   For containers, run \`localtree skills get compose\` before starting the session.
4. Run \`localtree doctor\` and resolve any failed checks.
5. Follow \`localtree skills get core\` to start and verify the project.`,
  },
  {
    name: "services",
    description: "Wire apps and run profiles.",
    content: `Declare services in \`localtree.json\` or the \`localtree\` field in \`package.json\`.
Adapt this example to the project’s scripts and variable names.

\`\`\`json
{
  "name": "studio",
  "services": {
    "web": { "path": "apps/web", "primary": true, "env": { "VITE_API_URL": "\${api.url}" } },
    "api": "apps/api"
  },
  "profiles": {
    "preview": { "services": { "web": { "build": "pnpm build", "run": "pnpm preview" } } }
  }
}
\`\`\`

- A path uses the package’s \`dev\` script. Portless wraps HTTP commands automatically.
- A single HTTP service gets the root hostname by default. With several, mark one \`primary\` or use subdomains for all.
- Set \`proxy: false\` for workers. Reference HTTP URLs by service key, even with a custom subdomain.
- Service \`env\` applies during build and run. Put variables needed by \`localtree exec\` in project \`env\`.
- Profiles inherit settings. Use \`false\` to disable a service or Compose. Replace references to disabled services.
- Run \`localtree doctor <profile>\` and \`localtree start <profile>\`. Omit the profile for base settings.
- Run \`localtree run <service> <script>\` to use the service’s directory, package manager, URLs, and Compose bindings. Use the service key even if the subdomain differs.
- Keep Varlock, dotenvx, Node \`--env-file\`, or Bun in each script that needs it. Avoid \`dotenvx run --overload\` and fixed ports. Let wrapped Vite commands forward the assigned port.
- Check \`localtree status\` and verify the actual responses. Use another worktree to run a second profile.`,
  },
  {
    name: "compose",
    description: "Set up Docker Compose.",
    content: `Check that Docker is running and \`docker compose version\` succeeds.

- For containers only, add \`"compose": {}\` inside the Localtree configuration. Omit \`services\` and \`run\`.
- For host apps, use \`services\`. Run \`localtree skills get services\` for examples.
- In project or service \`env\`, use \`\${postgres.host}\` and \`\${postgres.port}\` for a database named \`postgres\`. Declare one TCP port in \`ports\` or \`expose\`.
- For a custom Compose file, use \`"compose": { "files": ["compose.dev.yaml"] }\`.

Start with \`localtree start\`. From the worktree root, inspect services with \`localtree exec docker compose ps\`.
For a custom file, use \`localtree exec docker compose -f compose.dev.yaml ps\`.
Use the printed URLs. Fixed host port bindings can conflict across worktrees.
Use \`localtree stop\` for teardown. Named volumes are retained.`,
  },
  {
    name: "recovery",
    description: "Recover a failed session.",
    content: `Run \`localtree doctor\` in the affected worktree. Check \`localtree status\` for session details.

- If a session is starting or running, inspect its terminal. Reuse it when possible.
- If the owner crashed or cleanup is unfinished, run \`localtree stop\` to retry cleanup.
  Fix any reported shutdown hook or Docker failure, then retry the same command.
- If no session exists, check the startup error and run \`localtree skills get setup\`.
- For a bad gateway, run \`localtree doctor [profile]\` and check whether the server honors \`PORT\`. Remove conflicting assignments. Share variable names only and keep secret values private.

Use \`localtree list\` to check other worktrees. Only use global cleanup when the user requests it.
\`localtree stop --all\` stops active sessions across projects. \`localtree prune\` retries cleanup for stale sessions, including saved shutdown hooks.

Confirm with \`localtree status\` that cleanup finished before restarting.
Keep the recovery state intact. It records which processes and containers belong to the worktree.`,
  },
];

const Version = `v${Metadata.version}`;

export function list(ui: UI) {
  return Effect.sync(() => {
    ui.panel(
      `${ui.label("localtree")} ${Version}`,
      Object.fromEntries(Guides.map(({ name, description }) => [name, description])),
    );
    ui.info("Use `localtree skills get <name>`.");
    ui.end("Try `localtree skills get core`.", "hint");
  });
}

export function get(names: ReadonlyArray<string>) {
  return Effect.forEach(names, (name) => {
    const guide = Guides.find((entry) => entry.name === name);
    if (!guide) {
      return Effect.fail(
        new Error(`Unknown skill "${name}". Run localtree skills to list available guides.`),
      );
    }
    return Effect.succeed(`# localtree ${Version} — ${guide.name}\n\n${guide.content}`);
  }).pipe(Effect.map((guides) => guides.join("\n\n")));
}
