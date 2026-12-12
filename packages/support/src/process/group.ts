import type { ChildProcess } from "node:child_process";
import path from "node:path";

import { capture } from "@localtree/support/process/capture";
import { alive } from "@localtree/support/process/signals";
import { errno } from "@localtree/support/utils/error";
import { poll } from "@localtree/support/utils/poll";

// POSIX process groups survive the leader's exit. On Windows, taskkill /T needs a live root,
// so we use parent PIDs to locate descendants after the root exits.
const IsWindows = process.platform === "win32";

export const detached = !IsWindows;

/** A process tree rooted at `pid`. */
export interface Root {
  pid: number;
  /**
   * Earliest possible creation time in epoch milliseconds. Windows skips orphan recovery
   * without this bound to avoid targeting a process that reused the PID.
   */
  since?: number;
  /** The root's handle, when this process spawned it. */
  child?: ChildProcess;
}

export const TerminationGraceMs = 2000;
const ExitPoll = { every: 25, timeout: TerminationGraceMs };

// Exclude System and Idle because CIM does not report their creation times.
const ListProcesses = `Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate | ForEach-Object { if ($_.CreationDate) { "$($_.ProcessId) $($_.ParentProcessId) $([DateTimeOffset]::new($_.CreationDate).ToUnixTimeMilliseconds())" } }`;

function taskkill(): string {
  const root = process.env.SystemRoot ?? process.env.windir;

  return root ? path.join(root, "System32", "taskkill.exe") : "taskkill";
}

function isRunning(root: Root): boolean {
  if (root.child) {
    return root.child.exitCode === null && root.child.signalCode === null;
  }

  return alive(root.pid);
}

/**
 * Live members of a Windows process tree, found by parent PID. A member must be created after its
 * parent and after `since`, so a recycled PID never joins the tree.
 */
async function tree(root: Root): Promise<Array<number>> {
  const { since } = root;

  if (since === undefined) {
    return [];
  }

  const stdout = await capture("powershell.exe", [
    "-NoProfile",
    "-NonInteractive",
    "-Command",
    ListProcesses,
  ]);

  const processes = stdout
    .split(/\r?\n/u)
    .map((line) => line.trim().split(" ").map(Number))
    .flatMap(([pid, parent, created]) =>
      pid !== undefined && parent !== undefined && created !== undefined && pid !== parent
        ? [{ created, parent, pid }]
        : [],
    );

  const leader = processes.find((entry) => entry.pid === root.pid && entry.created >= since);
  const visited = new Set([root.pid]);

  const descend = (pid: number, created: number): Array<number> =>
    processes
      .filter(
        (entry) => entry.parent === pid && entry.created >= created && !visited.has(entry.pid),
      )
      .flatMap((entry) => {
        visited.add(entry.pid);

        return [entry.pid, ...descend(entry.pid, entry.created)];
      });

  const descendants = descend(root.pid, leader?.created ?? since);

  return leader ? [leader.pid, ...descendants] : descendants;
}

/** Force-ends a Windows tree. Resolves to the PIDs that were targeted. */
async function end(root: Root): Promise<Array<number>> {
  const targets = isRunning(root) ? [root.pid] : await tree(root);

  if (targets.length) {
    // `/F` ends each tree regardless of signal. Already-exited targets make taskkill fail.
    await capture(taskkill(), [
      "/F",
      "/T",
      ...targets.flatMap((pid) => ["/PID", String(pid)]),
    ]).catch(() => root.child?.kill());
  }

  return targets;
}

/** Signals a process tree without waiting for it. Returns false when nothing was left to signal. */
function signal(root: Root, sig: NodeJS.Signals): boolean {
  if (IsWindows) {
    void end(root).catch(() => root.child?.kill(sig));

    return true;
  }

  try {
    return process.kill(-root.pid, sig);
  } catch (error) {
    if (errno(error, "ESRCH")) {
      return false;
    }

    // Fall back to the direct child if the group cannot receive signals.
    return root.child?.kill(sig) ?? false;
  }
}

/** Whether any member of the POSIX group led by `pid` is still running (or not yet reaped). */
function exists(pid: number): boolean {
  try {
    return process.kill(-pid, 0);
  } catch (error) {
    return errno(error, "EPERM");
  }
}

/** SIGTERM the tree, then SIGKILL after a grace period. Resolves to whether it is gone. */
async function terminate(root: Root): Promise<boolean> {
  if (IsWindows) {
    const targets = await end(root);

    return await poll(() => !targets.some((pid) => alive(pid)), ExitPoll);
  }

  const gone = () => !exists(root.pid);

  if (!signal(root, "SIGTERM")) {
    return true;
  }

  if (await poll(gone, ExitPoll)) {
    return true;
  }

  signal(root, "SIGKILL");

  return await poll(gone, ExitPoll);
}

export const Group = { detached, isWindows: IsWindows, signal, terminate, tree };
