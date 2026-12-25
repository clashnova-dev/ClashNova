// The user's own rule sets (the state half of src/stores/custom-rules.ts in the Tauri shell), kept
// in the preference file. Changing them goes through the connection store, which validates the
// config first and rolls back if the core refuses it.
import { signal } from "nsh";
import { parseCustomRuleSets, type CustomRuleSet } from "../../../src/lib/custom-rule-sets.ts";
import { settings } from "../native.ts";

const key = "customRuleSets";

export const customRuleSets = signal<CustomRuleSet[]>([]);
/** False until the saved sets were read, so no config is built without them. */
export const customRulesReady = signal(false);
export const customRulesError = signal("");

export async function loadCustomRules() {
  let saved: unknown;
  try {
    saved = await settings.get(key);
  } catch (error) {
    customRulesError.set(error instanceof Error ? error.message : String(error));
    return;
  }
  try {
    if (saved != null) customRuleSets.set(parseCustomRuleSets(saved));
  } catch {
    // A file this build cannot read counts as empty, as in the Tauri shell.
  }
  customRulesReady.set(true);
}

/** Writes the sets without touching the running config. */
export async function persistCustomRules(next: CustomRuleSet[]) {
  const clean = parseCustomRuleSets(next);
  await settings.set(key, clean);
  customRuleSets.set(clean);
}
