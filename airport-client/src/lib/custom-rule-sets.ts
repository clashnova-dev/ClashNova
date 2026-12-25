import { primarySelector } from "./automatic-selection.ts";
import { addRuleSet } from "./profile-routing.ts";
export type CustomRuleSet = {
  id: string;
  name: string;
  enabled: boolean;
  source: string;
  remote: boolean;
  size: number;
  digest: string;
  updatedAt: number;
  intervalHours: number;
  viaProxy: boolean;
  mode: "route" | "replace";
  target: string;
  rules: Record<string, unknown>[];
};
export function parseCustomRuleSets(value: unknown): CustomRuleSet[] {
  if (
    !Array.isArray(value) ||
    value.length > 32 ||
    new TextEncoder().encode(JSON.stringify(value)).byteLength > 1536 * 1024
  )
    throw new Error("customRules.tooLarge");
  const ids = new Set<string>(),
    overrides = new Set<string>();
  for (const x of value) {
    if (
      !x ||
      typeof x !== "object" ||
      !/^[\w-]{1,80}$/.test(x.id) ||
      ids.has(x.id) ||
      typeof x.name !== "string" ||
      !x.name.trim() ||
      x.name.length > 100 ||
      typeof x.enabled !== "boolean" ||
      typeof x.source !== "string" ||
      typeof x.remote !== "boolean" ||
      typeof x.viaProxy !== "boolean" ||
      !Number.isFinite(x.size) ||
      x.size < 0 ||
      !/^[a-f0-9]{64}$/.test(x.digest) ||
      !Number.isFinite(x.updatedAt) ||
      !Number.isFinite(x.intervalHours) ||
      x.intervalHours < 0 ||
      x.intervalHours > 720 ||
      !["route", "replace"].includes(x.mode) ||
      typeof x.target !== "string" ||
      !x.target ||
      !Array.isArray(x.rules) ||
      x.rules.some((r: unknown) => !r || typeof r !== "object" || Array.isArray(r))
    )
      throw new Error("customRules.invalidFile");
    ids.add(x.id);
    if (x.enabled && x.mode === "replace") {
      if (overrides.has(x.target)) throw new Error("customRules.duplicateOverride");
      overrides.add(x.target);
    }
  }
  return JSON.parse(JSON.stringify(value));
}
// The precedence: app policies, then the user's own rules, then the built-in and subscription
// rules. A replacement affects only the tags named explicitly.
export function applyCustomRuleSets(
  config: any,
  entries: CustomRuleSet[],
  routing: boolean
): { count: number; tags: string[] } {
  config.route ??= {};
  const defs = [...(config.route.rule_set ?? [])];
  const rules: Record<string, unknown>[] = [],
    tags: string[] = [];
  const targets = new Set((config.outbounds ?? []).map((x: any) => x.tag));
  for (const entry of entries.filter(x => x.enabled)) {
    // An external subscription's main proxy group is not necessarily called select, so "the
    // current proxy" has to follow whichever selector actually is the main one.
    const target = entry.target === "select" ? (primarySelector(config)?.tag ?? "select") : entry.target;
    if (entry.mode === "replace") {
      const index = defs.findIndex(x => x.tag === entry.target);
      if (index >= 0) {
        defs[index] = { type: "inline", tag: entry.target, rules: entry.rules };
        tags.push(entry.target);
      }
    } else if (routing && (targets.has(target) || target === "reject")) {
      const tag = addRuleSet(defs, { type: "inline", tag: `clashnova-user-${entry.id}`, rules: entry.rules });
      tags.push(tag);
      rules.push({
        rule_set: [tag],
        ...(target === "reject" ? { action: "reject" } : { outbound: target }),
      });
    }
  }
  config.route.rule_set = defs;
  config.route.rules = [...rules, ...(config.route.rules ?? [])];
  return { count: rules.length, tags };
}
export const customRuleDue = (entry: CustomRuleSet, now: number) =>
  entry.enabled && entry.remote && entry.intervalHours > 0 && now >= entry.updatedAt + entry.intervalHours * 3600000;
