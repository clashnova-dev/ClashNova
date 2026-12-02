import { unsupportedClash as unsupported } from "./clash-rules.ts";

// 子规则命中后不匹配任何条目时，Clash 会返回主规则继续匹配。
// 展开时给每一条子规则附加入口条件，保留原顺序；MATCH 只结束当前子规则。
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
        // 后面的条目在当前子规则内不可达，不能让它们泄漏到主规则。
        if (final) break;
      }
      if (output.length > 100000) throw unsupported("too many expanded sub-rules");
    }
  }
  expand(rules, [], []);
  return output;
}
