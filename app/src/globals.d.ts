// What the shared libraries expect of their host and NSH's type declarations do not cover.
interface ImportMeta {
  /** Vite's build-time variables. Absent under NSH, where the defaults apply. */
  env?: Record<string, string | undefined>;
}

/** Provided by `polyfills.ts`. */
declare function structuredClone<T>(value: T): T;
