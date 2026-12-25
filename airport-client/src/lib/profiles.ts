import { normalizeTls } from "./node-tls.ts";
import { normalizeProfileRules } from "./profile-routing.ts";

export type ProfileNode = {
  id: string;
  name: string;
  region: string;
  host: string;
  port: number;
  protocol: string;
  agentOnline: boolean;
  appliedConfigVersion: number;
  latestConfigVersion: number;
};

type Outbound = {
  type?: string;
  tag?: string;
  server?: string;
  server_port?: number;
  outbounds?: string[];
  default?: string;
};

// sing-box 1.12 reshaped dns.servers and removed the legacy forms in 1.14: a server is now
// {type, server, ...} instead of {address}. An imported subscription written for an older core
// carries the legacy shape, which 1.14+ rejects at startup ("legacy DNS server formats ...
// removed"). Convert it in place so any profile runs on the current core. Ported from the mobile
// SingBoxDnsServer parser (airport-mobile .../config/dns_server.dart) to keep both ends identical.
const DNS_DEFAULT_PORTS: Record<string, number> = { udp: 53, tcp: 53, tls: 853, quic: 853, https: 443, h3: 443 };
const DNS_SCHEME_TYPES: Record<string, string> = {
  udp: "udp",
  tcp: "tcp",
  tls: "tls",
  dot: "tls",
  quic: "quic",
  doq: "quic",
  https: "https",
  doh: "https",
  h3: "h3",
  http3: "h3",
};
// Fake-IP ranges when the removed top-level dns.fakeip block named none; matches tun.rs.
const DNS_FAKEIP_V4 = "198.18.0.0/15";
const DNS_FAKEIP_V6 = "fc00::/18";

function isIpLiteral(host: string): boolean {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(":");
}

// Split "host", "host:port", "[v6]" or "[v6]:port" into its parts; an unbracketed IPv6 address
// (several colons) is treated as a bare host.
function splitDnsHostPort(input: string): { host: string; port?: number } {
  const value = input.trim();
  if (value.startsWith("[")) {
    const end = value.indexOf("]");
    if (end >= 0) {
      const host = value.slice(1, end);
      const tail = value.slice(end + 1);
      const port = tail.startsWith(":") ? Number.parseInt(tail.slice(1), 10) : NaN;
      return { host, port: Number.isInteger(port) ? port : undefined };
    }
  }
  const colon = value.lastIndexOf(":");
  if (colon >= 0 && value.indexOf(":") === colon) {
    const port = Number.parseInt(value.slice(colon + 1), 10);
    if (Number.isInteger(port)) return { host: value.slice(0, colon), port };
  }
  return { host: value, port: undefined };
}

function remoteDnsServer(
  type: string,
  tag: string | undefined,
  host: string,
  port: number | undefined,
  detour: string | undefined,
  domainResolver: string | undefined,
  path: string
): Record<string, unknown> | null {
  if (!host) return null;
  const isIp = isIpLiteral(host);
  const hasDetour = !!detour;
  return {
    type,
    ...(tag ? { tag } : {}),
    server: host,
    ...(port != null && port !== DNS_DEFAULT_PORTS[type] ? { server_port: port } : {}),
    ...(path ? { path } : {}),
    ...(hasDetour ? { detour } : {}),
    ...(!isIp && !hasDetour && domainResolver ? { domain_resolver: domainResolver } : {}),
  };
}

// Convert one legacy `address` string to a 1.14 server object. Returns null for forms with no
// server equivalent (rcode:// and fakeip are handled by the caller; unsupported forms are rejected).
function legacyDnsAddressToServer(
  address: string,
  tag: string | undefined,
  detour: string | undefined,
  domainResolver: string | undefined
): Record<string, unknown> | null {
  const input = address.trim();
  if (!input) return null;
  const lower = input.toLowerCase();
  if (lower === "local" || lower === "system" || lower === "local://")
    return { type: "local", ...(tag ? { tag } : {}) };
  const schemeEnd = input.indexOf("://");
  if (schemeEnd < 0) {
    const { host, port } = splitDnsHostPort(input);
    return remoteDnsServer("udp", tag, host, port, detour, domainResolver, "");
  }
  const scheme = lower.slice(0, schemeEnd);
  let rest = input.slice(schemeEnd + 3);
  if (scheme === "dhcp") {
    const iface = rest.replace(/\//g, "").trim();
    return {
      type: "dhcp",
      ...(tag ? { tag } : {}),
      ...(iface && iface.toLowerCase() !== "auto" ? { interface: iface } : {}),
    };
  }
  const type = DNS_SCHEME_TYPES[scheme];
  if (!type) return null; // the caller handles rcode and fakeip; any other unimplemented address refuses the import
  const hash = rest.indexOf("#");
  if (hash >= 0) rest = rest.slice(0, hash);
  let path = "";
  const slash = rest.indexOf("/");
  const question = rest.indexOf("?");
  let cut = -1;
  if (slash >= 0 && (question < 0 || slash < question)) cut = slash;
  else if (question >= 0) cut = question;
  if (cut >= 0) {
    path = rest.slice(cut);
    rest = rest.slice(0, cut);
  }
  const at = rest.lastIndexOf("@");
  if (at >= 0) rest = rest.slice(at + 1);
  const { host, port } = splitDnsHostPort(rest);
  if (path.startsWith("?")) path = `/dns-query${path}`;
  const keepPath = (type === "https" || type === "h3") && path !== "/dns-query" && path !== "/" ? path : "";
  return remoteDnsServer(type, tag, host, port, detour, domainResolver, keepPath);
}

// Rewrite a profile's legacy dns block to the 1.14 format: convert each `address` server, fold the
// removed top-level `fakeip` block into a {type:"fakeip"} server, and drop the stale block. New-format
// servers and configs without a legacy trace are left untouched.
export function normalizeLegacyDns(dns: unknown): void {
  if (!dns || typeof dns !== "object") return;
  const block = dns as Record<string, any>;
  // Since 1.15 the cache is partitioned per server, so the old switch can simply go.
  delete block.independent_cache;
  const servers = Array.isArray(block.servers) ? (block.servers as Record<string, unknown>[]) : null;
  const fakeip = block.fakeip && typeof block.fakeip === "object" ? block.fakeip : null;
  const hasLegacy =
    !!servers && servers.some(s => s && typeof s === "object" && typeof s.address === "string" && s.type == null);
  if (!hasLegacy && !fakeip) return;
  const v4 = fakeip?.inet4_range ?? DNS_FAKEIP_V4;
  const v6 = fakeip?.inet6_range ?? DNS_FAKEIP_V6;
  if (servers) {
    // An old rcode server answers locally, so it migrates to a predefined action: deleting it and
    // falling back to ordinary DNS would change what it means.
    const rcodes = new Map<string, string>();
    const aliases: Record<string, string> = {
      success: "NOERROR",
      format_error: "FORMERR",
      server_failure: "SERVFAIL",
      name_error: "NXDOMAIN",
      not_implemented: "NOTIMP",
      refused: "REFUSED",
    };
    for (const [index, server] of servers.entries()) {
      if (server?.type == null && typeof server?.address === "string" && /^rcode:\/\//i.test(server.address.trim())) {
        const code = aliases[server.address.trim().slice(8).toLowerCase()];
        if (!code) throw new Error("error.subscriptionNotSingBox");
        rcodes.set(typeof server.tag === "string" && server.tag ? server.tag : String(index), code);
      }
    }
    if (rcodes.size) {
      block.rules = (block.rules ?? []).map((rule: Record<string, any>) => {
        if (!rcodes.has(rule.server)) return rule;
        if (rule.action && rule.action !== "route") throw new Error("error.subscriptionNotSingBox");
        const { server, ...rest } = rule;
        return { ...rest, action: "predefined", rcode: rcodes.get(server) };
      });
      const fallback = block.final || servers[0]?.tag || "0";
      if (rcodes.has(fallback)) {
        block.rules.push({ action: "predefined", rcode: rcodes.get(fallback) });
        delete block.final;
      }
    }
    const out: Record<string, unknown>[] = [];
    for (const server of servers) {
      if (!server || typeof server !== "object") continue;
      if (typeof server.type === "string") {
        out.push(server);
        continue;
      } // already 1.14.
      const address = typeof server.address === "string" ? server.address.trim() : "";
      if (/^rcode:\/\//i.test(address)) continue;
      const tag = typeof server.tag === "string" && server.tag ? server.tag : undefined;
      if (address.toLowerCase() === "fakeip") {
        out.push({ type: "fakeip", ...(tag ? { tag } : {}), inet4_range: v4, inet6_range: v6 });
        continue;
      }
      const detour = typeof server.detour === "string" && server.detour ? server.detour : undefined;
      const domainResolver =
        typeof server.address_resolver === "string" && server.address_resolver ? server.address_resolver : undefined;
      const converted = legacyDnsAddressToServer(address, tag, detour, domainResolver);
      if (!converted) throw new Error("error.subscriptionNotSingBox");
      out.push(converted);
    }
    block.servers = out;
  }
  delete block.fakeip;
}

// sing-box 1.13 removed the legacy `dns` outbound and 1.14 removed the legacy dial-field
// `domain_strategy` and DNS-rule `outbound` items; a profile written for an older core makes the
// current core refuse to start (or abort fatally) both on connect and in the latency probe.
// Migrate what has an equivalent in place and drop what has none.
export function normalizeLegacyOutbounds(config: Record<string, any>): void {
  const outbounds: any[] = Array.isArray(config.outbounds) ? config.outbounds : [];
  const removed = new Set(
    outbounds.filter(item => item && item.type === "dns" && typeof item.tag === "string").map(item => item.tag)
  );
  if (removed.size) config.outbounds = outbounds.filter(item => !(item && item.type === "dns"));
  for (const outbound of config.outbounds ?? []) {
    if (!outbound || typeof outbound !== "object") continue;
    delete outbound.domain_strategy; // Legacy dial field: fatal on 1.14+.
    if (Array.isArray(outbound.outbounds))
      outbound.outbounds = outbound.outbounds.filter((tag: unknown) => !removed.has(tag));
    if (removed.has(outbound.default)) delete outbound.default;
  }
  for (const endpoint of Array.isArray(config.endpoints) ? config.endpoints : []) {
    if (endpoint && typeof endpoint === "object") delete endpoint.domain_strategy;
  }
  if (removed.size && Array.isArray(config.route?.rules)) {
    // The official migration for `dns-out` rules: same matchers, hijack-dns action.
    config.route.rules = config.route.rules.map((rule: any) => {
      if (!rule || typeof rule !== "object" || !removed.has(rule.outbound)) return rule;
      const { outbound: _dropped, ...rest } = rule;
      return { ...rest, action: "hijack-dns" };
    });
  }
  // A DNS rule carrying the removed `outbound` item aborts the core and has no in-place
  // equivalent; dropping it lets those lookups fall back to the final server.
  if (Array.isArray(config.dns?.rules))
    config.dns.rules = config.dns.rules.filter(
      (rule: any) => !(rule && typeof rule === "object" && "outbound" in rule)
    );
}

// Parse the active profile's raw text into a sing-box config object: external profiles go through the
// sing-box profile parser (keeping only its config), native ones are plain JSON.
export function parseProfileConfig(raw: string, external: boolean): any {
  return external ? parseSingBoxProfile(raw).config : JSON.parse(raw);
}

export function parseSingBoxProfile(raw: string): {
  config: Record<string, unknown>;
  nodes: ProfileNode[];
} {
  if (new TextEncoder().encode(raw).byteLength > 2 * 1024 * 1024) throw new Error("error.subscriptionTooLarge");
  let config: Record<string, unknown>;
  try {
    config = JSON.parse(raw);
  } catch {
    throw new Error("error.subscriptionNotSingBox");
  }
  if (!config || typeof config !== "object" || !Array.isArray(config.outbounds))
    throw new Error("error.subscriptionNoOutbounds");
  const outbounds = config.outbounds as Outbound[];
  const tags = new Set<string>();
  for (const outbound of outbounds) {
    if (typeof outbound?.tag !== "string" || !outbound.tag || tags.has(outbound.tag))
      throw new Error("error.subscriptionBadTags");
    normalizeTls(outbound);
    tags.add(outbound.tag);
  }
  const nodes = outbounds
    .filter(
      item =>
        typeof item.server === "string" &&
        item.server &&
        Number.isInteger(item.server_port) &&
        (item.server_port ?? 0) > 0 &&
        (item.server_port ?? 0) <= 65535
    )
    .map(item => ({
      id: item.tag!,
      name: item.tag!,
      region: "nodes.customRegion",
      host: item.server!,
      port: item.server_port!,
      protocol: item.type ?? "common.unknown",
      agentOnline: true,
      appliedConfigVersion: 0,
      latestConfigVersion: 0,
    }));
  if (!nodes.length) throw new Error("error.subscriptionNoNodes");
  if (outbounds.some(item => item.tag === "direct" && item.type !== "direct"))
    throw new Error("error.subscriptionTagDirect");
  if (!tags.has("direct")) outbounds.push({ type: "direct", tag: "direct" });
  const selector = outbounds.find(item => item.tag === "select" && item.type === "selector");
  if (tags.has("select") && !selector) throw new Error("error.subscriptionTagSelect");
  // A subscription's own selector has to keep its members and its default: overwriting it with
  // every node is not allowed.
  if (!selector) {
    outbounds.push({
      type: "selector",
      tag: "select",
      outbounds: nodes.map(node => node.id),
      default: nodes[0].id,
    });
  }
  normalizeLegacyOutbounds(config);
  normalizeProfileRules(config);
  normalizeLegacyDns(config.dns);
  return { config, nodes };
}
