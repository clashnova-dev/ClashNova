// NSH's QuickJS has no structuredClone. The shared libraries only clone plain data, so a
// recursive copy is enough. Imported first by the entry.
function clone<T>(value: T, seen = new Map<object, unknown>()): T {
  if (value === null || typeof value !== "object") return value;
  const known = seen.get(value as object);
  if (known !== undefined) return known as T;
  if (value instanceof Date) return new Date(value.getTime()) as T;
  if (value instanceof Map) {
    const copy = new Map();
    seen.set(value, copy);
    for (const [key, item] of value) copy.set(clone(key, seen), clone(item, seen));
    return copy as T;
  }
  if (value instanceof Set) {
    const copy = new Set();
    seen.set(value, copy);
    for (const item of value) copy.add(clone(item, seen));
    return copy as T;
  }
  const source = value as Record<string, unknown>;
  const copy = (Array.isArray(value) ? new Array(value.length) : {}) as Record<string, unknown>;
  seen.set(source, copy);
  for (const key of Object.keys(source)) copy[key] = clone(source[key], seen);
  return copy as T;
}

const globals = globalThis as { structuredClone?: unknown };
if (typeof globals.structuredClone !== "function") globals.structuredClone = clone;
