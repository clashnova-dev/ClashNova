// Bringing rule sets in and keeping the remote ones fresh (importFile, refresh and the timer of
// src/stores/custom-rules.ts in the Tauri shell).
import { signal } from "nsh";
import { customRuleDue, type CustomRuleSet } from "../../../src/lib/custom-rule-sets.ts";
import { customRuleSource } from "../../../src/lib/custom-rule-source.ts";
import { ruleSources, subscriptions, type ImportedRules } from "../native.ts";
import { commitCustomRuleSets } from "../stores/connection.ts";
import { busy } from "../stores/core.ts";
import { customRuleSets, customRulesError, persistCustomRules } from "../stores/custom-rules.ts";

export type RuleAsset = Pick<CustomRuleSet, "source" | "size" | "digest" | "rules">;

/** True while the timer is refreshing, when the sets must not be edited. */
export const ruleSetsUpdating = signal(false);

/** Turns what was read into rules and has the core accept them, so that a set which would only
 * fail at the next connection is never stored. */
async function checked(result: ImportedRules): Promise<RuleAsset> {
  const rules = result.rules ?? (await customRuleSource(result.text ?? ""));
  await subscriptions.validate(
    JSON.stringify({
      outbounds: [{ type: "direct", tag: "direct" }],
      route: {
        rule_set: [{ type: "inline", tag: "user-import", rules }],
        rules: [{ rule_set: ["user-import"], outbound: "direct" }],
        final: "direct",
      },
    })
  );
  return { source: result.source, size: result.size, digest: result.digest, rules };
}

export const importFromUrl = async (url: string, viaProxy: boolean) =>
  checked(await ruleSources.fromUrl(url, viaProxy));
export const importFromFile = async (name: string, bytes: Uint8Array) =>
  checked(await ruleSources.fromFile(name, bytes));

let timer: ReturnType<typeof setTimeout> | undefined;
let stopped = true;
let generation = 0;

export async function refreshRuleSet(id: string) {
  const current = generation;
  const before = customRuleSets().find(entry => entry.id === id);
  if (!before?.remote) return;
  const data = await importFromUrl(before.source, before.viaProxy);
  // The set may have been edited or removed while it downloaded; a stale answer is dropped.
  if (current !== generation || customRuleSets().find(entry => entry.id === id) !== before) return;
  const next = customRuleSets().map(entry => (entry.id === id ? { ...entry, ...data, updatedAt: Date.now() } : entry));
  // Unchanged content only records the check: the core is not reloaded under open connections.
  if (data.digest === before.digest && JSON.stringify(data.rules) === JSON.stringify(before.rules))
    await persistCustomRules(next);
  else await commitCustomRuleSets(next);
  customRulesError.set("");
}

async function refreshDue() {
  try {
    if (ruleSetsUpdating() || busy()) return;
    ruleSetsUpdating.set(true);
    try {
      for (const entry of customRuleSets().filter(item => customRuleDue(item, Date.now()))) {
        if (stopped || busy()) break;
        try {
          await refreshRuleSet(entry.id);
        } catch (error) {
          customRulesError.set(error instanceof Error ? error.message : String(error));
        }
      }
    } finally {
      ruleSetsUpdating.set(false);
    }
  } finally {
    if (!stopped) startRuleSetUpdates();
  }
}

/** Looks every five minutes for sets whose own period has passed. */
export function startRuleSetUpdates() {
  stopped = false;
  clearTimeout(timer);
  timer = setTimeout(() => void refreshDue(), 300_000);
}

export function stopRuleSetUpdates() {
  stopped = true;
  generation++;
  clearTimeout(timer);
}
