import { encode, msg } from "../i18n/index.ts";

type Node = Record<string, any>;
export type TlsOptions = {
  fingerprint?: string;
  fragment?: string;
  suites?: string;
  min?: string;
  max?: string;
  alpn?: string;
  early?: string;
};
export type TlsOverrides = Record<string, TlsOptions>;

export class UnsupportedNodeOption extends Error {
  detail: string;
  constructor(detail: string) {
    super(encode(msg("tls.unsupported", { detail })));
    this.detail = detail;
  }
}
function unsupported(detail: string): never {
  throw new UnsupportedNodeOption(detail);
}
function list(value: string | string[]) {
  return [
    ...new Set((Array.isArray(value) ? value : [value]).flatMap(s => String(s).split(/[:,\s]+/)).filter(Boolean)),
  ];
}

export function normalizeTls(node: Node) {
  if (node.finalmask != null) unsupported("finalmask");
  const tls = node.tls;
  if (!tls) return;
  // Xray 的 unsafe 只关闭浏览器指纹模拟，绝不能改写证书校验。
  if (String(tls.utls?.fingerprint).trim().toLowerCase() === "unsafe") {
    if (tls.reality?.enabled) unsupported("REALITY + unsafe");
    delete tls.utls;
  }
  const suites = tls.cipher_suites ?? tls.cipherSuites ?? tls.ciphersuites;
  if (suites != null) {
    const names = list(suites);
    for (const name of names) {
      if (
        !/^TLS_(?:ECDHE_(?:RSA|ECDSA)_WITH_(?:AES_(?:128_CBC_SHA|256_CBC_SHA|128_GCM_SHA256|256_GCM_SHA384)|CHACHA20_POLY1305_SHA256)|AES_128_GCM_SHA256|AES_256_GCM_SHA384|CHACHA20_POLY1305_SHA256)$/.test(
          name
        )
      )
        unsupported(/^TLS_[A-Z0-9_]{1,80}$/.test(name) ? name : "cipher_suites");
    }
    delete tls.cipherSuites;
    delete tls.ciphersuites;
    if (names.length) tls.cipher_suites = names;
    else delete tls.cipher_suites;
  }
}

function setEarly(ws: Node, size: string | number, header?: string) {
  if (!/^\d+$/.test(String(size)) || Number(size) > 65535) unsupported("WS Early Data");
  if (Number(size)) {
    ws.max_early_data = Number(size);
    ws.early_data_header_name = header || ws.early_data_header_name || "Sec-WebSocket-Protocol";
    if (!/^[A-Za-z0-9-]+$/.test(ws.early_data_header_name)) unsupported("WS header");
  } else {
    delete ws.max_early_data;
    delete ws.early_data_header_name;
  }
}

function restoreTransport(node: Node, source: Node) {
  if (source.finalmask != null) unsupported("finalmask");
  if (node.tls?.enabled) {
    const suites = source["cipher-suites"] ?? source.cipherSuites ?? source.ciphersuites ?? source.cipher_suites;
    if (suites) node.tls.cipher_suites = suites;
    // Clash 的 fingerprint 是证书指纹，客户端指纹只读取 client-fingerprint。
    const fp = source["client-fingerprint"] ?? source.fp;
    if (fp && !node.tls.utls) node.tls.utls = { enabled: true, fingerprint: fp };
  }
  const ws = node.transport;
  if (ws?.type !== "ws") return;
  const opts = source["ws-opts"] ?? source;
  const path = String(opts.path ?? source["ws-path"] ?? ws.path ?? "/");
  let early = opts["max-early-data"] ?? source.ed;
  // 只提取 ed，不能重新编码或丢掉其余路径参数。
  const q = path.indexOf("?");
  if (q >= 0) {
    const rest = path
      .slice(q + 1)
      .split("&")
      .filter((part: string) => {
        if (!/^ed=\d+$/i.test(part)) return true;
        early ??= part.slice(3);
        return false;
      });
    ws.path = path.slice(0, q) + (rest.length ? "?" + rest.join("&") : "");
  }
  if (early != null) setEarly(ws, early, opts["early-data-header-name"] ?? source.eh);
  const headers = opts.headers ?? source["ws-headers"];
  const host = headers?.host ?? headers?.Host;
  if (host && !ws.headers?.Host) ws.headers = { ...ws.headers, Host: host };
}

// sidecar 可能跳过无效节点或重命名重复标签，不能按数组下标回填字段。
export async function convertWithTls(
  raw: string,
  convert: (raw: string) => Promise<string>,
  skipped = new Map<string, string>()
) {
  const sources: Node[] | undefined = raw.startsWith('{"proxies":') ? JSON.parse(raw).proxies : undefined;
  // 部分 Clash 生成器把分享链接的备注拼进 network，分隔符最多被编码两次。
  // 只修复明确的 TCP 别名，不能把未知传输降级到 TCP，也不改动 TLS / Reality。
  const tcpAlias = (value: unknown) => typeof value === "string" && /^(?:none$|tcp(?:#|%23|%2523))/i.test(value.trim());
  // 转换器只识别 socks5，SOCKS4 必须显式恢复版本，禁止按 SOCKS5 运行。
  const socks4 = (p: Node) => p.type === "socks4" || p.type === "socks4a";
  const proxies = sources?.map(p => {
    if (socks4(p)) return { ...p, type: "socks5" };
    if (p.type === "vless" && tcpAlias(p.network)) return { ...p, network: "tcp" };
    return p;
  });
  const result = await convert(proxies ? JSON.stringify({ proxies }) : raw);
  function restore(node: Node, source: Node) {
    try {
      if (socks4(source)) {
        if (source.tls || node.type !== "socks") unsupported("SOCKS4 TLS");
        node.version = source.type.slice(5);
        node.network = "tcp";
      }
      const network = sources ? source.network : source.type;
      if (
        ["vless", "vmess", "trojan"].includes(node.type) &&
        network &&
        !(node.type === "vless" && tcpAlias(network)) &&
        !["tcp", "raw", "ws", "http", "h2", "grpc", "httpupgrade", "quic"].includes(String(network).toLowerCase())
      )
        unsupported("transport");
      restoreTransport(node, source);
    } catch (error) {
      if (!(error instanceof UnsupportedNodeOption)) throw error;
      skipped.set(node.tag, error.detail);
    }
  }
  const config = JSON.parse(result);
  if (!Array.isArray(config?.outbounds)) return result;
  if (sources) {
    const proxies = new Map<string, Node>(sources.map((p: Node) => [p.name, p]));
    for (const node of config.outbounds) {
      const proxy = proxies.get(node.tag);
      if (proxy) restore(node, proxy);
    }
  } else {
    let text = raw.trim();
    if (!text.includes("://")) {
      try {
        text = new TextDecoder().decode(
          Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0))
        );
      } catch {
        return result;
      }
    }
    const key = (type: string, server: string, port: number, user: string) =>
      JSON.stringify([type, server.toLowerCase(), port, user]);
    const links = new Map<string, Node[]>();
    for (const line of text.split(/\r?\n/)) {
      if (!/^\s*(vless|trojan):\/\//i.test(line)) continue;
      let url: URL, user: string;
      try {
        url = new URL(line.trim());
        user = decodeURIComponent(url.username);
      } catch {
        continue;
      }
      const id = key(url.protocol.slice(0, -1), url.hostname.replace(/^\[|\]$/g, ""), Number(url.port), user);
      const queue = links.get(id) ?? [];
      const fields: Node = {};
      url.searchParams.forEach((v, k) => (fields[k.toLowerCase()] ??= v));
      fields.fp ??= fields.fingerprint;
      queue.push(fields);
      links.set(id, queue);
    }
    for (const node of config.outbounds) {
      if (!["vless", "trojan"].includes(node.type) || !node.server) continue;
      const source = links.get(key(node.type, node.server, node.server_port, node.uuid ?? node.password))?.shift();
      if (source) restore(node, source);
    }
  }
  return JSON.stringify(config);
}

export function canEditTls(node: Node) {
  return (
    ["vless", "trojan", "vmess"].includes(node.type) &&
    node.tls?.enabled &&
    !node.tls.reality?.enabled &&
    (!node.tls.engine || node.tls.engine === "go")
  );
}

export function effectiveProfile(raw: string, overrides?: TlsOverrides) {
  if (!overrides || !Object.keys(overrides).length) return raw;
  const config = JSON.parse(raw);
  for (const node of config.outbounds) {
    if (!canEditTls(node) || !Object.hasOwn(overrides, node.tag)) continue;
    const opt = overrides[node.tag];
    const tls = node.tls;
    if (opt.fingerprint === "unsafe") delete tls.utls;
    else if (opt.fingerprint) tls.utls = { enabled: true, fingerprint: opt.fingerprint };
    if (opt.fragment) {
      tls.fragment = opt.fragment === "fragment";
      tls.record_fragment = opt.fragment === "record_fragment";
    }
    if (opt.min) tls.min_version = opt.min;
    if (opt.max) tls.max_version = opt.max;
    if (tls.min_version && tls.max_version && tls.min_version > tls.max_version) unsupported("TLS min > max");
    if (opt.alpn) tls.alpn = list(opt.alpn);
    if (opt.suites) {
      if (tls.utls?.enabled || tls.min_version === "1.3") unsupported("cipher_suites + uTLS / TLS 1.3");
      const suites = list(opt.suites);
      if (!suites.length || suites.some(name => !name.startsWith("TLS_ECDHE_"))) unsupported("TLS 1.2 cipher_suites");
      tls.cipher_suites = suites;
    }
    if (opt.early && node.transport?.type === "ws") setEarly(node.transport, opt.early);
    normalizeTls(node);
  }
  return JSON.stringify(config);
}
