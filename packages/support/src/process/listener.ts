import type { Socket } from "node:net";
import { setTimeout } from "node:timers/promises";

import { capture } from "@localtree/support/process/capture";
import { Identity } from "@localtree/support/process/identity";
import { errno } from "@localtree/support/utils/error";

const AcceptTimeoutMs = 30_000;

async function sockets(port: number, peer?: { host: string; port: number }) {
  if (process.platform === "win32") {
    const filter = peer
      ? `-State Established -LocalAddress ${peer.host} -RemoteAddress ${peer.host} -RemotePort ${peer.port}`
      : "-State Listen";
    const output = await capture("powershell.exe", [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `Get-NetTCPConnection -LocalPort ${port} ${filter} -ErrorAction SilentlyContinue | ForEach-Object { "$($_.OwningProcess) $($_.LocalAddress)" }; exit 0`,
    ]);
    return output
      .trim()
      .split(/\r?\n/u)
      .filter(Boolean)
      .map((line) => {
        const [pid, address] = line.split(" ");
        return { pid: Number(pid), address };
      });
  }
  const state = peer ? "ESTABLISHED" : "LISTEN";
  const output = await capture("lsof", ["-nP", `-iTCP:${port}`, `-sTCP:${state}`, "-Fptn"]).catch(
    (error: unknown) => {
      if (errno(error, "ENOENT")) {
        throw new Error("Install lsof to verify which apps own the exposed ports.");
      }
      if (error instanceof Error && "code" in error && error.code === 1) {
        return "";
      }
      throw error;
    },
  );
  let pid = 0;
  let wildcard = "";
  return output.split("\n").flatMap((field) => {
    if (field.startsWith("p")) {
      pid = Number(field.slice(1));
    }
    if (field.startsWith("t")) {
      wildcard = field === "tIPv6" ? "::" : "0.0.0.0";
    }
    if (!field.startsWith("n")) {
      return [];
    }
    if (peer) {
      const host = peer.host === "::1" ? "[::1]" : peer.host;
      return field === `n${host}:${port}->${host}:${peer.port}`
        ? [{ pid, address: peer.host }]
        : [];
    }
    const address = field.slice(1, field.lastIndexOf(":"));
    return [{ pid, address: address === "*" ? wildcard : address }];
  });
}

export async function listener(
  processes: ReadonlyArray<Identity>,
  route: { pid: number; port: number; url: string },
) {
  const listeners = (await sockets(route.port)).flatMap(({ pid, address }) => {
    if (address === "127.0.0.1" || address === "0.0.0.0") {
      return [{ pid, host: "127.0.0.1" }];
    }
    if (address === "::1" || address === "[::1]" || address === "::") {
      return [{ pid, host: "::1" }];
    }
    return [];
  });
  const first = listeners[0];
  if (!first) {
    return undefined;
  }
  // Both the wrapper and every possible listener must belong to the same service.
  const pids = [route.pid, ...listeners.map(({ pid }) => pid)];
  for (const process of processes) {
    if ((await Identity.ownedPids([process], pids)).length === pids.length) {
      const { host } = first;
      return {
        host,
        async owns(socket: Socket) {
          // The kernel can queue the connection while a dev server compiles.
          const deadline = performance.now() + AcceptTimeoutMs;
          let delay = 50;
          while (!socket.destroyed && socket.localPort && performance.now() < deadline) {
            const peers = await sockets(route.port, { host, port: socket.localPort });
            if (peers.length) {
              const owners = peers.map(({ pid }) => pid);
              return (await Identity.ownedPids([process], owners)).length === owners.length;
            }
            await setTimeout(delay);
            delay = Math.min(delay * 2, 1000);
          }
          return false;
        },
      };
    }
  }
  throw new Error(`Refusing to expose ${route.url}. Another process owns port ${route.port}.`);
}
