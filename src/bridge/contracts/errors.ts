// The one error protocol.
//
// The principles:
// 1. An error the bridge layer raises itself - an unsupported capability, an unregistered command -
//    is always a BridgeError, carrying a stable `code` and an `i18nKey`, so callers branch on the
//    code instead of matching strings.
// 2. A backend error from a Tauri invoke is passed through untouched and never wrapped, which keeps
//    error.message and String(error) reading and behaving exactly as they did: a backend error is
//    already either the final text or an i18n key.
// Branching on a string match against error.message is not allowed.

/** The error codes. They are stable, decoupled from any wording, and what callers branch on. */
export const BridgeErrorCode = {
  /** The current transport, the browser preview say, does not support this capability. */
  Unsupported: "UNSUPPORTED",
  /** The command is not registered in the contract, which usually means it was missed in development. */
  CommandNotFound: "COMMAND_NOT_FOUND",
  /** The transport channel itself failed. */
  Transport: "TRANSPORT",
} as const;
export type BridgeErrorCode = (typeof BridgeErrorCode)[keyof typeof BridgeErrorCode];

export interface BridgeErrorOptions {
  /** The i18n key. It doubles as the message, so the UI renders it through i18n like any other error. */
  i18nKey?: string;
  cause?: unknown;
}

/** The bridge layer's one error type. message holds the i18nKey verbatim, so reading message is
 * enough to hand it straight to i18n. */
export class BridgeError extends Error {
  readonly code: BridgeErrorCode;
  readonly i18nKey?: string;

  constructor(code: BridgeErrorCode, message: string, options: BridgeErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "BridgeError";
    this.code = code;
    this.i18nKey = options.i18nKey ?? message;
  }
}

export function isBridgeError(value: unknown): value is BridgeError {
  return value instanceof BridgeError;
}

/** Builds an unsupported-capability error. message is the i18n key itself, which is how the
 * preview and the degraded paths tell a caller plainly. */
export function unsupported(i18nKey: string): BridgeError {
  return new BridgeError(BridgeErrorCode.Unsupported, i18nKey, { i18nKey });
}
