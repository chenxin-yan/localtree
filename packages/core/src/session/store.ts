import { randomUUID } from "node:crypto";
import { link, lstat, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { setTimeout } from "node:timers/promises";

import { decodeSession, hasCurrentVersion } from "@localtree/core/session/schema";
import type { Session } from "@localtree/core/session/schema";
import type { Workspace } from "@localtree/core/workspace/resolve";
import { Identity } from "@localtree/support/process/identity";
import { errno, toError } from "@localtree/support/utils/error";
import { hash } from "@localtree/support/utils/hash";

/** The platform's per-user state directory. */
function stateHome(env: NodeJS.ProcessEnv): string {
  if (process.platform === "darwin") {
    return path.join(homedir(), "Library", "Application Support");
  }

  if (process.platform === "win32") {
    return env.LOCALAPPDATA ?? path.join(homedir(), "AppData", "Local");
  }

  // An empty XDG variable means unset, per the XDG Base Directory specification.
  const xdg = env.XDG_STATE_HOME;

  return xdg === undefined || xdg === "" ? path.join(homedir(), ".local", "state") : xdg;
}

// Windows refuses to replace a file while another process (a reader, an antivirus scan) has it open.
const ReplaceAttempts = 10;
const ReplaceBackoffMs = 20;

async function replace(from: string, to: string, attempt = 1): Promise<void> {
  try {
    await rename(from, to);
  } catch (error) {
    if (attempt >= ReplaceAttempts || !errno(error, "EPERM", "EACCES", "EBUSY")) {
      throw error;
    }

    await setTimeout(attempt * ReplaceBackoffMs);
    await replace(from, to, attempt + 1);
  }
}

function directory(env: NodeJS.ProcessEnv = process.env): string {
  if (env.LOCALTREE_STATE_DIR) {
    return env.LOCALTREE_STATE_DIR;
  }

  return path.join(stateHome(env), "localtree");
}

async function readSession(file: string): Promise<Session | undefined> {
  let contents: string;
  try {
    contents = await readFile(file, "utf8");
  } catch (error) {
    if (errno(error, "ENOENT")) {
      return undefined;
    }
    throw error;
  }

  // JSON and schema errors can include fragments of saved environment variables.
  try {
    const raw: unknown = JSON.parse(contents);
    if (hasCurrentVersion(raw)) {
      return decodeSession(raw);
    }
  } catch {
    throw new Error(`Cannot read session ${file}. Invalid session data.`);
  }
  throw new Error(
    `Cannot read session ${file}. An incompatible Localtree version wrote it. Stop the session with that version, or delete the file after its processes exit.`,
  );
}

export interface StoredSession {
  store: Store;
  session: Session;
}

/** Session state for one worktree, keyed by its canonical root. */
export class Store {
  readonly workspace: Pick<Workspace, "root">;
  readonly directory: string;
  readonly file: string;
  readonly lockTarget: string;
  readonly snapshotFile: string;
  readonly stopFile: string;
  private prepared?: Promise<string | undefined>;

  constructor(workspace: Pick<Workspace, "root">, base = directory()) {
    this.workspace = workspace;
    // Key by canonical root, so changing config.name cannot bypass an active lock.
    this.directory = path.join(base, "workspaces", hash(workspace.root));
    this.file = path.join(this.directory, "session.json");
    this.lockTarget = path.join(this.directory, "owner");
    this.snapshotFile = path.join(this.directory, "compose.json");
    this.stopFile = path.join(this.directory, "stop");
  }

  handoffFile(id: string) {
    return path.join(this.directory, `handoff-${hash(id)}`);
  }

  /** Discover sessions without requiring a checkout or reading any project configuration. */
  static async discover(base = directory()) {
    const workspaces = path.join(base, "workspaces");
    const entries = await readdir(workspaces, { withFileTypes: true }).catch((error: unknown) => {
      if (errno(error, "ENOENT")) {
        return [];
      }
      throw error;
    });
    const sessions: Array<StoredSession> = [];
    const errors: Array<Error> = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || !/^[a-f0-9]{64}$/u.test(entry.name)) {
        continue;
      }
      const file = path.join(workspaces, entry.name, "session.json");
      try {
        const info = await lstat(file);
        if (!info.isFile()) {
          throw new Error(`Expected a regular session file at ${file}`);
        }
        const session = await readSession(file);
        if (!session) {
          continue;
        }
        const store = new Store({ root: session.root }, base);
        if (!path.isAbsolute(session.root) || store.file !== file) {
          throw new Error(`Session workspace root does not match ${file}`);
        }
        sessions.push({ store, session });
      } catch (error) {
        if (!errno(error, "ENOENT")) {
          errors.push(toError(error));
        }
      }
    }
    sessions.sort((a, b) => a.session.root.localeCompare(b.session.root));
    return { sessions, errors };
  }

  /** Whether the session's owner process is still the one that wrote it. */
  static async alive(session: Session): Promise<boolean> {
    return await Identity.matches({ pid: session.pid, startToken: session.ownerStartToken });
  }

  async prepare(): Promise<void> {
    this.prepared ??= mkdir(this.directory, { mode: 0o700, recursive: true });

    try {
      await this.prepared;
    } catch (error) {
      this.prepared = undefined;
      throw error;
    }
  }

  async read(): Promise<Session | undefined> {
    const session = await readSession(this.file);
    if (session && session.root !== this.workspace.root) {
      throw new Error(`Session workspace root does not match ${this.file}`);
    }
    return session;
  }

  /** The session, if its owner is still running. */
  async active(): Promise<Session | undefined> {
    const session = await this.read();

    return session && (await Store.alive(session)) ? session : undefined;
  }

  async running(): Promise<Session> {
    const session = await this.active();

    if (session?.status !== "running") {
      const error = new Error(
        `No active Localtree session for "${session?.workspace ?? this.workspace.root}".\nRun \`localtree start\` first.`,
      );

      error.name = "SessionMissingError";
      throw error;
    }

    return session;
  }

  async write(session: Session): Promise<void> {
    await this.prepare();
    await this.publish(this.file, session);
  }

  async requestHandoff(id: string): Promise<void> {
    // Link a fully written identity only if no caller has claimed this session.
    try {
      await this.publish(this.handoffFile(id), await Identity.get(process.pid), "exclusive");
    } catch (error) {
      if (errno(error, "EEXIST")) {
        throw new Error("Another stop command already requested volume removal.", { cause: error });
      }
      throw error;
    }
  }

  private async publish(file: string, data: Session | Identity, mode?: "exclusive"): Promise<void> {
    const temp = `${file}.${randomUUID()}.tmp`;

    try {
      await writeFile(temp, JSON.stringify(data, null, 2), { flag: "wx", mode: 0o600 });
      if (mode === "exclusive") {
        await link(temp, file);
        await rm(temp, { force: true });
      } else {
        await replace(temp, file);
      }
    } catch (error) {
      await rm(temp, { force: true });
      throw error;
    }
  }

  async remove(id: string): Promise<void> {
    const session = await this.read();

    if (session?.id === id) {
      await rm(this.snapshotFile, { force: true });
      await rm(this.handoffFile(id), { force: true });
      await rm(this.stopFile, { force: true });
      await rm(this.file, { force: true });
    }
  }
}
