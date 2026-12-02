import { encode, msg } from "../i18n/index.ts";

type Rule = Record<string, unknown>;
// 仅此标记启用 Clash 的解析失败继续匹配语义，原生 resolve 行为保持不变。
export const CLASH_RESOLVE_INBOUND = "clashnova-clash-resolve";
export const clashResolveRule = () => ({ action: "resolve", inbound: [CLASH_RESOLVE_INBOUND] });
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
  "SRC-IP-CIDR6": "source_ip_cidr",
  "IN-USER": "auth_user",
  "IN-NAME": "inbound",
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

// 组合规则的逗号属于子表达式，不能使用普通 split 拆散；保留正则中的转义和字符类。
function logicalCondition(expression: string, depth = 0, noResolve = false): { condition: Rule; resolve: boolean } {
  if (depth > 32 || expression.length > 65536) throw unsupportedClash("logical rule too complex");
  const match = /^(AND|OR|NOT),\s*\((.*)\)$/s.exec(expression.trim());
  if (!match) {
    const parts = expression.split(",").map(part => part.trim());
    const flags: string[] = [];
    while (["no-resolve", "src"].includes(parts.at(-1)!)) flags.unshift(parts.pop()!);
    if (noResolve && ["IP-CIDR", "IP-CIDR6", "GEOIP"].includes(parts[0]) && !flags.includes("no-resolve"))
      flags.push("no-resolve");
    if (["MATCH", "FINAL", "AND", "OR", "NOT"].includes(parts[0])) throw unsupportedClash(expression);
    const converted = clashRules(
      [`${parts.join(",")},DIRECT${flags.length ? `,${flags.join(",")}` : ""}`],
      () => "direct"
    );
    const condition = { ...converted.at(-1)! };
    delete condition.outbound;
    return { condition, resolve: converted.some(rule => rule.action === "resolve") };
  }
  const children: string[] = [];
  const body = match[2];
  let nesting = 0,
    start = -1,
    escaped = false,
    characterClass = false,
    expectingChild = true;
  for (let i = 0; i < body.length; i++) {
    const char = body[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (char === "\\") {
      escaped = true;
      continue;
    }
    if (char === "[") characterClass = true;
    if (char === "]") characterClass = false;
    if (characterClass) continue;
    if (char === "(") {
      if (nesting++ === 0) {
        if (!expectingChild) throw unsupportedClash(expression);
        start = i + 1;
        expectingChild = false;
      }
    } else if (char === ")") {
      if (--nesting < 0) throw unsupportedClash(expression);
      if (!nesting) children.push(body.slice(start, i));
    } else if (!nesting && char === ",") {
      if (expectingChild) throw unsupportedClash(expression);
      expectingChild = true;
    } else if (!nesting && !/\s/.test(char)) throw unsupportedClash(expression);
  }
  if (
    expectingChild ||
    nesting ||
    escaped ||
    characterClass ||
    !children.length ||
    children.length > 256 ||
    (match[1] === "NOT" && children.length !== 1)
  )
    throw unsupportedClash(expression);
  const converted = children.map(child => logicalCondition(child, depth + 1, noResolve));
  return {
    condition: {
      type: "logical",
      mode: match[1] === "OR" ? "or" : "and",
      rules: converted.map(child => child.condition),
      ...(match[1] === "NOT" ? { invert: true } : {}),
    },
    resolve: converted.some(child => child.resolve),
  };
}

export function clashRules(texts: unknown, destination: (name: string) => string): Rule[] {
  if (!Array.isArray(texts)) throw unsupportedClash("rules must be an array");
  const rules: Rule[] = [];
  let resolved = false;
  for (const text of texts) {
    if (typeof text !== "string") throw unsupportedClash(String(text));
    if (/^(AND|OR|NOT),/.test(text)) {
      let expression = text.trim();
      const noResolve = expression.endsWith(",no-resolve");
      if (noResolve) expression = expression.slice(0, -11);
      const separator = expression.lastIndexOf(",");
      const policy = expression.slice(separator + 1).trim();
      if (!policy) throw unsupportedClash(text);
      const { condition, resolve } = logicalCondition(expression.slice(0, separator), 0, noResolve);
      // Clash 组合规则按短路顺序触发 DNS。提前解析会改变同组 no-resolve 的结果，
      // sing-box 无法等价表达这种有副作用的条件，必须拒绝而不是悄悄改变分流。
      if (resolve) throw unsupportedClash("logical destination-IP rules require explicit no-resolve");
      const action = clashRules([`MATCH,${policy}`], destination)[0];
      rules.push({ ...condition, ...action });
      continue;
    }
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
    else if (kind === "IN-USER" || kind === "IN-NAME") {
      const values = value.split("/");
      if (values.some(item => !item)) throw unsupportedClash(text);
      condition = { [field]: values };
    } else if (kind === "UID") {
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
    } else
      condition = {
        [field]: [["DOMAIN", "DOMAIN-SUFFIX", "DOMAIN-KEYWORD"].includes(kind) ? value.toLowerCase() : value],
      };
    // IP 匹配本身不触发 DNS；仅在原订阅首次需要解析时插入解析动作。
    if (destinationIp && !options.has("src") && !options.has("no-resolve") && !resolved) {
      rules.push(clashResolveRule());
      resolved = true;
    }
    rules.push({ ...condition, ...action });
  }
  return rules;
}
