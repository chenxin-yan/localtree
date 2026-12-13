import { Effect } from "effect";

import type { UI } from "@localtree/support/ui";

import Metadata from "../../../package.json" with { type: "json" };

const Guides = [
  {
    name: "core",
    description: "Run apps and find their URLs.",
    content: `1. Run \`localtree status\` in the Git worktree. Reuse a running session with the requested profile.
2. If idle, run \`localtree start\` in a separate terminal. Use \`localtree start <profile>\` for a named profile. Keep the process running, or use \`localtree start --detach\` to return after startup and \`localtree logs [service]\` for recent host output.
3. Use \`localtree status\` to find URLs. Check the project’s HTTP endpoints and worker startup signals. A registered route alone does not prove readiness.
4. Run existing scripts with \`localtree run api migrate\` or \`localtree run web test\`. With one service, use \`localtree run migrate\`. Pass arguments after \`--\`.
5. For arbitrary commands, run \`localtree exec <command...>\` in the desired directory with the project environment.
6. After verification, stop sessions you started unless asked to leave them running. Press Ctrl+C in the owning terminal or run \`localtree stop\` in the same worktree. Leave reused sessions running.

Use \`localtree start --expose\` only when the user wants public access to every managed HTTP app.
Anyone with a public URL can reach the app. Check \`localtree skills get services\` for URL mappings.
Run \`localtree list\` from any directory to find sessions across projects.
If startup fails or cleanup is pending, run \`localtree skills get recovery\`.`,
  },
  {
    name: "setup",
    description: "Configure this worktree.",
    content: `1. Check global and project versions of Localtree and Portless. A project install can shadow a global one.
   For project installs, use the package runner throughout, including in documentation. For example, check \`pnpm exec localtree --version\` and \`pnpm exec portless --version\`. HTTP and Compose need Portless 0.18.1+.
2. Read the existing development scripts, package manifests, Compose files, and environment schemas such as \`.env.schema\`. Identify emulators, workers, migrations, seed steps, readiness checks, and cleanup. Preserve scripts and loaders. Keep secrets private.
3. Check for \`localtree.json\`, \`localtree.config.*\`, and the \`localtree\` field in \`package.json\`. If none exist, run \`localtree init --json\`.
   Compare its suggestions with the current workflow. It can miss secondary scripts in the same package and variables outside \`.env.example\`. Only use \`localtree init --yes\` if the proposal fits.
4. For manual setup of one app with a \`dev\` script, \`"localtree": { "name": "myapp" }\` in \`package.json\` is enough. For a custom HTTP command, set \`"services": { "web": { "run": "node server.js" } }\`.
   Read \`localtree skills get config\` for startup order, \`localtree skills get services\` for multiple apps, environment variable precedence, and loaders, and \`localtree skills get compose\` for containers.
5. Resolve \`localtree doctor\` failures, then follow \`localtree skills get core\` to verify the project. Report URLs, session state, and any remaining gaps.`,
  },
  {
    name: "config",
    description: "Settings and startup order.",
    content: `Use \`localtree.json\` at the worktree root. If absent, Localtree checks \`localtree.config.*\`. File settings override the \`localtree\` field in \`package.json\`.

- \`name\` is required. Use up to 43 lowercase letters, digits, or single hyphens. Start with a letter and end with a letter or digit.
- \`services\` maps a service key to a directory or an object. Each \`path\` defaults to the root. The optional \`build\` and \`run\` commands execute there. By default, \`run\` uses the package’s \`dev\` script.
- Set \`primary: true\` on one HTTP service for the root hostname, or choose a \`subdomain\`. Omit both for a worker with \`proxy: false\`. Custom servers must listen on \`PORT\`.
- Without \`services\`, a top-level \`run\` executes a shell command. A top-level \`build\` makes the root app a managed HTTP service.
- \`env\` maps names to strings. Set application variables explicitly. See \`localtree skills get services\` for precedence. Reference an HTTP service by key with \`\${api.url}\` and containers with \`\${postgres.host}\` and \`\${postgres.port}\`.
- Localtree sets \`WORKSPACE_NAME\`, \`COMPOSE_PROJECT_NAME\`, and \`PORTLESS_PREFIX\` automatically for worktree isolation. You cannot override them.
- \`compose: {}\` enables Docker Compose. Use \`compose.files\` and \`compose.profiles\` for lists of files and Docker profiles.
- \`profiles\` maps names to overrides. Services, environment variables, and hooks merge by key. Compose settings replace the base settings. Use \`false\` to disable a service or Compose.

## Startup and cleanup

1. Apply the selected profile, start the proxy for managed HTTP apps, and resolve their URLs. With \`--expose\`, URL references use public URLs.
2. Run \`hooks.bootstrap\` at the worktree root. Variables that reference container bindings are unavailable here.
3. Start Compose, wait for containers to run or pass configured health checks, and resolve host ports.
4. Run \`hooks.prepare\` at the root with resolved project variables, even without Compose. Use it for repeatable migrations. Verify the project’s seed policy before automating seeds.
5. Run builds in service order. Launch independent services together.
6. Wait for \`dependsOn\` service keys before launching dependents. Without \`ready\`, a spawned process counts as ready. Use \`"ready": { "http": "/health" }\` for a GET returning 2xx or \`"ready": { "log": "worker.started" }\` for a substring on stdout or stderr. Set \`timeoutMs\` inside \`ready\` to override 30 seconds. A timeout rolls back startup. Public URLs become reachable only after readiness checks pass.
7. On stop, end host processes, run \`hooks.shutdown\` at the root, then bring down Compose. Hooks should tolerate retries.`,
  },
  {
    name: "services",
    description: "Wire apps and run profiles.",
    content: `Declare services in \`localtree.json\` or the \`localtree\` field in \`package.json\`.
Check which variable names the apps read and map them explicitly in \`env\`.
Here, only \`web\` gets \`VITE_API_URL\` from Localtree because its configuration requests it.

\`\`\`json
{
  "name": "studio",
  "services": {
    "web": { "path": "apps/web", "primary": true, "dependsOn": ["auth"], "env": { "VITE_API_URL": "\${api.url}" } },
    "auth": { "path": "apps/web", "run": "pnpm emulate", "subdomain": "login", "ready": { "http": "/health" } },
    "api": "apps/api"
  },
  "profiles": {
    "preview": { "services": { "web": { "build": "pnpm build", "run": "pnpm preview" } } }
  }
}
\`\`\`

- Both \`web\` and \`auth\` run in \`apps/web\`. The first uses the package’s \`dev\` script and the second starts the emulator. Portless wraps HTTP commands automatically.
- A single HTTP service gets the root hostname by default. With several, mark one \`primary\` or use subdomains for all.
- Set \`proxy: false\` for workers. Reference HTTP URLs by service key, even with a custom subdomain.
- \`--expose\` resolves service URL references to public URLs and adds no environment variables. For Vite, map the app’s own URL (e.g. \`"APP_URL": "\${web.url}"\`) and allow its exact hostname in \`server.allowedHosts\` and any separate \`preview.allowedHosts\`.
- Profiles inherit settings. Use \`false\` to disable a service or Compose. Replace references to disabled services.
- Run \`localtree doctor <profile>\` and \`localtree start <profile>\`. Omit the profile for base settings.
- Run \`localtree run <service> <script>\` to use the service’s directory, package manager, URLs, and Compose bindings. Use the service key even if the subdomain differs.
- Check \`localtree status\` and verify the actual responses. Use another worktree to run a second profile.

## Environment Variable Precedence

For builds and running apps, check these sources from highest to lowest priority.

1. Service \`env\`
2. Project \`env\`
3. Shell or system variables inherited by Localtree
4. Values from \`.env\` files when the loader keeps inherited values

Profiles override base values within each scope. A base service value still wins over a profile’s project value.
Localtree does not load application \`.env\` files. Portless sets \`PORT\` and \`PORTLESS_URL\` when it starts an HTTP server.

## Environment loaders

Keep the project’s scripts, schemas, and secrets in place. Set worktree-specific values in Localtree. For example, \`varlock run -- vite\` receives \`VITE_API_URL\` as if the shell had exported it. Copying defaults like \`AWS_PROFILE\` into Localtree can hide a developer’s \`.env\` override.

- Builds, services, and \`localtree run\` receive project and service \`env\`. \`localtree exec\` receives project \`env\` in the current directory.
- With a managed HTTPS app and Portless 0.19+, Localtree supplies the proxy CA via \`NODE_EXTRA_CA_CERTS\` to builds, workers, hooks, \`run\`, and \`exec\` unless already set.
- Loaders run inside each command. A test or migration cannot inherit values loaded privately by the dev server.
- Varlock and dotenv normally keep inherited values. Check for flags like \`dotenvx run --overload\` or inline assignments that might replace worktree URLs or ports. Keep Vite’s assigned port intact.`,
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
Use \`localtree stop\` for teardown. Named volumes are retained. Only when explicitly asked to delete data, use \`localtree stop --volumes\` on the active worktree. This affects all its profiles.`,
  },
  {
    name: "recovery",
    description: "Recover a failed session.",
    content: `Run \`localtree doctor\` in the affected worktree. Check \`localtree status\` for session details.

- If a session is starting or running, inspect its terminal or use \`localtree logs [service]\` for detached host services. Reuse it when possible.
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
