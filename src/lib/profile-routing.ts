import { encode, msg } from "../i18n/index.ts";
import { RULE_SET_MIRROR } from "../constants/domains.ts";

type Rule = Record<string, any>;

// 订阅和客户端规则集共享命名空间；同名但不同内容必须改名，不能覆盖订阅定义。
export function addRuleSet(definitions: Rule[], definition: Rule): string {
  const same = definitions.find(
    item => JSON.stringify({ ...item, tag: definition.tag }) === JSON.stringify(definition)
  );
  if (same) return same.tag;
  let tag = definition.tag;
  for (let suffix = 1; definitions.some(item => item.tag === tag); suffix++) tag = `${definition.tag}-${suffix}`;
  definitions.push({ ...definition, tag });
  return tag;
}

export function normalizeProfileRules(config: Rule): void {
  const definitions: Rule[] = [...(config.route?.rule_set ?? [])];
  function convert(rule: Rule): Rule {
    if (!rule || typeof rule !== "object") return rule;
    const result = { ...rule };
    if (Array.isArray(result.rules)) result.rules = result.rules.map(convert);
    const matchers: Rule[] = [];
    for (const field of ["geosite", "geoip", "source_geoip"]) {
      if (!(field in result)) continue;
      const codes = Array.isArray(result[field]) ? result[field] : [result[field]];
      const choices = codes.map((code: unknown): Rule => {
        if (typeof code !== "string" || !/^!?[a-zA-Z0-9@._-]+$/.test(code))
          throw new Error(encode(msg("error.subscriptionRuleUnsupported", { detail: `${field}=${String(code)}` })));
        const invert = code.startsWith("!");
        const name = (invert ? code.slice(1) : code).toLowerCase();
        const source = field === "source_geoip";
        if (field !== "geosite" && name === "private")
          return { [source ? "source_ip_is_private" : "ip_is_private"]: true, ...(invert ? { invert } : {}) };
        const kind = field === "geosite" ? "geosite" : "geoip";
        const tag = addRuleSet(definitions, {
          type: "remote",
          tag: `clashnova-import-${kind}-${name}`,
          format: "binary",
          url: `${RULE_SET_MIRROR}/sing-${kind}@rule-set/${kind}-${name}.srs`,
        });
        return {
          rule_set: [tag],
          ...(source ? { rule_set_ip_cidr_match_source: true } : {}),
          ...(invert ? { invert } : {}),
        };
      });
      if (!choices.length) throw new Error(encode(msg("error.subscriptionRuleUnsupported", { detail: `${field}=[]` })));
      matchers.push(choices.length === 1 ? choices[0] : { type: "logical", mode: "or", rules: choices });
      delete result[field];
    }
    if (!matchers.length) return result;
    // 将动作留在外层，避免逻辑子规则携带 outbound/server 等动作字段。
    const action: Rule = {};
    for (const key of [
      "outbound",
      "server",
      "action",
      "method",
      "no_drop",
      "invert",
      "disable_cache",
      "rewrite_ttl",
      "client_subnet",
    ]) {
      if (key in result) {
        action[key] = result[key];
        delete result[key];
      }
    }
    if (Object.keys(result).length) matchers.unshift(result);
    return matchers.length === 1 && !("invert" in action && "invert" in matchers[0])
      ? { ...matchers[0], ...action }
      : { type: "logical", mode: "and", rules: matchers, ...action };
  }
  for (const section of [config.route, config.dns]) {
    if (Array.isArray(section?.rules)) section.rules = section.rules.map(convert);
  }
  if (definitions.length) {
    config.route ??= {};
    config.route.rule_set = definitions;
  }
}

export function mergeProfileRuleSets(route: Rule, rules: Rule[], definitions: Rule[]): Rule[] {
  const merged: Rule[] = [...(route.rule_set ?? [])];
  const tags = new Map(definitions.map(definition => [definition.tag, addRuleSet(merged, definition)]));
  if (merged.length) route.rule_set = merged;
  // 只调整本次注入的规则，订阅引用仍指向自己的原始定义。
  return rules.map(rule =>
    rule.rule_set
      ? {
          ...rule,
          rule_set: (Array.isArray(rule.rule_set) ? rule.rule_set : [rule.rule_set]).map(
            (tag: string) => tags.get(tag) ?? tag
          ),
        }
      : rule
  );
}
