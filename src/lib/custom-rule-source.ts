import { parseDocument } from "yaml";
import { expandClashProviders } from "./clash-providers.ts";
import { clashRules } from "./clash-rules.ts";

/** 共用 Clash provider 的通配符、逻辑条件和参数解释，不维护第二套转换规则。 */
export async function customRuleSource(raw: string): Promise<Record<string, unknown>[]> {
  if (new TextEncoder().encode(raw).byteLength > 1536 * 1024) throw new Error("customRules.tooLarge");
  const text = raw.replace(/^\uFEFF/, "").trim();
  if (!text) throw new Error("customRules.invalidFile");
  const contentLines = text
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line && !/^(#|;|\/\/)/.test(line));
  let parsed: unknown;
  // 通配符文本以 * 开头，不能当作 YAML 别名；仅结构化容器进入 YAML 解析器。
  if (/^(?:[\[{]|(?:payload|behavior)\s*:|-\s|---(?:\s|$)|%YAML\s)/.test(contentLines[0] ?? "")) {
    try {
      const document = parseDocument(text, { logLevel: "silent" });
      if (document.errors.length) throw new Error("customRules.invalidFile");
      parsed = document.toJS({ maxAliasCount: 50 });
    } catch {
      throw new Error("customRules.invalidFile");
    }
  }
  let values: unknown[], behavior: unknown;
  if (Array.isArray(parsed)) values = parsed;
  else if (parsed && typeof parsed === "object") {
    const source = parsed as Record<string, unknown>;
    if (!Array.isArray(source.payload) || Object.keys(source).some(k => !["payload", "behavior"].includes(k)))
      throw new Error("customRules.invalidFile");
    values = source.payload;
    behavior = source.behavior;
  } else values = contentLines;
  if (values.length > 100000 || values.some(v => typeof v !== "string" || !v.trim()))
    throw new Error("customRules.invalidFile");
  const lines = (values as string[]).map(v => v.trim());
  const kinds = new Set(
    lines.map(v => (v.includes(",") ? "classical" : /^[0-9a-fA-F:.]+\/\d+$/.test(v) ? "ipcidr" : "domain"))
  );
  if (behavior === undefined) {
    if (kinds.size > 1) throw new Error("customRules.mixedBehavior");
    behavior = kinds.values().next().value ?? "domain";
  }
  if (!["domain", "ipcidr", "classical"].includes(String(behavior))) throw new Error("customRules.invalidFile");
  if (behavior === "domain" && lines.some(v => !/[\p{L}\p{N}_*?]/u.test(v) || !/^[+*?.\p{L}\p{N}_-]+$/u.test(v)))
    throw new Error("customRules.invalidFile");
  const { source } = await expandClashProviders({
    "rule-providers": { user: { type: "inline", behavior, payload: lines } },
    // 纯 IP 集合是无动作匹配器，与原生 SRS 的语义一致。classical 的显式参数原样保留。
    rules: [`RULE-SET,user,DIRECT${behavior === "ipcidr" ? ",no-resolve" : ""}`],
  });
  const rules = clashRules(source.rules, () => "direct");
  // 解析 DNS、引用 Geo 数据库等不能塞进无动作规则集；整份拒绝，不能只丢掉这些行。
  const forbidden = new Set(["action", "geosite", "geoip", "source_geoip", "inbound", "auth_user"]);
  function headless(rule: Record<string, unknown>): Record<string, unknown> {
    if (Object.keys(rule).some(k => forbidden.has(k))) throw new Error("customRules.matcherUnsupported");
    const { outbound: _outbound, ...condition } = rule;
    if (!Object.keys(condition).length) throw new Error("customRules.matcherUnsupported");
    if (Array.isArray(condition.rules)) condition.rules = condition.rules.map(headless);
    return condition;
  }
  return rules.map(headless);
}
