import { readFile, readdir } from "node:fs/promises";

import { Schema } from "effect";

import { capture } from "@localtree/support/process/capture";
import { Group } from "@localtree/support/process/group";
import { alive } from "@localtree/support/process/signals";
import { inspectWindows, selectWindowsTree } from "@localtree/support/process/windows";
import { errno } from "@localtree/support/utils/error";

export const IdentitySchema = Schema.Struct({
  groupToken: Schema.optional(Schema.String.check(Schema.isUUID())),
  pid: Schema.Int.check(Schema.isGreaterThan(0)),
  startToken: Schema.optional(Schema.String),
});

export type Identity = typeof IdentitySchema.Type;

const IsLinux = process.platform === "linux";

// Keep the format of ps lstart stable across locales and time zones.
const PsEnv = { ...process.env, LC_ALL: "C", TZ: "UTC" };

/** Trimmed stdout, or undefined when the command fails. */
async function query(file: string, args: Array<string>): Promise<string | undefined> {
  try {
    const stdout = await capture(file, args, { env: PsEnv });

    return stdout.trim();
  } catch {
    return undefined;
  }
}

async function readLinuxProcess(pid: number) {
  try {
    const stat = await readFile(`/proc/${pid}/stat`, "utf8");
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");

    if (fields[0] === "Z" || fields[0] === "X") {
      return null;
    }

    return { group: Number(fields[2]), pid, started: fields[19] };
  } catch (error) {
    if (errno(error, "ENOENT", "ESRCH")) {
      return null;
    }

    throw error;
  }
}

// Number of 100 ns .NET ticks between 0001-01-01 and the Unix epoch.
const EpochTicks = 621_355_968_000_000_000n;

/** Converts a Windows start token (UTC ticks) to epoch milliseconds, rounded down. */
function windowsStartTime(token: string): number {
  return Number((BigInt(token) - EpochTicks) / 10_000n);
}

// The boot ID never changes while this process runs.
let boot: string | undefined;

async function get(pid: number): Promise<Identity> {
  if (IsLinux) {
    const current = await readLinuxProcess(pid);

    if (!current) {
      return { pid };
    }

    if (boot === undefined) {
      const id = await readFile("/proc/sys/kernel/random/boot_id", "utf8");
      boot = id.trim();
    }

    return { pid, startToken: `${boot}:${current.started}` };
  }

  if (!alive(pid)) {
    return { pid };
  }

  // Windows exposes creation ticks. Other platforms use the start time from ps.
  const startToken = Group.isWindows
    ? await inspectWindows(pid).catch(() => undefined)
    : await query("ps", ["-p", String(pid), "-o", "lstart="]);

  if (startToken && (!Group.isWindows || /^\d+$/u.test(startToken))) {
    return { pid, startToken };
  }

  if (!alive(pid)) {
    return { pid };
  }

  throw new Error(`Cannot verify process identity for PID ${pid}`);
}

async function matches(identity: Identity): Promise<boolean> {
  if (!alive(identity.pid)) {
    return false;
  }

  if (!identity.startToken) {
    throw new Error(
      `Cannot verify process identity for PID ${identity.pid}. The record lacks a start token.`,
    );
  }

  const current = await get(identity.pid);

  return current.startToken === identity.startToken;
}

/** Live (non-zombie) members of a POSIX process group. */
async function members(group: number): Promise<Array<number>> {
  if (IsLinux) {
    const listing = await readdir("/proc");
    const entries = listing.filter((entry) => /^\d+$/u.test(entry));

    const processes = await Promise.all(
      entries.map(async (entry) => await readLinuxProcess(Number(entry))),
    );

    return processes.flatMap((entry) => (entry?.group === group ? [entry.pid] : []));
  }

  const stdout = await query("ps", ["-axo", "pid=,pgid=,stat="]);

  if (stdout === undefined) {
    throw new Error(`Cannot list members of process group ${group}`);
  }

  return stdout.split("\n").flatMap((line) => {
    const [pid, pgid, state] = line.trim().split(/\s+/u);

    return Number(pgid) === group && !state?.startsWith("Z") ? [Number(pid)] : [];
  });
}

async function hasAnyGroupToken(pid: number, expected: ReadonlySet<string>): Promise<boolean> {
  if (IsLinux) {
    // Exited or inaccessible members cannot prove ownership.
    const env = await readFile(`/proc/${pid}/environ`, "utf8").catch(() => "");

    return env.split("\0").some((entry) => expected.has(entry));
  }

  const command = await query("ps", ["-Eww", "-p", String(pid), "-o", "command="]);

  return command?.split(/\s+/u).some((entry) => expected.has(entry)) ?? false;
}

/** A shell or package manager can sit between the recorded process and the app. */
async function ownedPids(
  identities: ReadonlyArray<Identity>,
  candidates: ReadonlyArray<number>,
): Promise<Array<number>> {
  if (!candidates.length || !identities.length) {
    return [];
  }
  if (Group.isWindows) {
    const leaders = identities.flatMap((identity) =>
      identity.startToken
        ? [{ pid: identity.pid, since: windowsStartTime(identity.startToken) }]
        : [],
    );
    if (!leaders.length) {
      return [];
    }
    const snapshot = await inspectWindows("tree");
    const owned = new Set<number>();
    for (const leader of leaders) {
      for (const pid of selectWindowsTree(leader.pid, leader.since, snapshot)) {
        owned.add(pid);
      }
    }
    return candidates.filter((pid) => owned.has(pid));
  }

  const expected = new Set(
    identities.flatMap((identity) =>
      identity.groupToken ? [`LOCALTREE_PROCESS_TOKEN=${identity.groupToken}`] : [],
    ),
  );
  if (!expected.size) {
    return [];
  }
  const matches = await Promise.all(candidates.map((pid) => hasAnyGroupToken(pid, expected)));
  return candidates.filter((_, index) => matches[index]);
}

async function stop(identity: Identity): Promise<void> {
  const current = await get(identity.pid);
  const isComparable = Boolean(current.startToken && identity.startToken);

  if (isComparable && current.startToken !== identity.startToken) {
    // Never signal a process that reused the original group leader’s PID.
    return;
  }

  if (Group.isWindows) {
    if (!identity.startToken) {
      if (!current.startToken) {
        return;
      }

      throw new Error(`Cannot verify process identity for PID ${identity.pid}`);
    }

    // The creation time limits the search for descendants after the root exits.
    if (
      !(await Group.terminate({ pid: identity.pid, since: windowsStartTime(identity.startToken) }))
    ) {
      throw new Error(`Could not terminate process tree ${identity.pid}`);
    }

    return;
  }

  const found = await members(identity.pid);

  if (!found.length) {
    return;
  }

  // Without a live leader to compare, a member must carry the session's group token.
  if (!isComparable) {
    const owned = await ownedPids([identity], found);
    if (!owned.length) {
      throw new Error(
        `Cannot verify ownership of process group ${identity.pid}. Keeping recovery state.`,
      );
    }
  }

  // Signal 0 also counts zombies. Check for live members before reporting a failure.
  if (await Group.terminate({ pid: identity.pid })) {
    return;
  }

  const remaining = await members(identity.pid);

  if (remaining.length) {
    throw new Error(`Process group ${identity.pid} has not exited. Keeping recovery state.`);
  }
}

export const Identity = { get, matches, ownedPids, stop };
