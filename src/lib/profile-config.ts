// The sing-box profile the core runs, built from the subscription and the user's choices. Both
// shells call this, so switching between them cannot change what gets connected.

import { liveAppPolicyRules, type AppPolicy } from "./app-policies.ts";
import { configureSelection, outboundTag, type Candidate } from "./automatic-selection.ts";
import { applyCustomRuleSets, type CustomRuleSet } from "./custom-rule-sets.ts";
import { mergeProfileRuleSets } from "./profile-routing.ts";
import { parseProfileConfig } from "./profiles.ts";
import { builtinRouteRules, usesBuiltinRouting } from "./routing-rules.ts";
import { ruleSetConfig } from "./rule-sets.ts";

export type RouteMode = "rule" | "global" | "direct";

export type ProfileChoices = {
  raw: string;
  /** A third-party sing-box subscription, as opposed to the account's own nodes. */
  external: boolean;
  routeMode: RouteMode;
  chinaGeosite: boolean;
  adBlock: boolean;
  /** Node ids from entry to exit; fewer than two is no chain. */
  chain: string[];
  selectedNode: string;
  nodes: Candidate[];
  customRules: CustomRuleSet[];
  appPolicies: Record<string, AppPolicy>;
  allowLan: boolean;
  proxyPort: number;
};

/** Makes each hop of the chain dial through the one before it, and returns the exit's id. */
function applyChain(config: any, chain: string[], external: boolean): string | null {
  if (chain.length < 2) return null;
  const tags = chain.map(id => outboundTag(id, external));
  const byTag = new Map<string, any>((config.outbounds ?? []).map((item: any) => [item.tag, item]));
  if (!tags.every(tag => byTag.has(tag))) return null;
  for (let i = 1; i < tags.length; i++) byTag.get(tags[i]).detour = tags[i - 1];
  return chain[chain.length - 1];
}

export function buildProfileConfig(choices: ProfileChoices): string {
  const { external, routeMode } = choices;
  const config: any = parseProfileConfig(choices.raw, external);
  // External profiles may expose a local Clash API or other experimental listener.
  delete config.experimental;
  delete config.services;
  const chainExit = applyChain(config, choices.chain, external);
  config.route ??= {};
  const builtinRouting = usesBuiltinRouting(external, config.route);
  // Direct still has sing-box carrying the traffic: only the default outbound becomes direct,
  // and neither the system proxy nor the TUN is turned off.
  if (routeMode === "direct") config.route.final = "direct";
  else if (routeMode === "global" || !external || !config.route.final) config.route.final = "select";
  const toggles = { chinaGeosite: choices.chinaGeosite, adBlock: choices.adBlock };
  config.route.rules =
    routeMode === "rule"
      ? [
          ...(builtinRouting
            ? mergeProfileRuleSets(config.route, builtinRouteRules(true, toggles), ruleSetConfig(toggles).defs)
            : []),
          ...(external && Array.isArray(config.route.rules) ? config.route.rules : []),
        ]
      : [];
  configureSelection(config, chainExit ?? choices.selectedNode, choices.nodes, external);
  applyCustomRuleSets(config, choices.customRules, routeMode === "rule");
  // Per-app policies go in front, ahead of the built-in and China-direct rules.
  config.route.rules = [...liveAppPolicyRules(choices.appPolicies), ...config.route.rules];
  config.inbounds = [
    {
      type: "mixed",
      tag: "mixed-in",
      listen: choices.allowLan ? "0.0.0.0" : "127.0.0.1",
      listen_port: choices.proxyPort,
    },
  ];
  return JSON.stringify(config);
}
