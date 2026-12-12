import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";

import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { Identity } from "@localtree/support/process/identity";
import { selectWindowsTree } from "@localtree/support/process/windows";

describe.skipIf(process.platform !== "linux")("Linux process identity", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    syncBuiltinESMExports();
  });

  it.each(["ENOENT", "ESRCH"])(
    "treats a process disappearing during inspection as exited (%s)",
    async (code) => {
      const read = vi
        .spyOn(fs, "readFile")
        .mockRejectedValueOnce(Object.assign(new Error("Process disappeared"), { code }));

      syncBuiltinESMExports();
      await expect(Identity.get(process.pid)).resolves.toStrictEqual({
        pid: process.pid,
      });
      expect(read).toHaveBeenCalledWith(`/proc/${process.pid}/stat`, "utf8");
    },
  );

  it("preserves inspection errors that do not indicate an exited process", async () => {
    const error = Object.assign(new Error("Permission denied"), {
      code: "EACCES",
    });

    vi.spyOn(fs, "readFile").mockRejectedValueOnce(error);
    syncBuiltinESMExports();
    await expect(Identity.get(process.pid)).rejects.toBe(error);
  });
});

describe("selectWindowsTree", () => {
  // The inspector writes one PID, parent PID and creation time per record.
  it.each([
    {
      name: "includes descendants created in the same millisecond, in any input order",
      snapshot: "30 20 100;10 1 100;20 10 100;40 1 100",
      members: [10, 20, 30],
    },
    {
      name: "recovers orphans after their leader exits and excludes older children",
      snapshot: "20 10 99;30 10 100;40 30 101",
      members: [30, 40],
    },
    {
      name: "excludes a leader and descendants that predate the recorded start",
      snapshot: "10 1 98;20 10 99",
      members: [],
    },
    {
      name: "excludes children that predate the live leader or an intermediate parent",
      snapshot: "10 1 102;20 10 101;30 10 104;40 30 103",
      members: [10, 30],
    },
    {
      name: "visits each PID once even when parent links cycle",
      snapshot: "10 20 100;20 10 100",
      members: [10, 20],
    },
    {
      name: "ignores a process listed as its own parent",
      snapshot: "10 10 100",
      members: [],
    },
  ])("$name", ({ snapshot, members }) => {
    expect(selectWindowsTree(10, 100, snapshot)).toEqual(members);
  });

  it.each(["", "10 1", "10 1 invalid"])("rejects an incomplete process listing %j", (snapshot) => {
    expect(() => selectWindowsTree(10, 100, snapshot)).toThrow("Invalid Windows process listing");
  });
});
