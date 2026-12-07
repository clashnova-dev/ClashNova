import { CONNECTIVITY_CHECK_URL } from "../constants/domains.ts";

export const AUTOMATIC_NODE_ID = "airport:auto";
export const AUTOMATIC_OUTBOUND_TAG = "__airport_auto__";
export type Candidate = { id: string; agentOnline: boolean };
export function outboundTag(id: string, external: boolean) {
  return external ? id : `node-${id.replaceAll("-", "").slice(0, 8)}`;
}

/** Translate core URLTest histories back to the current profile's node IDs. */
export function automaticLatencies(delays: Record<string, number>, candidates: Candidate[], external: boolean) {
  return Object.fromEntries(
    candidates
      .filter(node => node.agentOnline)
      .flatMap(node => {
        const delay = delays[outboundTag(node.id, external)];
        return Number.isFinite(delay) && delay > 0 ? [[node.id, delay]] : [];
      })
  );
}
/** The chain is the connection only while the chosen node is still its exit.
 *  Choosing another node drops it, so the node on screen is the one that connects. */
export function activeChain(chain: readonly string[], selected: string): string[] {
  if (chain.length < 2) return [];
  if (selected && selected !== chain[chain.length - 1]) return [];
  return [...chain];
}
export type SelectorChange = { selector: string; tag: string };

/** The main outbound comes from the first unconditional route, or from final. A per-domain group
 * that stands on its own does not follow the main outbound when it changes. */
export function primarySelector(config: any, external = true): any {
  const outbounds = config.outbounds ?? [];
  const terminal =
    external &&
    config.route?.rules?.find(
      (rule: any) =>
        rule &&
        typeof rule.outbound === "string" &&
        (!rule.action || rule.action === "route") &&
        Object.keys(rule).every(key => ["action", "outbound"].includes(key))
    );
  const target = external ? (terminal?.outbound ?? config.route?.final ?? "select") : "select";
  return (
    outbounds.find((item: any) => item.type === "selector" && item.tag === target) ??
    outbounds.find((item: any) => item.type === "selector" && item.tag === "select")
  );
}

// Members are followed through manual selectors only: the automatic policies of fallback,
// url-test and load-balance are left as they are.
export function selectionPlan(config: any, selected: string, external = true): SelectorChange[] {
  const root = primarySelector(config, external);
  const byTag = new Map<string, any>((config.outbounds ?? []).map((item: any) => [item.tag, item]));
  function visit(group: any, seen: Set<string>): SelectorChange[] | null {
    if (group?.type !== "selector" || !Array.isArray(group.outbounds) || seen.has(group.tag)) return null;
    const visited = new Set([...seen, group.tag]);
    if (group.outbounds.includes(selected)) return [{ selector: group.tag, tag: selected }];
    for (const tag of group.outbounds) {
      const path = visit(byTag.get(tag), visited);
      if (path) return [...path, { selector: group.tag, tag }];
    }
    return null;
  }
  const plan = visit(root, new Set());
  if (!plan) throw new Error("subscriptions.selectedNodeMissing");
  return plan;
}

export function preferredNode(config: any, cached: string, candidates: Candidate[]): string {
  if (cached === AUTOMATIC_NODE_ID) return cached;
  try {
    selectionPlan(config, cached);
    return cached;
  } catch {
    /* An older subscription's cache may no longer be in that group. */
  }
  const byTag = new Map<string, any>((config.outbounds ?? []).map((item: any) => [item.tag, item]));
  let current = primarySelector(config),
    seen = new Set<string>();
  while (current?.type === "selector" && !seen.has(current.tag)) {
    seen.add(current.tag);
    const tag = current.default ?? current.outbounds?.[0];
    if (candidates.some(node => node.id === tag)) return tag;
    current = byTag.get(tag);
  }
  return (
    candidates.find(node => {
      try {
        selectionPlan(config, node.id);
        return true;
      } catch {
        return false;
      }
    })?.id ?? cached
  );
}

/** Building the config and switching hot while online follow the same selection path, so the node
 * on screen and the real outbound cannot disagree. */
export function configureSelection(config: any, selected: string, candidates: Candidate[], external: boolean) {
  if (selected !== AUTOMATIC_NODE_ID) {
    const plan = selectionPlan(config, outboundTag(selected, external), external);
    for (const change of plan) config.outbounds.find((item: any) => item.tag === change.selector).default = change.tag;
    return plan;
  }
  const selector = primarySelector(config, external);
  if (!selector) throw new Error("subscriptions.selectedNodeMissing");
  const tags = candidates
    .filter(node => node.agentOnline)
    .map(node => outboundTag(node.id, external))
    .filter(tag => {
      try {
        selectionPlan(config, tag, external);
        return true;
      } catch {
        return false;
      }
    });
  if (!tags.length) throw new Error("nodes.noneAvailable");
  if (config.outbounds.some((item: any) => item.tag === AUTOMATIC_OUTBOUND_TAG))
    throw new Error("error.subscriptionTagAuto");
  config.outbounds.push({
    type: "urltest",
    tag: AUTOMATIC_OUTBOUND_TAG,
    outbounds: tags,
    url: CONNECTIVITY_CHECK_URL,
    interval: "3m",
    tolerance: 50,
    idle_timeout: "30m",
    interrupt_exist_connections: false,
  });
  selector.outbounds = [AUTOMATIC_OUTBOUND_TAG, ...selector.outbounds];
  selector.default = AUTOMATIC_OUTBOUND_TAG;
  return [{ selector: selector.tag, tag: AUTOMATIC_OUTBOUND_TAG }];
}
