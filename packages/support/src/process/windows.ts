import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

// Reuse the shell, never a PID or a process snapshot. Each request produces exactly one line.
// Reading stdin also makes PowerShell exit on EOF if the parent exits abruptly.
const Inspector = `
$ErrorActionPreference = 'Stop'
while ($null -ne ($request = [Console]::ReadLine())) {
  try {
    if ($request -eq 'tree') {
      $rows = foreach ($p in Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate) {
        if ($p.CreationDate) {
          "$($p.ProcessId) $($p.ParentProcessId) $([DateTimeOffset]::new($p.CreationDate).ToUnixTimeMilliseconds())"
        }
      }
      [Console]::WriteLine($rows -join ';')
    } else {
      $p = [Diagnostics.Process]::GetProcessById([int]$request)
      try {
        [Console]::WriteLine($p.StartTime.ToUniversalTime().Ticks)
      } finally {
        $p.Dispose()
      }
    }
  } catch {
    [Console]::WriteLine('error')
  }
}
`;

const IdleMs = 5000;
let inspect: ReturnType<typeof start> | undefined;

function start() {
  const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", Inspector], {
    stdio: ["pipe", "pipe", "ignore"],
    windowsHide: true,
  });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const pending: Array<PromiseWithResolvers<string>> = [];
  let idle: NodeJS.Timeout | undefined;

  // Only the reply stream keeps Node alive, and only while a request is outstanding.
  child.unref();
  process.unref(child.stdin);

  function close() {
    if (inspect !== request) {
      return;
    }
    inspect = undefined;
    clearTimeout(idle);
    child.stdin.destroy();
    child.kill();
    for (const reply of pending.splice(0)) {
      reply.reject(new Error("Windows process inspection stopped unexpectedly"));
    }
  }

  child.once("error", close);
  child.stdin.once("error", close);
  lines.once("error", close);
  lines.once("close", close);
  lines.on("line", (line) => {
    const reply = pending.shift();
    if (!reply) {
      close();
      return;
    }
    if (!line || line === "error") {
      reply.reject(new Error("Windows process inspection failed"));
    } else {
      reply.resolve(line);
    }
    if (!pending.length) {
      process.unref(child.stdout);
      idle = setTimeout(close, IdleMs).unref();
    }
  });

  function request(query: number | "tree") {
    clearTimeout(idle);
    process.ref(child.stdout);
    const reply = Promise.withResolvers<string>();
    pending.push(reply);
    child.stdin.write(`${query}\n`);
    return reply.promise;
  }
  return request;
}

export function inspectWindows(query: number | "tree") {
  inspect ??= start();
  return inspect(query);
}

/** A descendant must be at least as new as its parent and the recorded start bound.
 * If the leader exited, the bound still excludes children of an earlier owner of the PID.
 */
export function selectWindowsTree(leaderPid: number, since: number, stdout: string): Array<number> {
  const processes = stdout
    .split(";")
    .map((line) => {
      const [pid, parent, created] = line.split(" ").map(Number);
      if (
        pid === undefined ||
        parent === undefined ||
        created === undefined ||
        ![pid, parent, created].every(Number.isSafeInteger)
      ) {
        throw new Error("Invalid Windows process listing");
      }
      return { created, parent, pid };
    })
    .filter(({ pid, parent }) => pid !== parent);

  const leader = processes.find((entry) => entry.pid === leaderPid && entry.created >= since);
  const visited = new Set([leaderPid]);

  const descend = (pid: number, created: number): Array<number> =>
    processes
      .filter(
        (entry) => entry.parent === pid && entry.created >= created && !visited.has(entry.pid),
      )
      .flatMap((entry) => {
        visited.add(entry.pid);

        return [entry.pid, ...descend(entry.pid, entry.created)];
      });

  const descendants = descend(leaderPid, leader?.created ?? since);

  return leader ? [leader.pid, ...descendants] : descendants;
}
