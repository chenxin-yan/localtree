/** Whether a caught value is a Node.js system error with one of the given codes. */
export function errno(error: unknown, ...codes: Array<string>): boolean {
  return Error.isError(error) && "code" in error && codes.includes(String(error.code));
}

export function toError(error: unknown): Error {
  return Error.isError(error) ? error : new Error(String(error));
}
