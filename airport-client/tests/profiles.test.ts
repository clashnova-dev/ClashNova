import assert from "node:assert/strict";
import test from "node:test";
import { existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { parseSingBoxProfile, normalizeLegacyDns } from "../src/lib/profiles.ts";

test("通用 sing-box 配置建立可切换节点与本地直连", () => {
  const raw = JSON.stringify({ outbounds: [
    { type: "socks", tag: "Tokyo", server: "127.0.0.1", server_port: 1081 },
    { type: "socks", tag: "Hong Kong", server: "127.0.0.1", server_port: 1082 },
  ] });
  const parsed = parseSingBoxProfile(raw);
  assert.deepEqual(parsed.nodes.map(node => node.name), ["Tokyo", "Hong Kong"]);
  const outbounds = parsed.config.outbounds as { tag: string; outbounds?: string[] }[];
  assert.deepEqual(outbounds.find(item => item.tag === "select")?.outbounds, ["Tokyo", "Hong Kong"]);
  assert.ok(outbounds.some(item => item.tag === "direct"));
});

test("拒绝重复标签和不支持的格式", () => {
  assert.throws(() => parseSingBoxProfile("proxies: []"), /error\.subscriptionNotSingBox/);
  assert.throws(() => parseSingBoxProfile(JSON.stringify({ outbounds: [
    { type: "socks", tag: "same", server: "127.0.0.1", server_port: 1081 },
    { type: "socks", tag: "same", server: "127.0.0.1", server_port: 1082 },
  ] })), /error\.subscriptionBadTags/);
});

test("保留订阅规则集和原有顺序，迁移旧版地域规则", () => {
  const provider = { tag: "custom", type: "inline", rules: [{ domain_suffix: ["example.com"] }] };
  const { config } = parseSingBoxProfile(JSON.stringify({
    outbounds: [{ type: "socks", tag: "N1", server: "127.0.0.1", server_port: 1081 }],
    route: { final: "direct", rule_set: [provider], rules: [
      { rule_set: "custom", outbound: "direct" },
      { geoip: ["cn"], outbound: "direct" },
      { type: "logical", mode: "and", rules: [{ geosite: ["cn"] }, { port: 443 }], action: "reject" },
    ] },
    dns: { rules: [{ geosite: ["cn"], server: "local" }] },
  }));
  const route = config.route as any;
  assert.deepEqual(route.rule_set[0], provider);
  assert.equal(route.rule_set.length, 3);
  assert.equal(route.final, "direct");
  assert.deepEqual(route.rules[0], { rule_set: "custom", outbound: "direct" });
  assert.deepEqual(route.rules[1], { rule_set: ["clashnova-import-geoip-cn"], outbound: "direct" });
  assert.equal(route.rules[2].rules[0].rule_set[0], "clashnova-import-geosite-cn");
  assert.equal((config.dns as any).rules[0].rule_set[0], "clashnova-import-geosite-cn");
});

test("本地 Clash YAML 转换后可建立 sing-box 节点选择器", (t) => {
  const triple = process.platform === "win32" ? "x86_64-pc-windows-msvc.exe"
    : process.platform === "darwin" ? `${process.arch === "arm64" ? "aarch64" : "x86_64"}-apple-darwin` : process.platform === "linux" ? `${process.arch === "arm64" ? "aarch64" : "x86_64"}-unknown-linux-gnu` : "";
  const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
  const converter = resolve(root, "src-tauri", "binaries", `sing-box-sub-${triple}`);
  if (!triple || !existsSync(converter)) return t.skip("先运行订阅转换器准备脚本");
  const source = resolve(root, "testdata", "example-clash.yaml");
  const outbounds = JSON.parse(execFileSync(converter, [source, "--only-nodes", "--out", "-"], { encoding: "utf8" }));
  const parsed = parseSingBoxProfile(JSON.stringify({ outbounds }));
  assert.deepEqual(parsed.nodes.map(node => node.name), ["Local SOCKS", "Local Trojan"]);
  assert.equal(parsed.nodes[1].protocol, "trojan");
});


test("拒绝把代理节点伪装成直连保留标签", () => {
  assert.throws(() => parseSingBoxProfile(JSON.stringify({ outbounds: [
    { type: "socks", tag: "direct", server: "127.0.0.1", server_port: 1081 },
  ] })), /error\.subscriptionTagDirect/);
});

test("把旧版 dns.servers 转成 sing-box 1.14 新格式(覆盖各协议与端口)", () => {
  const dns: any = {
    servers: [
      { tag: "ali", address: "223.5.5.5" },
      { tag: "ali-5353", address: "223.5.5.5:5353" },
      { tag: "google-dot", address: "tls://dns.google" },
      { tag: "cf-doh", address: "https://1.1.1.1/dns-query", detour: "proxy" },
      { tag: "doh-path", address: "https://doh.example/custom", detour: "proxy" },
      { tag: "doq", address: "quic://dns.adguard.com" },
      { tag: "sys", address: "local" },
      { tag: "dhcp-if", address: "dhcp://en0" },
      { tag: "named", address: "https://dns.google/dns-query", address_resolver: "ali" },
    ],
    rules: [{ domain_suffix: ["a.com"], server: "ali" }],
    final: "cf-doh",
  };
  normalizeLegacyDns(dns);
  assert.deepEqual(dns.servers, [
    { type: "udp", tag: "ali", server: "223.5.5.5" },
    { type: "udp", tag: "ali-5353", server: "223.5.5.5", server_port: 5353 },
    // A host-name server keeps no domain_resolver unless the legacy entry named one.
    { type: "tls", tag: "google-dot", server: "dns.google" },
    { type: "https", tag: "cf-doh", server: "1.1.1.1", detour: "proxy" },
    { type: "https", tag: "doh-path", server: "doh.example", path: "/custom", detour: "proxy" },
    { type: "quic", tag: "doq", server: "dns.adguard.com" },
    { type: "local", tag: "sys" },
    { type: "dhcp", tag: "dhcp-if", interface: "en0" },
    { type: "https", tag: "named", server: "dns.google", domain_resolver: "ali" },
  ]);
  // Rules and final keep their server-tag references.
  assert.equal(dns.final, "cf-doh");
  assert.deepEqual(dns.rules, [{ domain_suffix: ["a.com"], server: "ali" }]);
});

test("折叠旧 fakeip 配置，rcode 服务器迁移后不再保留旧服务器", () => {
  const dns: any = {
    servers: [
      { tag: "dns-local", address: "223.5.5.5" },
      { tag: "fakeip", address: "fakeip" },
      { tag: "rc", address: "rcode://refused" },
    ],
    rules: [{ query_type: ["A", "AAAA"], server: "fakeip" }],
    fakeip: { enabled: true, inet4_range: "198.18.0.0/15", inet6_range: "2001:2::/48" },
  };
  normalizeLegacyDns(dns);
  assert.equal(dns.fakeip, undefined); // top-level block removed.
  assert.deepEqual(dns.servers, [
    { type: "udp", tag: "dns-local", server: "223.5.5.5" },
    { type: "fakeip", tag: "fakeip", inet4_range: "198.18.0.0/15", inet6_range: "2001:2::/48" },
    // What an rcode answers is migrated by the rules, so this only checks the server list.
  ]);
});

test("已是新格式的 dns 配置保持原样", () => {
  const dns = { servers: [{ type: "https", tag: "cf", server: "1.1.1.1" }], final: "cf" };
  const snapshot = JSON.parse(JSON.stringify(dns));
  normalizeLegacyDns(dns);
  assert.deepEqual(dns, snapshot);
});

test("导入订阅解析即把旧 dns 迁移到新格式", () => {
  const raw = JSON.stringify({
    outbounds: [{ type: "socks", tag: "N1", server: "127.0.0.1", server_port: 1081 }],
    dns: { servers: [{ tag: "r", address: "tls://1.1.1.1", detour: "select" }], final: "r" },
  });
  const { config } = parseSingBoxProfile(raw);
  const dns = config.dns as { servers: unknown[] };
  assert.deepEqual(dns.servers, [{ type: "tls", tag: "r", server: "1.1.1.1", detour: "select" }]);
});

test("移除 1.13 已删除的 dns 出站:规则迁移为 hijack-dns,组引用剔除,legacy domain_strategy 剥离", () => {
  const raw = JSON.stringify({
    outbounds: [
      { type: "socks", tag: "N1", server: "127.0.0.1", server_port: 1081, domain_strategy: "prefer_ipv4" },
      { type: "dns", tag: "dns-out" },
      { type: "selector", tag: "pick", outbounds: ["N1", "dns-out"], default: "dns-out" },
    ],
    route: {
      rules: [
        { protocol: "dns", outbound: "dns-out" },
        { port: [53], outbound: "dns-out" },
        { domain_suffix: ["a.com"], outbound: "N1" },
      ],
    },
    dns: {
      servers: [{ type: "udp", tag: "d", server: "223.5.5.5" }],
      rules: [
        { outbound: ["any"], server: "d" },
        { domain_suffix: ["b.com"], server: "d" },
      ],
    },
  });
  const { config } = parseSingBoxProfile(raw);
  const outbounds = config.outbounds as any[];
  assert.ok(!outbounds.some(item => item.type === "dns"));
  const node = outbounds.find(item => item.tag === "N1");
  assert.ok(!("domain_strategy" in node));
  const pick = outbounds.find(item => item.tag === "pick");
  assert.deepEqual(pick.outbounds, ["N1"]);
  assert.ok(!("default" in pick));
  const route = config.route as { rules: any[] };
  assert.deepEqual(route.rules[0], { protocol: "dns", action: "hijack-dns" });
  assert.deepEqual(route.rules[1], { port: [53], action: "hijack-dns" });
  assert.deepEqual(route.rules[2], { domain_suffix: ["a.com"], outbound: "N1" });
  // A DNS rule carrying a legacy outbound entry has no equivalent to migrate to and is dropped;
  // the rest are kept.
  const dns = config.dns as { rules: any[] };
  assert.deepEqual(dns.rules, [{ domain_suffix: ["b.com"], server: "d" }]);
});

test("subscription size uses UTF-8 bytes rather than JavaScript character count", () => {
  const config = {outbounds:[{type:"socks",tag:"node",server:"127.0.0.1",server_port:1081}],description:"x".repeat(710000)};
  assert.equal(parseSingBoxProfile(JSON.stringify(config)).nodes.length,1);
  config.description = "节".repeat(710000);
  const raw = JSON.stringify(config);
  assert.ok(raw.length < 2 * 1024 * 1024);
  assert.throws(() => parseSingBoxProfile(raw),/error\.subscriptionTooLarge/);
});
