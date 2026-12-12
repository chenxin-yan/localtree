import { execFile } from "node:child_process";

/** Captures stdout from a short-lived command without a shell. Rejects on failure. */
export async function capture(
  file: string,
  args: Array<string>,
  options: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
): Promise<string> {
  const { promise, resolve, reject } = Promise.withResolvers<string>();

  execFile(file, args, { ...options, encoding: "utf8", windowsHide: true }, (error, stdout) => {
    if (error) {
      reject(error);

      return;
    }

    resolve(stdout);
  });

  return await promise;
}
