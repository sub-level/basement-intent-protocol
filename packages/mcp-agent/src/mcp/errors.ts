/**
 * A named refusal returned to the MCP client as an `isError` tool result.
 *
 * `code` is either the exact `IntentError` variant the program would return for the same input
 * (for example `InvalidRequiredConfirmations`), or a server-side name for checks the program
 * cannot express (for example `OwnerTokenAccountNotFound`). The message never contains secrets.
 */
export class ToolRefusal extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(`${code}: ${message}`);
    this.name = "ToolRefusal";
    this.code = code;
  }
}

const NAMED_ERROR_RE = /^([A-Z][A-Za-z0-9]+): (.+)$/s;

/**
 * Converts an `Error("Name: message")` thrown by `@basement-protocol/sdk` (for example
 * `parseAssetId`) into a `ToolRefusal` that keeps the same name. Any other error is rethrown.
 */
export function refusalFromNamedError(err: unknown): ToolRefusal {
  if (err instanceof ToolRefusal) return err;
  if (err instanceof Error) {
    const m = err.message.match(NAMED_ERROR_RE);
    if (m) return new ToolRefusal(m[1], m[2]);
  }
  throw err;
}
