import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import { once } from "node:events";
import { normalizeSubscription } from "../src/lib/subscription-normalize.ts";
import { expandClashProviders, providerRefreshInterval } from "../src/lib/clash-providers.ts";

const converter = async (raw: string) =>
  JSON.stringify({
    outbounds: JSON.parse(raw)
      .proxies.filter((p: any) => p.type !== "ssr")
      .map((p: any) => ({ type: "socks", tag: p.name, server: p.server ?? "127.0.0.1", server_port: p.port ?? 1080 })),
  });
const node = (name: string) => ({ name, type: "socks5", server: "127.0.0.1", port: 1080 });

test("远程节点集合在转换前展开，use/include-all-providers/filter 与原文保留", async () => {
  const source = {
    "proxy-providers": {
      remote: {
        type: "http",
        url: "https://example.test/nodes",
        interval: 600,
        header: { Authorization: ["Bearer example"] },
      },
    },
    "proxy-groups": [
      {
        name: "proxy",
        type: "fallback",
        use: ["remote"],
        filter: "(?i)hk",
        url: "https://example.test/204",
        interval: 90,
        timeout: 2500,
        "expected-status": 204,
      },
    ],
    rules: ["MATCH,proxy"],
  };
  const before = JSON.stringify(source);
  let requests = 0;
  const raw = await normalizeSubscription(before, converter, undefined, async request => {
    requests++;
    assert.equal(request.interval, 600);
    assert.equal(request.headers.Authorization, "Bearer example");
    return JSON.stringify({ proxies: [node("HK"), node("US")] });
  });
  const config = JSON.parse(raw);
  assert.equal(requests, 1);
  assert.equal(JSON.stringify(source), before);
  const group = config.outbounds.find((o: any) => o.tag === "proxy");
  assert.equal(group.type, "clash-fallback");
  assert.deepEqual(group.outbounds, ["HK"]);
  assert.equal(group.timeout, "2500ms");
  assert.equal(group.expected_status, "204");
  assert.deepEqual(config.route.rules, [{ outbound: "proxy" }]);
});

test("集合重名节点隔离，inline 与本地节点按各自范围展开", async () => {
  const source = {
    proxies: [node("same")],
    "proxy-providers": {
      A: { type: "inline", payload: [node("same")] },
      B: { type: "inline", payload: [node("same")] },
    },
    "proxy-groups": [
      { name: "all", type: "load-balance", "include-all": true, strategy: "round-robin" },
      { name: "remote", type: "select", "include-all-providers": true },
      { name: "local", type: "select", "include-all-proxies": true },
    ],
  };
  const config = JSON.parse(await normalizeSubscription(JSON.stringify(source), converter));
  assert.deepEqual(config.outbounds.find((o: any) => o.tag === "all").outbounds, ["same", "A:same", "B:same"]);
  assert.deepEqual(config.outbounds.find((o: any) => o.tag === "remote").outbounds, ["A:same", "B:same"]);
  assert.deepEqual(config.outbounds.find((o: any) => o.tag === "local").outbounds, ["same"]);
});

test("远程规则集合支持 domain/ipcidr/classical 与引用顺序、no-resolve", async () => {
  const source = {
    proxies: [node("n")],
    "rule-providers": {
      domains: { type: "http", url: "https://example.test/domains", behavior: "domain" },
      ips: { type: "inline", behavior: "ipcidr", payload: ["192.0.2.0/24", "2001:db8::/32"] },
      classic: { type: "inline", behavior: "classical", payload: ["DOMAIN-KEYWORD,ads", "DST-PORT,8000-9000"] },
    },
    rules: [
      "DOMAIN,first.test,DIRECT",
      "RULE-SET,domains,n",
      "RULE-SET,ips,DIRECT,no-resolve",
      "RULE-SET,classic,REJECT-DROP",
      "MATCH,n",
    ],
  };
  const config = JSON.parse(
    await normalizeSubscription(
      JSON.stringify(source),
      converter,
      undefined,
      async () => "payload:\n  - '+.example.com'\n  - '*.example.net'\n  - exact.test\n"
    )
  );
  assert.equal(config.route.rules.length, 9);
  assert.deepEqual(config.route.rules[1], { domain_suffix: ["example.com"], outbound: "n" });
  assert.equal(config.route.rules[4].ip_cidr[0], "192.0.2.0/24");
  assert.ok(!config.route.rules.some((r: any) => r.action === "resolve"));
  assert.equal(config.route.rules[6].method, "drop");
  assert.deepEqual(config.route.rules.at(-1), { outbound: "n" });
});

test("负载均衡三种策略与 hash-key 正确保留，非法策略仍报错", async () => {
  for (const strategy of ["round-robin", "consistent-hashing", "sticky-sessions"]) {
    const config = JSON.parse(
      await normalizeSubscription(
        JSON.stringify({
          proxies: [node("n")],
          "proxy-groups": [
            {
              name: "balance",
              type: "load-balance",
              proxies: ["n"],
              strategy,
              ...(strategy !== "round-robin" ? { "hash-key": "in-user" } : {}),
            },
          ],
        }),
        converter
      )
    );
    assert.equal(config.outbounds.find((o: any) => o.tag === "balance").strategy, strategy);
  }
  await assert.rejects(
    normalizeSubscription(
      JSON.stringify({
        proxies: [node("n")],
        "proxy-groups": [
          { name: "bad", type: "load-balance", proxies: ["n"], strategy: "round-robin", "hash-key": "in-user" },
        ],
      }),
      converter
    )
  );
});

test("provider 网络错误或损坏配置使整个导入失败，不输出缺少规则的配置", async () => {
  const source = {
    "proxy-providers": { r: { type: "http", url: "https://example.test/p" } },
    "proxy-groups": [{ name: "g", type: "select", use: ["r"] }],
  };
  for (const loader of [
    async () => {
      throw Error("offline");
    },
    async () => "<html>bad</html>",
    async () => "proxies: [null]",
  ]) {
    await assert.rejects(normalizeSubscription(JSON.stringify(source), converter, undefined, loader));
  }
  await assert.rejects(
    expandClashProviders(
      {
        "rule-providers": { r: { type: "http", url: "https://example.test/r", format: "mrs", behavior: "domain" } },
        rules: ["RULE-SET,r,DIRECT"],
      },
      async () => "binary"
    )
  );
});

test("真实 HTTP fixture 的集合更新会替换旧快照，不改变订阅源", async () => {
  let version = "old";
  const server = createServer((req, res) => {
    assert.equal(req.headers.authorization, "Bearer fixture");
    res.setHeader("Content-Type", "application/yaml");
    res.end(JSON.stringify({ proxies: [node(version)] }));
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const url = `http://127.0.0.1:${(server.address() as any).port}/provider`;
    const source = JSON.stringify({
      "proxy-providers": { r: { type: "http", url, header: { Authorization: ["Bearer fixture"] }, interval: 1 } },
      "proxy-groups": [{ name: "g", type: "load-balance", use: ["r"] }],
      rules: ["MATCH,g"],
    });
    const load = async ({ url, headers }: any) => {
      const response = await fetch(url, { headers });
      return response.text();
    };
    assert.equal(JSON.parse(await normalizeSubscription(source, converter, undefined, load)).outbounds[0].tag, "old");
    version = "new";
    assert.equal(JSON.parse(await normalizeSubscription(source, converter, undefined, load)).outbounds[0].tag, "new");
    assert.equal(providerRefreshInterval(source), 1000);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test("自动更新取最短有效 provider 周期，禁用周期不会触发计时器", () => {
  assert.equal(
    providerRefreshInterval(
      '{"proxy-providers":{"a":{"type":"http","interval":300}},"rule-providers":{"b":{"type":"http","interval":60}}}'
    ),
    60000
  );
  assert.equal(providerRefreshInterval('{"proxy-providers":{"a":{"type":"http","interval":0}}}'), 0);
  assert.equal(providerRefreshInterval("invalid"), 0);
});

test("非法健康检查参数在保存前拒绝", async () => {
  for (const extra of [
    { url: "file:///tmp/probe" },
    { "expected-status": "200-100" },
    { "expected-status": 600 },
    { lazy: "false" },
    { timeout: -1 },
  ]) {
    await assert.rejects(
      normalizeSubscription(
        JSON.stringify({
          proxies: [node("n")],
          "proxy-groups": [{ name: "g", type: "fallback", proxies: ["n"], ...extra }],
        }),
        converter
      )
    );
  }
});

test("URI/Base64 provider 在原规则中展开，名称前缀和 detour 引用同步更新", async () => {
  const source = {
    "proxy-providers": {
      remote: { type: "http", url: "https://example.test/nodes", override: { "additional-prefix": "R-" } },
    },
    "proxy-groups": [{ name: "Proxy", type: "select", use: ["remote"] }],
    rules: ["MATCH,Proxy"],
  };
  for (const raw of [
    "trojan://password@127.0.0.1:443#node",
    Buffer.from("trojan://password@127.0.0.1:443#node").toString("base64"),
  ]) {
    const converted = JSON.stringify({
      outbounds: [
        { type: "socks", tag: "node", server: "127.0.0.1", server_port: 1080, detour: "base" },
        { type: "socks", tag: "base", server: "127.0.0.1", server_port: 1081 },
      ],
    });
    const result = JSON.parse(
      await normalizeSubscription(
        JSON.stringify(source),
        async input => {
          assert.equal(input, raw);
          return converted;
        },
        undefined,
        async () => raw
      )
    );
    assert.equal(result.outbounds.find((o: any) => o.tag === "R-node").detour, "R-base");
    assert.deepEqual(result.outbounds.find((o: any) => o.tag === "Proxy").outbounds, ["R-node", "R-base"]);
    assert.deepEqual(result.route.rules, [{ outbound: "Proxy" }]);
  }
});
test("MRS 请求保留行为与压缩大小限制，解码结果按域名语义展开", async () => {
  const source = {
    proxies: [node("n")],
    "rule-providers": {
      remote: { type: "http", url: "https://example.test/a.mrs", format: "mrs", behavior: "domain", "size-limit": 10 },
    },
    rules: ["RULE-SET,remote,n", "MATCH,DIRECT"],
  };
  const result = JSON.parse(
    await normalizeSubscription(JSON.stringify(source), converter, undefined, async request => {
      assert.equal(request.format, "mrs");
      assert.equal(request.behavior, "domain");
      assert.equal(request.sizeLimit, 10);
      return JSON.stringify({ behavior: "domain", payload: ["example.test", ".example.test", "*.other.test"] });
    })
  );
  assert.deepEqual(result.route.rules[0], { domain: ["example.test"], outbound: "n" });
  assert.deepEqual(result.route.rules[1], { domain_suffix: [".example.test"], outbound: "n" });
  assert.equal(result.route.rules[2].domain_regex[0], "(?i)^.*\\.other\\.test$");
});

test("33 个规则集合可以展开，超过 128 个才拒绝", async () => {
  const providers = Object.fromEntries(
    Array.from({ length: 33 }, (_, i) => [
      "r" + i,
      { type: "inline", behavior: "domain", payload: ["rule" + i + ".test"] },
    ])
  );
  const source = {
    proxies: [node("n")],
    "proxy-groups": [{ name: "g", type: "select", proxies: ["n"] }],
    "rule-providers": providers,
    rules: [...Object.keys(providers).map(name => `RULE-SET,${name},g`), "MATCH,DIRECT"],
  };
  const result = JSON.parse(await normalizeSubscription(JSON.stringify(source), converter));
  assert.equal(result.route.rules.length, 34);
  assert.deepEqual(result.route.rules[0], { domain: ["rule0.test"], outbound: "g" });
  const tooMany = Object.fromEntries(
    Array.from({ length: 129 }, (_, i) => ["r" + i, { type: "inline", behavior: "domain", payload: ["x.test"] }])
  );
  await assert.rejects(
    normalizeSubscription(JSON.stringify({ ...source, "rule-providers": tooMany, rules: ["MATCH,DIRECT"] }), converter),
    (error: Error) => error.message.includes("too many providers")
  );
});
