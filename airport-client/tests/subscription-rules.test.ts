import assert from "node:assert/strict";
import test from "node:test";
import { clashResolveRule } from "../src/lib/clash-rules.ts";
import { normalizeSubscription } from "../src/lib/subscription-normalize.ts";
import { openRuleEntries, saveRuleEntries } from "../src/lib/route-rules.ts";
import { mergeProfileRuleSets } from "../src/lib/profile-routing.ts";

const nodes = [{ type: "socks", tag: "N1", server: "127.0.0.1", server_port: 1081 }];
const converter = async () => JSON.stringify({ outbounds: nodes });

test("无修改保存、编辑、删除、新增均不改变复杂规则的位置", () => {
  const raw = [
    { domain: "a.com", port: [443], outbound: "direct" },
    { domain: "a.com", action: "reject" },
    { domain: ["b.com", "c.com"], outbound: "direct" },
    { port: 53, outbound: "direct", action: "route" },
  ];
  const entries = openRuleEntries(raw);
  const edited = entries.flatMap(entry => (entry.editable ? [{ ...entry.editable }] : []));
  assert.deepEqual(saveRuleEntries(entries, edited), raw);
  edited[0].value = "new.com";
  const saved = saveRuleEntries(entries, edited);
  assert.deepEqual(saved[0], raw[0]);
  assert.deepEqual(saved[1], { domain: ["new.com"], action: "reject" });
  assert.deepEqual(saved[2], raw[2]);
  assert.deepEqual(saveRuleEntries(entries, [edited[1]]), [raw[0], raw[2], raw[3]]);
  assert.equal(
    saveRuleEntries(entries, [...edited, { id: "new", type: "port", value: "80", policy: "direct" }]).length,
    5
  );
});

test("内置规则集同名时不覆盖订阅定义，全局模式仍保留 DNS 引用的定义", () => {
  const provider = { type: "inline", tag: "geoip-cn", rules: [{ ip_cidr: ["1.1.1.0/24"] }] };
  const route = { rule_set: [provider] };
  const injected = mergeProfileRuleSets(
    route,
    [{ rule_set: ["geoip-cn"], outbound: "direct" }],
    [{ type: "remote", tag: "geoip-cn", url: "https://example.com/cn.srs" }]
  );
  assert.deepEqual(route.rule_set[0], provider);
  assert.equal(route.rule_set[1].tag, "geoip-cn-1");
  assert.deepEqual(injected[0].rule_set, ["geoip-cn-1"]);
  mergeProfileRuleSets(route, [], []);
  assert.equal(route.rule_set.length, 2);
});

test("sing-box JSON/YAML 都保留规则，非法完整配置不回退为节点", async () => {
  const source = { outbounds: nodes, route: { rules: [{ domain: ["a.com"], action: "reject" }] } };
  const converted = JSON.parse(
    await normalizeSubscription(JSON.stringify(source), async () => {
      throw Error("must not convert");
    })
  );
  assert.deepEqual(converted.route, source.route);
  await assert.rejects(
    normalizeSubscription(JSON.stringify({ outbounds: [nodes[0], nodes[0]] }), converter),
    /BadTags/
  );
});

test("Clash 转换保留策略组和规则顺序，包括 MATCH 与 GEOIP", async () => {
  const source = `proxies: []
proxy-groups:
  - name: Proxy
    type: select
    proxies: [N1, DIRECT]
rules:
  - DOMAIN,example.com,REJECT
  - GEOIP,CN,DIRECT
  - MATCH,Proxy
`;
  const result = JSON.parse(await normalizeSubscription(source, converter));
  assert.deepEqual(result.route.rules[0], { domain: ["example.com"], action: "reject" });
  assert.deepEqual(result.route.rules[1], clashResolveRule());
  assert.equal(result.route.rules[2].rule_set[0], "clashnova-import-geoip-cn");
  assert.deepEqual(result.route.rules[3], { outbound: "Proxy" });
  assert.deepEqual(result.outbounds.find((item: any) => item.tag === "Proxy").outbounds, ["N1", "direct"]);
});

test("策略组成员 REJECT/REJECT-DROP 映射为 block 出站而非拒绝导入", async () => {
  const source = `proxies: []
proxy-groups:
  - name: AdBlock
    type: select
    proxies: [REJECT, DIRECT]
  - name: Drop
    type: select
    proxies: [REJECT-DROP, N1]
    default-selected: REJECT-DROP
rules:
  - MATCH,AdBlock
`;
  const result = JSON.parse(await normalizeSubscription(source, converter));
  const block = result.outbounds.find((item: any) => item.type === "block");
  assert.equal(block.tag, "clashnova-reject");
  assert.deepEqual(result.outbounds.find((item: any) => item.tag === "AdBlock").outbounds, [
    "clashnova-reject",
    "direct",
  ]);
  const drop = result.outbounds.find((item: any) => item.tag === "Drop");
  assert.deepEqual(drop.outbounds, ["clashnova-reject", "N1"]);
  assert.equal(drop.default, "clashnova-reject");
  // In a rule position REJECT still becomes the reject action and does not go through the block
  // outbound (see clash-rules.ts).
  assert.deepEqual(result.route.rules.at(-1), { outbound: "AdBlock" });
});

test("无法转换的 Clash 规则显式报错，不以节点订阅覆盖原配置", async () => {
  await assert.rejects(
    normalizeSubscription("proxies: []\nrules: ['RULE-SET,provider,DIRECT']", converter),
    /subscriptionRuleUnsupported/
  );
});

const mixedClash = {
  proxies: [
    { name: "N1", type: "socks5" },
    { name: "probe-a", type: "ssr" },
    { name: "probe-b", type: "ssr" },
  ],
  "proxy-groups": [
    { name: "🔰国外流量", type: "select", proxies: ["N1", "probe-a", "probe-b", "🚀直接连接"] },
    { name: "⚓其他流量", type: "select", proxies: ["🔰国外流量", "🚀直接连接"] },
    { name: "🚀直接连接", type: "select", proxies: ["DIRECT"] },
  ],
  rules: [
    "DOMAIN-SUFFIX,example.test,🔰国外流量",
    "IP-CIDR,192.168.0.0/16,DIRECT,no-resolve",
    "IP-CIDR6,fc00::/7,DIRECT,no-resolve",
    "GEOIP,CN,DIRECT",
    "MATCH,⚓其他流量",
  ],
};

test("SSR 候选项不阻止混合订阅导入，保留嵌套策略与全部规则并报告排除项", async () => {
  const notices: string[][] = [];
  const result = JSON.parse(
    await normalizeSubscription(JSON.stringify(mixedClash), converter, names => notices.push(names))
  );
  assert.deepEqual(notices, [["probe-a", "probe-b"]]);
  assert.deepEqual(result.outbounds.find((o: any) => o.tag === "🔰国外流量").outbounds, ["N1", "🚀直接连接"]);
  assert.deepEqual(result.outbounds.find((o: any) => o.tag === "⚓其他流量").outbounds, ["🔰国外流量", "🚀直接连接"]);
  assert.deepEqual(result.route.rules.slice(0, 4), [
    { domain_suffix: ["example.test"], outbound: "🔰国外流量" },
    { ip_cidr: ["192.168.0.0/16"], outbound: "direct" },
    { ip_cidr: ["fc00::/7"], outbound: "direct" },
    clashResolveRule(),
  ]);
  assert.deepEqual(result.route.rules[5], { outbound: "⚓其他流量" });
});

test("空策略组与未知目标仍拒绝转换，失效节点的规则保留位置并拦截", async () => {
  for (const members of [[], ["typo"], ["N1", "typo"]]) {
    const source = { ...mixedClash, "proxy-groups": [{ name: "Proxy", type: "select", proxies: members }], rules: [] };
    await assert.rejects(normalizeSubscription(JSON.stringify(source), converter), /subscriptionRuleUnsupported/);
  }
  const source = {
    ...mixedClash,
    "proxy-groups": [{ name: "empty", type: "select", proxies: ["probe-a"] }],
    rules: ["DOMAIN,example.org,empty", "MATCH,probe-a"],
  };
  const result = JSON.parse(await normalizeSubscription(JSON.stringify(source), converter));
  assert.deepEqual(result.route.rules, [{ domain: ["example.org"], action: "reject" }, { action: "reject" }]);
});

test("no-resolve 只接受合法 IP 规则；需要 DNS 时只按原顺序插入一次解析动作", async () => {
  for (const text of [
    "DOMAIN,example.test,DIRECT,no-resolve",
    "IP-CIDR,1.1.1.0/24,DIRECT,typo",
    "MATCH,DIRECT,no-resolve",
  ]) {
    await assert.rejects(
      normalizeSubscription(JSON.stringify({ proxies: [], rules: [text] }), converter),
      /subscriptionRuleUnsupported/
    );
  }
  const rules = [
    "GEOIP,PRIVATE,DIRECT,no-resolve",
    "IP-CIDR,1.1.1.0/24,DIRECT",
    "IP-CIDR6,2001:db8::/32,DIRECT",
    "MATCH,N1",
  ];
  const result = JSON.parse(await normalizeSubscription(JSON.stringify({ proxies: [], rules }), converter));
  assert.deepEqual(result.route.rules[0], { ip_is_private: true, outbound: "direct" });
  assert.deepEqual(result.route.rules[1], clashResolveRule());
  assert.equal(result.route.rules.filter((r: any) => r.action === "resolve").length, 1);
});

test("常见规则转换保留端口范围、通配符、进程正则、源地址与丢弃动作", async () => {
  const rules = [
    "DST-PORT,80/443/8000-9000,N1",
    "SRC-PORT,1024-65535,DIRECT",
    "DOMAIN-WILDCARD,*.example.test,REJECT-DROP",
    "PROCESS-PATH-WILDCARD,/usr/*/client?,N1",
    "PROCESS-PATH-REGEX,/usr/bin/client[0-9]{1,3},N1",
    "UID,1001,DIRECT",
    "GEOIP,CN,REJECT-DROP,src",
    "IP-CIDR,10.0.0.0/8,DIRECT,src,no-resolve",
  ];
  const result = JSON.parse(await normalizeSubscription(JSON.stringify({ proxies: [], rules }), converter));
  assert.deepEqual(result.route.rules[0], { port: [80, 443], port_range: ["8000:9000"], outbound: "N1" });
  assert.deepEqual(result.route.rules[1], { source_port_range: ["1024:65535"], outbound: "direct" });
  assert.deepEqual(result.route.rules[2], {
    domain_regex: ["(?i)^.*\\.example\\.test$"],
    action: "reject",
    method: "drop",
  });
  assert.deepEqual(result.route.rules[3], { process_path_regex: ["^/usr/.*/client.$"], outbound: "N1" });
  assert.deepEqual(result.route.rules[4].process_path_regex, ["/usr/bin/client[0-9]{1,3}"]);
  assert.deepEqual(result.route.rules[5], { user_id: [1001], outbound: "direct" });
  assert.deepEqual(result.route.rules[6], {
    rule_set: ["clashnova-import-geoip-cn"],
    rule_set_ip_cidr_match_source: true,
    action: "reject",
    method: "drop",
  });
  assert.deepEqual(result.route.rules[7], { source_ip_cidr: ["10.0.0.0/8"], outbound: "direct" });
});

test("非法端口、UID、网络、额外选项与空匹配不落盘", async () => {
  for (const rule of [
    "DST-PORT,65536,N1",
    "DST-PORT,90-80,N1",
    "DST-PORT,80/,N1",
    "UID,-1,N1",
    "UID,4294967296,N1",
    "NETWORK,icmp,N1",
    "DOMAIN,,N1",
    "IP-CIDR,10.0.0.0/8,N1,no-resolve,no-resolve",
  ]) {
    await assert.rejects(
      normalizeSubscription(JSON.stringify({ proxies: [], rules: [rule] }), converter),
      /subscriptionRuleUnsupported/,
      rule
    );
  }
});

test("自动收集节点只筛选新增候选，默认选择和 URL-test 参数均保留", async () => {
  const source = {
    proxies: [{ name: "N1" }, { name: "N2" }, { name: "HK-1" }],
    "proxy-groups": [
      {
        name: "Proxy",
        type: "select",
        proxies: ["N1"],
        "include-all-proxies": true,
        filter: "(?i)^hk",
        "default-selected": "HK-1",
      },
      {
        name: "Auto",
        type: "url-test",
        proxies: ["N1", "HK-1"],
        url: "https://example.test/test",
        interval: 3600,
        tolerance: 80,
      },
    ],
    rules: ["MATCH,Proxy"],
  };
  const convert = async () => JSON.stringify({ outbounds: ["N1", "N2", "HK-1"].map(tag => ({ ...nodes[0], tag })) });
  const result = JSON.parse(await normalizeSubscription(JSON.stringify(source), convert));
  assert.deepEqual(
    result.outbounds.find((o: any) => o.tag === "Proxy"),
    { type: "selector", tag: "Proxy", outbounds: ["N1", "HK-1"], default: "HK-1" }
  );
  assert.deepEqual(
    result.outbounds.find((o: any) => o.tag === "Auto"),
    {
      type: "clash-url-test",
      tag: "Auto",
      outbounds: ["N1", "HK-1"],
      url: "https://example.test/test",
      interval: "3600s",
      lazy: true,
      tolerance: 80,
    }
  );
});

test("订阅策略与客户端保留名称冲突时重命名且同步规则引用", async () => {
  const source = {
    proxies: [],
    "proxy-groups": [
      { name: "select", type: "select", proxies: ["direct"] },
      { name: "direct", type: "select", proxies: ["N1", "DIRECT"] },
    ],
    rules: ["MATCH,select"],
  };
  const result = JSON.parse(await normalizeSubscription(JSON.stringify(source), converter));
  assert.deepEqual(result.outbounds.find((o: any) => o.tag === "clashnova-group-select").outbounds, [
    "clashnova-group-direct",
  ]);
  assert.deepEqual(result.outbounds.find((o: any) => o.tag === "clashnova-group-direct").outbounds, ["N1", "direct"]);
  assert.deepEqual(result.route.rules, [{ outbound: "clashnova-group-select" }]);
});

test("循环引用、无效探测周期与无法等价转换的策略参数被提前拒绝", async () => {
  for (const groups of [
    [{ name: "A", type: "select", proxies: ["A", "N1"] }],
    [
      { name: "A", type: "select", proxies: ["B"] },
      { name: "B", type: "select", proxies: ["A", "N1"] },
    ],
    [{ name: "A", type: "url-test", proxies: ["N1"], interval: -1 }],
    [{ name: "A", type: "url-test", proxies: ["N1"], tolerance: -1 }],
    [{ name: "A", type: "select", proxies: ["N1"], "disable-udp": true }],
    [{ name: "A", type: "load-balance", proxies: ["N1"], strategy: "invalid" }],
  ])
    await assert.rejects(
      normalizeSubscription(JSON.stringify({ proxies: [], "proxy-groups": groups }), converter),
      /subscriptionRuleUnsupported/
    );
});

test("只有 providers 的完整配置也必须校验规则，不能回退为只有节点", async () => {
  await assert.rejects(
    normalizeSubscription(JSON.stringify({ "proxy-providers": {}, rules: ["RULE-SET,remote,N1"] }), converter),
    /subscriptionRuleUnsupported/
  );
});

test("AND/OR/NOT 嵌套规则保留逻辑、动作和 no-resolve", async () => {
  const source = {
    proxies: [],
    rules: [
      "AND,((DOMAIN-SUFFIX,example.test),(OR,((DST-PORT,443),(NOT,((NETWORK,udp)))))),N1",
      "AND,((IP-CIDR,10.0.0.0/8),(NETWORK,tcp)),REJECT,no-resolve",
    ],
  };
  const result = JSON.parse(await normalizeSubscription(JSON.stringify(source), converter));
  assert.deepEqual(result.route.rules[0], {
    type: "logical",
    mode: "and",
    rules: [
      { domain_suffix: ["example.test"] },
      {
        type: "logical",
        mode: "or",
        rules: [{ port: [443] }, { type: "logical", mode: "and", rules: [{ network: ["udp"] }], invert: true }],
      },
    ],
    outbound: "N1",
  });
  assert.equal(result.route.rules[1].action, "reject");
  assert.equal(result.route.rules.length, 2);
  for (const invalid of [
    "AND,((NETWORK,tcp)(DST-PORT,80)),N1",
    "OR,((NETWORK,tcp),),N1",
    "NOT,((NETWORK,tcp),(DST-PORT,80)),N1",
    "AND,((UNKNOWN,value)),N1",
  ])
    await assert.rejects(
      normalizeSubscription(JSON.stringify({ proxies: [], rules: [invalid] }), converter),
      /subscriptionRuleUnsupported/
    );
});

test("无策略组的订阅也不能静默丢掉转换失败的节点", async () => {
  const notices: string[][] = [];
  await normalizeSubscription(
    JSON.stringify({
      proxies: [
        { name: "N1", type: "socks5" },
        { name: "Broken", type: "unknown" },
      ],
    }),
    converter,
    names => notices.push(names)
  );
  assert.deepEqual(notices, [["Broken"]]);
});

test("组合 IP 规则不能以提前 DNS 解析改变短路语义", async () => {
  await assert.rejects(
    normalizeSubscription(
      JSON.stringify({ proxies: [], rules: ["AND,((DOMAIN,example.test),(IP-CIDR,10.0.0.0/8)),N1"] }),
      converter
    ),
    /require explicit no-resolve/
  );
});

test("清理默认代理不会把直连提升为新默认项", async () => {
  const result = JSON.parse(
    await normalizeSubscription(
      JSON.stringify({
        ...mixedClash,
        "proxy-groups": [
          { name: "Empty", type: "select", proxies: ["probe-a", "DIRECT"] },
          { name: "Main", type: "select", proxies: ["probe-a", "DIRECT", "N1"] },
        ],
        rules: ["DOMAIN,blocked.test,Empty", "MATCH,Main"],
      }),
      converter
    )
  );
  assert.equal(result.outbounds.find((o: any) => o.tag === "Main").default, "N1");
  assert.equal(result.route.rules[0].action, "reject");
});
