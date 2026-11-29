// geosite/geoip remote rule sets (SagerNet sing-geosite / sing-geoip .srs files, via the trusted jsDelivr mirror).
// 内置定义与订阅规则集合并，重名时仅重命名内置引用。TUN 校验允许内联规则集和 SagerNet 镜像；
// 远程来源仍受白名单限制，修改镜像时需同步更新原生校验。
// The native host/TUN service supplies a private runtime cache path, so reconnects reuse downloaded rules.

import { RULE_SET_MIRROR } from "../constants/domains.ts";

const MIRROR = RULE_SET_MIRROR;

export type RuleSetDef = { type: "remote"; tag: string; format: "binary"; url: string };

function geosite(name: string): RuleSetDef {
  return {
    type: "remote",
    tag: `geosite-${name}`,
    format: "binary",
    url: `${MIRROR}/sing-geosite@rule-set/geosite-${name}.srs`,
  };
}
function geoip(name: string): RuleSetDef {
  return {
    type: "remote",
    tag: `geoip-${name}`,
    format: "binary",
    url: `${MIRROR}/sing-geoip@rule-set/geoip-${name}.srs`,
  };
}

export const RULE_SETS = {
  geositeCn: geosite("cn"),
  geoipCn: geoip("cn"),
  ads: geosite("category-ads-all"),
} as const;

export type RuleSetToggles = { chinaGeosite: boolean; adBlock: boolean };

/**
 * Returns the route rules to inject (tag references) and their corresponding rule_set definitions (remote objects), based on the toggles.
 * Rule order: ad blocking (reject) first, then China-direct (direct). The caller then appends private-network direct and the rest.
 */
export function ruleSetConfig(toggles: RuleSetToggles): {
  rules: Record<string, unknown>[];
  defs: RuleSetDef[];
} {
  const rules: Record<string, unknown>[] = [];
  const defs: RuleSetDef[] = [];
  if (toggles.adBlock) {
    rules.push({ rule_set: [RULE_SETS.ads.tag], action: "reject" });
    defs.push(RULE_SETS.ads);
  }
  if (toggles.chinaGeosite) {
    rules.push({ rule_set: [RULE_SETS.geositeCn.tag, RULE_SETS.geoipCn.tag], outbound: "direct" });
    defs.push(RULE_SETS.geositeCn, RULE_SETS.geoipCn);
  }
  return { rules, defs };
}
