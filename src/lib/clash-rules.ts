import { encode, msg } from "../i18n/index.ts";

type Rule = Record<string, unknown>;
export const unsupportedClash = (detail: string) =>
  new Error(encode(msg("error.subscriptionRuleUnsupported", { detail })));

const fields: Record<string, string> = {
  DOMAIN: "domain",
  "DOMAIN-SUFFIX": "domain_suffix",
  "DOMAIN-KEYWORD": "domain_keyword",
  "DOMAIN-REGEX": "domain_regex",
  "DOMAIN-WILDCARD": "domain_regex",
  "IP-CIDR": "ip_cidr",
  "IP-CIDR6": "ip_cidr",
  "SRC-IP-CIDR": "source_ip_cidr",
  "PROCESS-NAME": "process_name",
  "PROCESS-PATH": "process_path",
  "PROCESS-PATH-REGEX": "process_path_regex",
  "PROCESS-PATH-WILDCARD": "process_path_regex",
  "DST-PORT": "port",
  "SRC-PORT": "source_port",
  NETWORK: "network",
  UID: "user_id",
  GEOSITE: "geosite",
  GEOIP: "geoip",
  "SRC-GEOIP": "source_geoip",
};

function portMatch(field: string, value: string): Rule {
  const ports: number[] = [],
    ranges: string[] = [];
  for (const part of value.split("/")) {
    const match = /^(\d+)(?:-(\d+))?$/.exec(part);
    if (!match) throw unsupportedClash(`port: ${value}`);
    const start = Number(match[1]),
      end = Number(match[2] ?? match[1]);
    if (start < 1 || end > 65535 || start > end) throw unsupportedClash(`port: ${value}`);
    if (start === end) ports.push(start);
    else ranges.push(`${start}:${end}`);
  }
  // 同一类端口字段在 sing-box 中是 OR；不能拆成多个规则改变其他条件的作用域。
  return { ...(ports.length ? { [field]: ports } : {}), ...(ranges.length ? { [`${field}_range`]: ranges } : {}) };
}

export function clashRules(texts: unknown, destination: (name: string) => string): Rule[] {
  if (!Array.isArray(texts)) throw unsupportedClash("rules must be an array");
  const rules: Rule[] = [];
  let resolved = false;
  for (const text of texts) {
    if (typeof text !== "string") throw unsupportedClash(String(text));
    const parts = text.split(",").map(part => part.trim());
    const kind = parts.shift()!;
    const isFinal = kind === "MATCH" || kind === "FINAL";
    const destinationIp = ["IP-CIDR", "IP-CIDR6", "GEOIP"].includes(kind);
    const options = new Set<string>();
    while (parts.length > 2 && ["no-resolve", "src"].includes(parts.at(-1)!)) {
      const flag = parts.pop()!;
      if (!destinationIp || options.has(flag)) throw unsupportedClash(text);
      options.add(flag);
    }
    const policy = parts.pop();
    let field = fields[kind];
    // 正则中的逗号（例如 {1,3}）属于表达式，不能当作策略分隔符。
    const value = parts.join(",");
    if (!policy || (isFinal ? parts.length !== 0 : !field || !value || (!kind.endsWith("REGEX") && parts.length !== 1)))
      throw unsupportedClash(text);
    const action =
      policy === "REJECT"
        ? { action: "reject" }
        : policy === "REJECT-DROP"
          ? { action: "reject", method: "drop" }
          : { outbound: destination(policy) };
    if (isFinal) {
      rules.push(action);
      continue;
    }
    if (options.has("src")) field = `source_${field}`;
    let condition: Rule;
    if (field.endsWith("port")) condition = portMatch(field, value);
    else if (kind === "UID") {
      if (!/^\d+$/.test(value) || Number(value) > 0x7fffffff) throw unsupportedClash(text);
      condition = { user_id: [Number(value)] };
    } else if (kind === "NETWORK") {
      if (!["tcp", "udp"].includes(value.toLowerCase())) throw unsupportedClash(text);
      condition = { network: [value.toLowerCase()] };
    } else if (kind.endsWith("WILDCARD")) {
      const pattern = [...value]
        .map(char => (char === "*" ? ".*" : char === "?" ? "." : char.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")))
        .join("");
      condition = { [field]: [`${kind === "DOMAIN-WILDCARD" ? "(?i)" : ""}^${pattern}$`] };
    } else condition = { [field]: [value] };
    // IP 匹配本身不触发 DNS；仅在原订阅首次需要解析时插入解析动作。
    if (destinationIp && !options.has("src") && !options.has("no-resolve") && !resolved) {
      rules.push({ action: "resolve" });
      resolved = true;
    }
    rules.push({ ...condition, ...action });
  }
  return rules;
}
