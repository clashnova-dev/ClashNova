import { defineStore } from "pinia";
import { ref } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { readClientSetting, writeClientSetting } from "../lib/settings-store";
import { customRuleDue, parseCustomRuleSets, type CustomRuleSet } from "../lib/custom-rule-sets";
import { useCoreStore } from "./core";
import { customRuleSource } from "../lib/custom-rule-source";
import { isNative } from "../lib/platform";
export const useCustomRulesStore = defineStore("customRules", () => {
  const entries = ref<CustomRuleSet[]>([]),
    ready = ref(false),
    working = ref(false),
    error = ref("");
  let timer: ReturnType<typeof setTimeout> | undefined,
    stopped = false,
    generation = 0;
  async function load() {
    if (ready.value) return;
    entries.value = await readClientSetting("customRuleSets", [], value => {
      try {
        return parseCustomRuleSets(value);
      } catch {
        return null;
      }
    });
    ready.value = true;
  }
  async function save(next: CustomRuleSet[]) {
    if (!ready.value) throw new Error("error.preferencesNotSaved");
    const { useConnectionStore } = await import("./connection");
    await useConnectionStore().commitCustomRuleSets(parseCustomRuleSets(next));
  }
  async function importFile(url?: string, viaProxy = false) {
    if (!isNative) throw new Error("settings.updateDesktopOnly");
    const result = await invoke<{
      source: string;
      size: number;
      digest: string;
      rules?: Record<string, unknown>[];
      text?: string;
    } | null>("import_custom_rules", { url: url || null, viaProxy });
    if (!result) return null;
    const rules = result.rules ?? (await customRuleSource(result.text ?? ""));
    // Even with no active subscription, the real core validates first: a rule that would only
    // error on the next connection must not be stored.
    await invoke("validate_subscription", {
      config: JSON.stringify({
        outbounds: [{ type: "direct", tag: "direct" }],
        route: {
          rule_set: [{ type: "inline", tag: "user-import", rules }],
          rules: [{ rule_set: ["user-import"], outbound: "direct" }],
          final: "direct",
        },
      }),
    });
    return { source: result.source, size: result.size, digest: result.digest, rules };
  }
  async function refresh(id: string) {
    const currentGeneration = generation;
    const before = entries.value.find(x => x.id === id);
    if (!before?.remote) return;
    const data = await importFile(before.source, before.viaProxy);
    // The user may edit or delete the entry while the request is in flight, and a stale response
    // must not overwrite the newer settings.
    if (!data || currentGeneration !== generation || entries.value.find(x => x.id === id) !== before) return;
    const next = entries.value.map(x => (x.id === id ? { ...x, ...data, updatedAt: Date.now() } : x));
    // When the content has not changed only the check time is recorded: the core is not reloaded
    // and no existing connection is interrupted.
    if (data.digest === before.digest && JSON.stringify(data.rules) === JSON.stringify(before.rules))
      await persist(next);
    else await save(next);
    error.value = "";
  }
  function start() {
    stopped = false;
    clearTimeout(timer);
    timer = setTimeout(async () => {
      try {
        if (!working.value && !useCoreStore().busy) {
          working.value = true;
          for (const entry of entries.value.filter(x => customRuleDue(x, Date.now()))) {
            if (stopped || useCoreStore().busy) break;
            try {
              await refresh(entry.id);
            } catch (e) {
              error.value = e instanceof Error ? e.message : String(e);
            }
          }
        }
      } finally {
        working.value = false;
        if (!stopped) start();
      }
    }, 300000);
  }
  function stop() {
    stopped = true;
    generation++;
    clearTimeout(timer);
  }
  async function persist(next: CustomRuleSet[]) {
    const clean = parseCustomRuleSets(next);
    await writeClientSetting("customRuleSets", clean);
    entries.value = clean;
  }
  return { entries, ready, working, error, load, save, importFile, refresh, start, stop, persist };
});
