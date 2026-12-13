import { Packages } from "@localtree/core/packages";
import type { Session } from "@localtree/core/session/schema";
import { sessionEnvironment } from "@localtree/core/workspace/env";

export async function packageScript(session: Session, target: Array<string>, args: Array<string>) {
  const packages = session.packages;
  if (!packages && session.services) {
    throw new Error("Restart this session with the current CLI before running service scripts.");
  }
  const names = Object.keys(packages ?? {});
  const explicit = target.length === 2;
  const key = explicit ? target[0] : names[0];
  const script = target.at(-1);
  if (!script || script.startsWith("-") || target.length > 2) {
    throw new Error("Usage: localtree run [service] <script> [-- <args...>]");
  }
  if (!explicit && names.length > 1) {
    throw new Error(
      `Choose a service (${names.join(", ")}). Run \`localtree run <service> ${script}\`.`,
    );
  }
  const service = packages && key && Object.hasOwn(packages, key) ? packages[key] : undefined;
  if (explicit && !service) {
    throw new Error(`Unknown service "${key}". Active services: ${names.join(", ") || "none"}.`);
  }

  const cwd = service?.cwd ?? session.root;
  const pkg = await Packages.manifest(cwd);
  if (!pkg?.scripts || !Object.hasOwn(pkg.scripts, script)) {
    throw new Error(
      `No "${script}" script in ${cwd}/package.json. Use \`localtree exec\` for arbitrary commands.`,
    );
  }
  const manager = service?.manager ?? Packages.manager(cwd, session.root, pkg.packageManager);
  const command = [manager, "run", script];
  if (manager === "npm" && args.length) {
    command.push("--");
  }
  command.push(...args);
  const env = Packages.localEnvironment(
    { ...sessionEnvironment(session), ...service?.env },
    cwd,
    session.root,
  );
  return { cwd, command, env };
}
