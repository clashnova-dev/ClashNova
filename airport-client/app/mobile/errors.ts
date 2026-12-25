// Failures the app words itself: a message key of lib/i18n.dart and its values.
import { t } from "./i18n.ts";

export class AppError extends Error {
  constructor(
    readonly key: string,
    readonly params?: Record<string, string>
  ) {
    super(key);
  }
}

/** What `AppState._safeError` shows. */
export function errorText(error: unknown): string {
  if (error instanceof AppError) return t(error.key, error.params);
  return error instanceof Error ? error.message : String(error);
}
