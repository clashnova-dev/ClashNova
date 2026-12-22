import { unsupportedClash as unsupported } from "./clash-rules.ts";

type Config = Record<string, any>;
type Entry = { text: string; line: number; section: string };
const protocols = new Set([
  "ss",
  "shadowsocks",
  "vmess",
  "vless",
  "trojan",
  "http",
  "https",
  "socks5",
  "socks5-tls",
  "hysteria2",
  "hy2",
  "tuic",
  "tuic-v5",
  "anytls",
]);

// Surge's and Loon's positional arguments share CSV tokenisation with Quantumult X's key-value
// nodes, so a comma or an equals sign inside a password must not be cut off.
export function subscriptionFields(text: string): string[] {
  const fields: string[] = [];
  let value = "",
    quote = "",
    escaped = false;
  for (const char of text) {
    if (escaped) {
      value += "\\" + char;
      escaped = false;
      continue;
    }
    if (quote && char === "\\") {
      escaped = true;
      continue;
    }
    if (char === quote) {
      value += char;
      quote = "";
      continue;
    }
    if (!quote && (char === '"' || char === "'")) {
      value += char;
      quote = char;
      continue;
    }
    if (!quote && char === ",") {
      fields.push(value.trim());
      value = "";
    } else value += char;
  }
  if (quote || escaped) throw unsupported("unterminated subscription field");
  fields.push(value.trim());
  return fields;
}
export function unquote(value: string): string {
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))
    return value.slice(1, -1).replace(/\\([\\"'])/g, "$1");
  return value;
}
function assignment(text: string): [string, string] {
  const index = text.indexOf("=");
  if (index < 1) throw unsupported("expected name=value");
  return [unquote(text.slice(0, index).trim()), unquote(text.slice(index + 1).trim())];
}
export function parameters(values: string[], line: number): { positional: string[]; fields: Map<string, string> } {
  const positional: string[] = [],
    fields = new Map<string, string>();
  for (const value of values) {
    // A positional argument may end in base64 padding, so only identifier=value counts as an
    // attribute.
    if (/^[a-z][\w-]*\s*=.+/i.test(value) && !/^[^=]+={1,2}$/.test(value)) {
      const [key, content] = assignment(value);
      if (fields.has(key.toLowerCase())) throw unsupported(`line ${line}: duplicate ${key}`);
      fields.set(key.toLowerCase(), content);
    } else positional.push(unquote(value));
  }
  return { positional, fields };
}
class InvalidProxy extends Error {
  tag: string;
  constructor(tag: string, line: number, detail: string) {
    super(unsupported(`line ${line}: ${detail}`).message);
    this.tag = tag;
  }
}
function nodeEntry(entry: Entry): Config {
  const [left, right] = assignment(entry.text);
  const parts = subscriptionFields(right);
  const quantum =
    entry.section === "server_local" || (protocols.has(left.toLowerCase()) && /^\[?[^,]+:\d+$/.test(parts[0]));
  const type = quantum ? left.toLowerCase() : parts.shift()!.toLowerCase();
  const { positional, fields } = parameters(parts, entry.line);
  const take = (...keys: string[]) => {
    for (const key of keys)
      if (fields.has(key)) {
        const value = fields.get(key)!;
        fields.delete(key);
        return value;
      }
    return undefined;
  };
  const tag = quantum ? take("tag") : left;
  const fail = (key: string): never => {
    throw new InvalidProxy(tag ?? "", entry.line, key);
  };
  const bool = (...keys: string[]) => {
    const value = take(...keys);
    if (value == null) return undefined;
    if (!/^(true|false)$/i.test(value)) return fail(keys[0]);
    return value.toLowerCase() === "true";
  };
  const number = (value: string | undefined, name: string, max = 65535) => {
    if (!value || !/^\d+$/.test(value) || Number(value) > max) return fail(name);
    return Number(value);
  };
  if (!protocols.has(type)) return fail(`unsupported protocol ${type}`);
  let server: string, port: number;
  if (quantum) {
    const address = positional.shift() ?? "";
    const match = /^(?:\[([^\]]+)\]|([^:]+)):(\d+)$/.exec(address);
    if (!match) return fail("server address");
    server = match[1] ?? match[2];
    port = number(match[3], "port");
  } else {
    server = positional.shift() ?? "";
    port = number(positional.shift(), "port");
  }
  if (!server || !port) return fail("server/port");
  const aliases: Record<string, string> = {
    ss: "shadowsocks",
    https: "http",
    socks5: "socks",
    "socks5-tls": "socks",
    hy2: "hysteria2",
    "tuic-v5": "tuic",
  };
  if (!tag) return fail("missing tag");
  const node: Config = { type: aliases[type] ?? type, tag, server: server.replace(/^\[|\]$/g, ""), server_port: port };
  if (node.type === "shadowsocks" || node.type === "vmess") {
    const method =
      take("encrypt-method", "method") ?? positional.shift() ?? (node.type === "vmess" ? "auto" : undefined);
    const password = take("password", "username", "uuid") ?? positional.shift();
    if (!password || !method) return fail("credentials");
    if (node.type === "shadowsocks") Object.assign(node, { method, password });
    else
      Object.assign(node, {
        uuid: password,
        security: method === "chacha20-poly1305" ? "chacha20-ietf-poly1305" : method,
        alter_id: number(take("alterid", "alter-id") ?? "0", "alterId"),
        ...(bool("vmess-aead") === false ? { alter_id: 64 } : {}),
      });
  } else if (node.type === "http" || node.type === "socks") {
    const username = take("username") ?? positional.shift(),
      password = take("password") ?? positional.shift();
    if (username != null) node.username = username;
    if (password != null) node.password = password;
    if (node.type === "socks") node.version = "5";
  } else {
    const secret =
      take(node.type === "vless" || node.type === "tuic" ? "uuid" : "password", "auth") ?? positional.shift();
    if (!secret) return fail("credentials");
    node[node.type === "vless" || node.type === "tuic" ? "uuid" : "password"] = secret;
    if (node.type === "vless") {
      const flow = take("flow");
      if (flow) node.flow = flow;
    }
    if (node.type === "tuic") {
      node.password = take("password") ?? positional.shift();
      if (!node.password) return fail("password");
      const congestion = take("congestion-controller");
      if (congestion) node.congestion_control = congestion;
    }
  }
  if (node.type === "hysteria2") {
    const up = take("upload-bandwidth", "up"),
      down = take("download-bandwidth", "down");
    if (up != null) node.up_mbps = number(up, "upload-bandwidth");
    if (down != null) node.down_mbps = number(down, "download-bandwidth");
  }
  const uot = take("udp-over-tcp");
  if (uot != null) {
    if (!["shadowsocks", "socks"].includes(node.type)) return fail("udp-over-tcp");
    // QX's true is the old SSR-python extension and must not be taken for sing-box's UoT v2.
    const versions: Record<string, number> = quantum ? { "sp.v1": 1, "sp.v2": 2, false: 2 } : { true: 2, false: 2 };
    if (!(uot in versions)) return fail("udp-over-tcp version");
    node.udp_over_tcp = { enabled: uot !== "false", version: versions[uot] };
  }
  if (positional.length) return fail("extra positional arguments");
  const fastOpen = bool("tfo", "fast-open");
  if (fastOpen != null) node.tcp_fast_open = fastOpen;
  const udp = bool("udp", "udp-relay");
  if (udp === false && node.type !== "http") node.network = "tcp";
  const detour = take("underlying-proxy");
  if (detour) node.detour = detour === "DIRECT" ? "direct" : detour;
  let obfs = take("obfs", "obfs-name");
  if (node.type === "hysteria2" && obfs === "salamander") {
    const password = take("obfs-password");
    if (!password) return fail("obfs-password");
    node.obfs = { type: "salamander", password };
    obfs = undefined;
  }
  let transport = take("transport");
  if (["vmess", "vless"].includes(node.type) && obfs === "http") transport = "http";
  if (bool("ws") === true || obfs === "ws" || obfs === "wss") transport = "ws";
  if (transport && !["tcp", "ws", "http"].includes(transport)) return fail("transport");
  let tls = bool("tls", "over-tls");
  tls ??=
    ["trojan", "hysteria2", "tuic", "anytls"].includes(node.type) ||
    ["https", "socks5-tls"].includes(type) ||
    ["wss", "over-tls"].includes(obfs ?? "");
  const skipVerify = bool("skip-cert-verify"),
    verify = bool("tls-verification"),
    tls13 = bool("tls13");
  const sni = take("sni", "tls-name", "tls-host"),
    obfsHost = take("obfs-host"),
    host = take("host"),
    path = take("ws-path", "path", "obfs-uri") ?? "/";
  if (tls && node.type === "socks") {
    if (udp === true && !node.udp_over_tcp?.enabled) return fail("SOCKS over TLS UDP requires udp-over-tcp");
    node.type = "socks-tls";
    if (!node.udp_over_tcp?.enabled) node.network = "tcp";
  }
  if (transport && transport !== "tcp" && !["vmess", "vless", "trojan", "shadowsocks"].includes(node.type))
    return fail("transport for this protocol");
  if (tls) {
    node.tls = {
      enabled: true,
      insecure: skipVerify ?? (verify == null ? false : !verify),
      ...(sni || obfsHost ? { server_name: sni ?? obfsHost } : {}),
      ...(tls13 && !quantum ? { min_version: "1.3" } : {}),
    };
    const alpn = take("alpn"),
      alpnHex = take("tls-alpn");
    if (alpn && alpnHex) return fail("duplicate ALPN");
    if (alpn) node.tls.alpn = alpn.split(/[;|]/);
    if (alpnHex) {
      const hex = alpnHex.replace(/:/g, "");
      if (!/^(?:[\da-f]{2})+$/i.test(hex)) return fail("tls-alpn");
      const bytes = Uint8Array.from(hex.match(/../g)!, v => parseInt(v, 16)),
        protocols: string[] = [];
      for (let i = 0; i < bytes.length;) {
        const length = bytes[i++];
        if (!length || i + length > bytes.length) return fail("tls-alpn");
        protocols.push(new TextDecoder("utf-8", { fatal: true }).decode(bytes.slice(i, i + length)));
        i += length;
      }
      node.tls.alpn = protocols;
    }
    const fingerprint = take("client-fingerprint"),
      publicKey = take("reality-base64-pubkey", "public-key"),
      shortID = take("reality-hex-shortid", "short-id");
    if (fingerprint) node.tls.utls = { enabled: true, fingerprint };
    if (publicKey) {
      if (!/^[A-Za-z0-9_-]{43}=?$/.test(publicKey) || (shortID && !/^(?:[\da-f]{2}){0,8}$/i.test(shortID)))
        return fail("Reality key");
      node.tls.reality = { enabled: true, public_key: publicKey.replace(/=$/, ""), short_id: shortID ?? "" };
      node.tls.utls ??= { enabled: true, fingerprint: "chrome" };
    } else if (shortID) return fail("Reality short-id without public key");
    const pin = take("tls-pubkey-sha256");
    if (pin) {
      const hex = pin.replace(/:/g, "");
      if (!/^[\da-f]{64}$/i.test(hex)) return fail("tls-pubkey-sha256");
      if (!node.tls.insecure)
        node.tls.certificate_public_key_sha256 = [
          btoa(String.fromCharCode(...hex.match(/../g)!.map(v => parseInt(v, 16)))),
        ];
    }
  } else if (skipVerify != null || verify != null || tls13 || sni) return fail("TLS options without TLS");
  if (obfs && !["ws", "wss", "over-tls", "http", "tls", "none"].includes(obfs)) return fail("obfs");
  if (node.type === "shadowsocks" && obfs && obfs !== "none") {
    if (obfs === "over-tls") return fail("Shadowsocks over TLS");
    node.plugin = transport === "ws" ? "v2ray-plugin" : "obfs-local";
    node.plugin_opts =
      transport === "ws"
        ? `mode=websocket;host=${obfsHost ?? host ?? server};path=${path}${tls ? ";tls" : ""}`
        : `obfs=${obfs};obfs-host=${obfsHost ?? server};obfs-uri=${path}`;
    if (
      tls &&
      (skipVerify === true ||
        verify === false ||
        sni ||
        tls13 ||
        node.tls?.alpn ||
        node.tls?.utls ||
        node.tls?.reality ||
        node.tls?.certificate_public_key_sha256)
    )
      return fail("v2ray-plugin TLS override");
    delete node.tls;
  } else if (node.type === "shadowsocks" && (tls || (transport && transport !== "tcp"))) {
    return fail("Shadowsocks TLS/transport requires an obfs plugin");
  } else if (transport && transport !== "tcp") {
    node.transport = {
      type: transport,
      path,
      ...(transport === "ws"
        ? host || obfsHost
          ? { headers: { Host: host ?? obfsHost } }
          : {}
        : { host: [host ?? obfsHost ?? server] }),
    };
    const headers = take("ws-headers");
    if (headers) {
      if (transport !== "ws") return fail("ws-headers");
      node.transport.headers ??= {};
      for (const item of headers.split("|")) {
        const i = item.indexOf(":");
        if (i <= 0) return fail("ws-headers");
        node.transport.headers[item.slice(0, i).trim()] = item.slice(i + 1).trim();
      }
    }
  } else if (obfs === "http" || obfs === "tls") return fail("obfs for this protocol");
  // Only a node's display and speed-test metadata is ignored. An unknown transport option has to
  // error, rather than silently producing a node that means something else.
  for (const key of ["server_check_url", "test-url", "test-timeout", "tag", "img-url"]) fields.delete(key);
  if (fields.size) return fail(`unsupported option ${fields.keys().next().value}`);
  return node;
}

export function parseClientSubscription(
  raw: string,
  skipped?: Map<string, string>
): { source: Config; outbounds: Config[] } | null {
  if (!isClientSubscriptionText(raw)) return null;
  const lines = raw.replace(/^\uFEFF/, "").split(/\r?\n/);
  const entries: Entry[] = [];
  let section = "proxy";
  for (let index = 0; index < lines.length; index++) {
    const text = lines[index].trim();
    if (!text || /^(#|;|\/\/)/.test(text)) continue;
    const heading = /^\[([^\]]+)\]$/.exec(text);
    if (heading) {
      section = heading[1].toLowerCase();
      continue;
    }
    entries.push({ text, line: index + 1, section });
  }
  const proxyProviders: Config = {},
    ruleProviders: Config = {};
  const resources = new Map<string, string>();
  function remote(url: string, options: Map<string, string>, proxy: boolean): string | null {
    const enabled = options.get("enabled");
    if (enabled != null && !["true", "false"].includes(enabled)) throw unsupported("remote enabled");
    if (enabled === "false") return null;
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw unsupported("remote URL");
    }
    if (!["https:", "http:"].includes(parsed.protocol)) throw unsupported("remote URL");
    const allowed = ["tag", "enabled", "update-interval", "force-policy", "img-url"];
    for (const key of options.keys()) if (!allowed.includes(key)) throw unsupported(`remote option: ${key}`);
    const interval = Number(options.get("update-interval") ?? 86400);
    if (!Number.isSafeInteger(interval) || interval > 604800) throw unsupported("remote interval");
    const providers = proxy ? proxyProviders : ruleProviders;
    const name = `clashnova-${proxy ? "nodes" : "rules"}-${Object.keys(providers).length + 1}`;
    providers[name] = { type: "http", url: parsed.href, interval: Math.max(0, interval) };
    if (proxy) resources.set(name, options.get("tag") ?? name);
    return name;
  }
  // Resources are registered first, so a proxy group earlier in the file can still refer to a
  // server_remote further down.
  for (const entry of entries.filter(e => e.section === "server_remote")) {
    const parts = subscriptionFields(entry.text),
      url = parts.shift()!;
    const { positional, fields } = parameters(parts, entry.line);
    if (positional.length) throw unsupported(`line ${entry.line}: remote arguments`);
    remote(url, fields, true);
  }
  const outbounds: Config[] = [],
    groups: Config[] = [],
    rules: string[] = [];
  for (const entry of entries) {
    if (entry.section === "server_remote") continue;
    if (entry.section === "filter_remote") {
      const parts = subscriptionFields(entry.text),
        url = parts.shift()!;
      const { positional, fields } = parameters(parts, entry.line);
      if (positional.length) throw unsupported(`line ${entry.line}: remote arguments`);
      const name = remote(url, fields, false);
      if (name) {
        Object.assign(ruleProviders[name], {
          behavior: "classical",
          format: "quantumult",
          forcePolicy: fields.get("force-policy"),
        });
        rules.push(`RULE-SET,${name},DIRECT`);
      }
      continue;
    }
    if (["proxy", "server_local"].includes(entry.section)) {
      try {
        outbounds.push(nodeEntry(entry));
      } catch (error) {
        if (!(error instanceof InvalidProxy) || !error.tag || !skipped) throw error;
        skipped.set(error.tag, "invalid proxy options");
      }
    } else if (["proxy group", "proxy-group", "policy"].includes(entry.section)) {
      const [left, right] = assignment(entry.text);
      const parts = subscriptionFields(right);
      const quantum = entry.section === "policy";
      const name = quantum ? parts.shift()! : left,
        type = quantum ? left : parts.shift()!;
      const { positional, fields } = parameters(parts, entry.line);
      const aliases: Record<string, string> = {
        static: "select",
        "url-latency-benchmark": "url-test",
        available: "fallback",
        "round-robin": "load-balance",
      };
      const group: Config = {
        name,
        type: aliases[type] ?? type,
        proxies: positional.map(value => (value === "direct" ? "DIRECT" : value === "reject" ? "REJECT" : value)),
      };
      if (type === "round-robin") group.strategy = "round-robin";
      const resourceFilter = fields.get("resource-tag-regex"),
        nodeFilter = fields.get("server-tag-regex");
      if (resourceFilter != null || nodeFilter != null) {
        let regex: RegExp;
        try {
          regex = new RegExp(resourceFilter ?? ".*");
        } catch {
          throw unsupported("resource-tag-regex");
        }
        group.use = [...resources].filter(([, label]) => regex.test(label)).map(([key]) => key);
        if (resourceFilter == null) group["include-all-proxies"] = true;
        if (nodeFilter != null) group.filter = nodeFilter;
        fields.delete("resource-tag-regex");
        fields.delete("server-tag-regex");
      }
      if (fields.has("policy-path")) {
        const key = remote(fields.get("policy-path")!, new Map(), true);
        group.use = [...(group.use ?? []), key];
        fields.delete("policy-path");
      }
      if (fields.has("policy-regex-filter")) {
        group.filter = fields.get("policy-regex-filter");
        fields.delete("policy-regex-filter");
      }
      if (fields.has("alive-checking")) {
        const value = fields.get("alive-checking");
        if (!["true", "false"].includes(value!)) throw unsupported("alive-checking");
        group.lazy = value === "false";
        fields.delete("alive-checking");
      }
      for (const [key, value] of fields) {
        const mapped: Record<string, string> = {
          "test-url": "url",
          "check-interval": "interval",
          "test-interval": "interval",
        };
        const target = mapped[key] ?? key;
        if (["url", "strategy"].includes(target)) group[target] = value;
        else if (["interval", "tolerance"].includes(target) && /^\d+$/.test(value)) group[target] = Number(value);
        else if (key !== "img-url") throw unsupported(`line ${entry.line}: group option ${key}`);
      }
      groups.push(group);
    } else if (["rule", "filter_local"].includes(entry.section)) {
      const rule = normalizeClientRule(entry.text);
      const parts = rule.split(",");
      if (["RULE-SET", "DOMAIN-SET"].includes(parts[0]) && /^https?:\/\//.test(parts[1] ?? "")) {
        if (parts.length < 3 || parts.length > 4 || (parts[3] && parts[3] !== "no-resolve"))
          throw unsupported("remote rule arguments");
        const key = remote(parts[1], new Map(), false)!;
        Object.assign(ruleProviders[key], {
          behavior: parts[0] === "DOMAIN-SET" ? "domain" : "classical",
          format: "text",
        });
        rules.push(`RULE-SET,${key},${parts.slice(2).join(",")}`);
      } else rules.push(rule);
    } else if (entry.section === "general" && /^(loglevel|log-level|http-listen|socks5-listen)\s*=/i.test(entry.text)) {
      // The listening ports and the interface are managed by the desktop app alone.
    } else throw unsupported(`line ${entry.line}: unsupported section [${entry.section}]`);
  }
  if (!outbounds.length && !Object.keys(proxyProviders).length) throw unsupported("empty client subscription");
  return {
    source: {
      proxies: outbounds.map(node => ({ name: node.tag, type: node.type })),
      "proxy-groups": groups,
      rules,
      "proxy-providers": proxyProviders,
      "rule-providers": ruleProviders,
    },
    outbounds,
  };
}

/** The common rule aliases of QX, Loon and Surge are handled in one place at the entry, keeping
 * the order of the conditions and the policies. */
export function normalizeClientRule(text: string): string {
  const parts = text.split(",").map(v => v.trim());
  const aliases: Record<string, string> = {
    host: "DOMAIN",
    "host-suffix": "DOMAIN-SUFFIX",
    "host-keyword": "DOMAIN-KEYWORD",
    "host-wildcard": "DOMAIN-WILDCARD",
    "ip6-cidr": "IP-CIDR6",
    "dest-port": "DST-PORT",
    "source-port": "SRC-PORT",
    "source-ip": "SRC-IP-CIDR",
    final: "MATCH",
  };
  parts[0] = aliases[parts[0].toLowerCase()] ?? parts[0].toUpperCase();
  let index = parts.length - 1;
  while (["no-resolve", "src"].includes(parts[index])) index--;
  if (["direct", "reject", "reject-drop"].includes(parts[index])) parts[index] = parts[index].toUpperCase();
  return parts.join(",");
}

export function isClientSubscriptionText(raw: string): boolean {
  const lines = raw.replace(/^\uFEFF/, "").split(/\r?\n/);
  const significant = lines.filter(line => line.trim() && !/^\s*(#|;|\/\/)/.test(line));
  return significant.some(
    line =>
      /^\s*\[(proxy|server_local|server_remote|filter_remote|proxy group|proxy-group|policy|general)\]/i.test(line) ||
      /^\s*[^=]+\s*=\s*(ss|shadowsocks|vmess|trojan|vless|http|https|socks5|socks5-tls|hysteria2|hy2|tuic|tuic-v5|anytls)\s*,/i.test(
        line
      ) ||
      /^\s*(shadowsocks|vmess|trojan|vless|http|socks5|hysteria2|tuic|anytls)\s*=.+:\d+\s*,/i.test(line)
  );
}
