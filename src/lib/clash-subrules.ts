import { unsupportedClash as unsupported } from "./clash-rules.ts";

// When a sub-rule is entered but none of its entries match, Clash returns to the main rules and
// carries on matching.
// Expanding it attaches the entry condition to every sub-rule and keeps the original order; MATCH
// ends the current sub-rule and no more.
export function expandClashSubRules(rules: unknown, definitions: unknown): string[] {
  if (!Array.isArray(rules)) throw unsupported("rules must be an array");
  const groups = definitions ?? {};
  if (typeof groups !== "object" || Array.isArray(groups)) throw unsupported("sub-rules must be a mapping");
  const output: string[] = [];
  function expand(list: unknown[], guards: string[], stack: string[]) {
    for (const value of list) {
      if (typeof value !== "string") throw unsupported("invalid sub-rule");
      const rule = value.trim();
      if (rule.startsWith("SUB-RULE,")) {
        const separator = rule.lastIndexOf(","),
          name = rule.slice(separator + 1).trim();
        const condition = rule.slice(9, separator).trim();
        if (!condition.startsWith("(") || !condition.endsWith(")") || stack.includes(name) || stack.length >= 32)
          throw unsupported("invalid or cyclic SUB-RULE");
        const nested = (groups as Record<string, unknown>)[name];
        if (!Array.isArray(nested)) throw unsupported(`missing sub-rule: ${name}`);
        expand(nested, [...guards, condition.slice(1, -1)], [...stack, name]);
        continue;
      }
      if (!guards.length) output.push(rule);
      else {
        const parts = rule.split(",").map(s => s.trim()),
          flags: string[] = [];
        while (["src", "no-resolve"].includes(parts.at(-1)!)) flags.unshift(parts.pop()!);
        const policy = parts.pop();
        if (!policy) throw unsupported("sub-rule policy");
        const final = parts.length === 1 && ["MATCH", "FINAL"].includes(parts[0]);
        const conditions = [
          ...guards,
          ...(final ? [] : [parts.join(",") + (flags.length ? `,${flags.join(",")}` : "")]),
        ];
        output.push(`AND,(${conditions.map(c => `(${c})`).join(",")}),${policy}`);
        // The entries after it are unreachable within this sub-rule, and must not leak into the
        // main rules.
        if (final) break;
      }
      if (output.length > 100000) throw unsupported("too many expanded sub-rules");
    }
  }
  expand(rules, [], []);
  return output;
}
