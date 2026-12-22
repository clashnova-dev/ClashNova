import assert from "node:assert/strict";
import test from "node:test";
import { normalizeSubscription } from "../src/lib/subscription-normalize.ts";
import { selectSubscriptionStrategy, subscriptionStrategies } from "../src/lib/subscription-strategies/index.ts";
import { providerRefreshInterval } from "../src/lib/clash-providers.ts";
const node = { type: "socks", tag: "N1", server: "127.0.0.1", server_port: 1080 };
const convert = async () => JSON.stringify({ outbounds: [node] });
test("策略选择按实际内容，共享语法复用，已识别配置失败不回退", async () => {
  assert.equal(new Set(subscriptionStrategies.map(s => s.id)).size, 4);
  for (const [raw, id] of [
    [JSON.stringify({ outbounds: [node] }), "sing-box"],
    ["proxies: []", "clash"],
    ["[Proxy]\nN1=socks5,127.0.0.1,1080", "client-ini"],
    ["trojan://p@127.0.0.1:443#N1", "share-links"],
  ])
    assert.equal(selectSubscriptionStrategy(raw).strategy.id, id);
  let calls = 0;
  await assert.rejects(
    normalizeSubscription('{"outbounds": "invalid"}', async () => {
      calls++;
      return convert();
    }),
    /subscriptionNoOutbounds/
  );
  await assert.rejects(
    normalizeSubscription("[Proxy]\nN1=invalid,127.0.0.1,1080", async () => {
      calls++;
      return convert();
    }),
    /subscriptionRuleUnsupported/
  );
  assert.equal(calls, 0);
});
test("QX 远程节点、资源筛选、远程规则原策略与 force-policy，保留刷新周期", async () => {
  const source = `[policy]\nstatic=Proxy,resource-tag-regex=^Airport,server-tag-regex=^HK\n[server_remote]\nhttps://example.test/nodes,tag=Airport,update-interval=300\nhttps://example.test/disabled,enabled=false\n[filter_remote]\nhttps://example.test/rules,tag=rules\nhttps://example.test/forced,force-policy=Proxy\n[filter_local]\nfinal,Proxy`;
  const calls: string[] = [];
  const result = JSON.parse(
    await normalizeSubscription(source, convert, undefined, async r => {
      calls.push(r.url);
      if (r.url.endsWith("/nodes"))
        return "trojan=127.0.0.1:443,password=fixture,tag=HK\ntrojan=127.0.0.1:443,password=fixture,tag=US";
      if (r.url.endsWith("/rules")) return "# comment\nhost-wildcard,*.example.test,direct";
      return "host,forced.test,unknown-original";
    })
  );
  assert.deepEqual(result.outbounds.find((n: any) => n.tag === "Proxy").outbounds, ["HK"]);
  assert.equal(result.route.rules[0].outbound, "direct");
  assert.deepEqual(result.route.rules[1], { domain: ["forced.test"], outbound: "Proxy" });
  assert.equal(calls.length, 3);
  assert.equal(providerRefreshInterval(source), 300000);
  await assert.rejects(
    normalizeSubscription(source, convert, undefined, async () => {
      throw Error("offline");
    }),
    /offline/
  );
});
test("Surge policy-path、RULE-SET、DOMAIN-SET 复用 provider，不丢路由顺序", async () => {
  const source =
    "[Proxy Group]\nProxy=select,policy-path=https://example.test/nodes\n[Rule]\nDOMAIN,first.test,DIRECT\nRULE-SET,https://example.test/rules,Proxy\nDOMAIN-SET,https://example.test/domains,REJECT\nFINAL,Proxy";
  const result = JSON.parse(
    await normalizeSubscription(source, convert, undefined, async r =>
      r.url.endsWith("/nodes")
        ? "N1=socks5,127.0.0.1,1080"
        : r.url.endsWith("/rules")
          ? "DOMAIN-SUFFIX,example.test"
          : "#.comment\n+.ads.test"
    )
  );
  assert.deepEqual(result.route.rules, [
    { domain: ["first.test"], outbound: "direct" },
    { domain_suffix: ["example.test"], outbound: "Proxy" },
    { domain_suffix: ["ads.test"], action: "reject" },
    { outbound: "Proxy" },
  ]);
});
test("Clash SUB-RULE 保持嵌套、MATCH 局部终止及返回主规则的顺序", async () => {
  const source = {
    proxies: [],
    rules: ["SUB-RULE,(NETWORK,tcp),web", "MATCH,DIRECT"],
    "sub-rules": {
      web: ["DOMAIN,a.test,N1", "SUB-RULE,(DST-PORT,443),secure", "DOMAIN,b.test,REJECT"],
      secure: ["MATCH,N1", "DOMAIN,unreachable.test,REJECT"],
    },
  };
  const result = JSON.parse(await normalizeSubscription(JSON.stringify(source), convert));
  assert.equal(result.route.rules.length, 4);
  assert.deepEqual(result.route.rules[1], {
    type: "logical",
    mode: "and",
    rules: [{ network: ["tcp"] }, { port: [443] }],
    outbound: "N1",
  });
  assert.equal(result.route.rules[2].action, "reject");
  assert.deepEqual(result.route.rules[3], { outbound: "direct" });
  source["sub-rules"].secure = ["SUB-RULE,(NETWORK,tcp),web"];
  await assert.rejects(normalizeSubscription(JSON.stringify(source), convert), /cyclic/);
});
test("URI provider 常用覆盖映射为真实出站字段", async () => {
  const source = {
    "proxy-providers": {
      p: {
        type: "http",
        url: "https://example.test/nodes",
        override: { tfo: true, udp: false, sni: "new.test", "skip-cert-verify": false, "dialer-proxy": "DIRECT" },
      },
    },
    "proxy-groups": [{ name: "Proxy", type: "select", use: ["p"] }],
  };
  const result = JSON.parse(
    await normalizeSubscription(
      JSON.stringify(source),
      async () =>
        JSON.stringify({
          outbounds: [
            {
              ...node,
              type: "trojan",
              password: "fixture",
              tls: { enabled: true, insecure: true, server_name: "old.test" },
            },
          ],
        }),
      undefined,
      async () => "trojan://fixture@127.0.0.1:443#N1"
    )
  );
  const actual = result.outbounds.find((o: any) => o.tag === "N1");
  assert.equal(actual.network, "tcp");
  assert.equal(actual.tcp_fast_open, true);
  assert.equal(actual.detour, "direct");
  assert.deepEqual(actual.tls, { enabled: true, insecure: false, server_name: "new.test" });
});

test("子规则可引用远程规则集，并与主规则共用一次下载", async () => {
  const source = {
    proxies: [],
    "rule-providers": {
      domains: { type: "http", url: "https://example.test/rules", behavior: "domain", format: "text" },
    },
    rules: ["SUB-RULE,(NETWORK,tcp),web", "RULE-SET,domains,REJECT", "MATCH,DIRECT"],
    "sub-rules": { web: ["RULE-SET,domains,N1"] },
  };
  let calls = 0;
  const result = JSON.parse(
    await normalizeSubscription(JSON.stringify(source), convert, undefined, async () => {
      calls++;
      return "+.example.test";
    })
  );
  assert.equal(calls, 1);
  assert.deepEqual(result.route.rules[0], {
    type: "logical",
    mode: "and",
    rules: [{ network: ["tcp"] }, { domain_suffix: ["example.test"] }],
    outbound: "N1",
  });
  assert.equal(result.route.rules[1].action, "reject");
});

test("QX Reality、ALPN、公钥 pin 和 UoT 版本严格映射，不丢弃安全参数", async () => {
  const key = "A".repeat(43);
  const source = `[server_local]\nvless=127.0.0.1:443,uuid=00000000-0000-4000-8000-000000000001,over-tls=true,reality-base64-pubkey=${key},reality-hex-shortid=abcd,tls-alpn=02683208687474702f312e31,tag=Reality\nsocks5=127.0.0.1:443,over-tls=true,udp-over-tcp=sp.v1,tls-pubkey-sha256=${"ab".repeat(32)},tag=SOCKS`;
  const result = JSON.parse(await normalizeSubscription(source, convert));
  const [reality, socks] = result.outbounds;
  assert.deepEqual(reality.tls.alpn, ["h2", "http/1.1"]);
  assert.equal(reality.tls.reality.public_key, key);
  assert.equal(reality.tls.reality.short_id, "abcd");
  assert.equal(socks.type, "socks-tls");
  assert.deepEqual(socks.udp_over_tcp, { enabled: true, version: 1 });
  assert.equal(socks.tls.certificate_public_key_sha256[0], Buffer.alloc(32, 0xab).toString("base64"));
  for (const [invalid, bad] of [
    [source.replace("sp.v1", "true"), "SOCKS"],
    [source.replace("shortid=abcd", "shortid=abc"), "Reality"],
    [source.replace("tls-alpn=02683208687474702f312e31", "tls-alpn=0468"), "Reality"],
  ]) {
    const skipped: string[] = [];
    const cfg = JSON.parse(await normalizeSubscription(invalid, convert, names => skipped.push(...names)));
    assert.deepEqual(skipped, [bad]);
    assert.equal(
      cfg.outbounds.some((o: any) => o.tag === bad),
      false
    );
    assert.equal(cfg.outbounds.filter((o: any) => o.server).length, 1);
  }
  await assert.rejects(
    normalizeSubscription("[Proxy]\nSS=ss,127.0.0.1,443,aes-128-gcm,fixture,obfs=wss,alpn=h2", convert),
    /subscriptionRuleUnsupported/
  );
});
