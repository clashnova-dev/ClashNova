import { encode, msg } from "../i18n/index.ts";
import { RULE_SET_MIRROR } from "../constants/domains.ts";

type Rule = Record<string, any>;

// The subscription's rule sets and the client's share one namespace, so one with the same name but
// different content has to be renamed: it must not overwrite the subscription's definition.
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
    // Keep the action on the outer level, so a logical sub-rule carries no action field such as
    // outbound or server.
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
  // Only the rules injected here are adjusted; the subscription's references still point at its
  // own original definitions.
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
