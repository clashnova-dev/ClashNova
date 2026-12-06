import test from "node:test";
import assert from "node:assert/strict";
import {
  applyCustomRuleSets,
  parseCustomRuleSets,
  customRuleDue,
  type CustomRuleSet,
} from "../src/lib/custom-rule-sets.ts";
import { ruleGroups } from "../src/lib/rule-viewer.ts";
const entry = (patch: Partial<CustomRuleSet> = {}): CustomRuleSet => ({
  id: "one",
  name: "Office",
  enabled: true,
  source: "https://example.test/a.json",
  remote: true,
  size: 50,
  digest: "a".repeat(64),
  updatedAt: 100,
  intervalHours: 1,
  viaProxy: false,
  mode: "route",
  target: "proxy",
  rules: [{ domain_suffix: ["example.test"] }],
  ...patch,
});
const config = () => ({
  outbounds: [{ tag: "direct" }, { tag: "proxy" }],
  route: {
    rule_set: [{ type: "inline", tag: "cn", rules: [{ domain_suffix: ["cn"] }] }],
    rules: [{ rule_set: ["cn"], outbound: "direct" }],
  },
});
test("custom routes precede subscription routing without mutating source; global mode adds no user route", () => {
  const original = config(),
    cfg = structuredClone(original),
    source = entry();
  const applied = applyCustomRuleSets(cfg, [source], true);
  assert.equal(applied.count, 1);
  assert.equal(cfg.route.rules[0].outbound, "proxy");
  assert.deepEqual(original, config());
  assert.equal(applyCustomRuleSets(config(), [source], false).count, 0);
});
test("explicit replacement preserves references and removal restores original on next build", () => {
  const cfg = config(),
    source = entry({ mode: "replace", target: "cn" });
  const result = applyCustomRuleSets(cfg, [source], true);
  assert.deepEqual(cfg.route.rule_set[0].rules, source.rules);
  assert.equal(cfg.route.rules.length, 1);
  assert.deepEqual(cfg.route.rules[0].rule_set, ["cn"]);
  assert.equal(ruleGroups(cfg.route.rules, "direct", 0, 1, 0, result.tags)[0].source, "user");
  const reset = config();
  applyCustomRuleSets(reset, [], true);
  assert.deepEqual(reset, config());
});
test("absent destinations and disabled overrides never change another subscription", () => {
  const cfg = config();
  assert.equal(
    applyCustomRuleSets(
      cfg,
      [entry({ target: "missing" }), entry({ id: "two", mode: "replace", target: "absent" })],
      true
    ).count,
    0
  );
  assert.deepEqual(cfg, config());
  applyCustomRuleSets(cfg, [entry({ mode: "replace", target: "cn", enabled: false })], true);
  assert.deepEqual(cfg, config());
});
test("reserved-looking tag collisions do not overwrite subscription sets", () => {
  const cfg = config();
  cfg.route.rule_set.push({ type: "inline", tag: "clashnova-user-one", rules: [] });
  applyCustomRuleSets(cfg, [entry()], true);
  assert.deepEqual(cfg.route.rules[0].rule_set, ["clashnova-user-one-1"]);
});
test("persistence validates limits, duplicate ids/overrides and update scheduling", () => {
  const input = entry();
  assert.deepEqual(parseCustomRuleSets(JSON.parse(JSON.stringify([input]))), [input]);
  assert.throws(() => parseCustomRuleSets([input, input]));
  assert.throws(() =>
    parseCustomRuleSets([entry({ mode: "replace", target: "cn" }), entry({ id: "two", mode: "replace", target: "cn" })])
  );
  assert.throws(() => parseCustomRuleSets([entry({ intervalHours: -1 })]));
  assert.equal(customRuleDue(input, 3600100), true);
  assert.equal(customRuleDue({ ...input, enabled: false }, 3600100), false);
});
test("user-source labels retain correct builtin/application boundaries", () => {
  const groups = ruleGroups(
    [
      { process_name: ["a"], outbound: "direct" },
      { rule_set: ["u"], outbound: "proxy" },
      { domain_suffix: ["cn"], outbound: "direct" },
      { domain: ["x"], outbound: "proxy" },
    ],
    "proxy",
    1,
    1,
    1,
    ["u"]
  );
  assert.deepEqual(
    groups.map(x => x.source),
    ["application", "user", "builtin", "subscription", "fallback"]
  );
});

test("current proxy follows the subscription primary selector instead of a spare select group", () => {
  const cfg = {
    outbounds: [
      { type: "selector", tag: "overseas", outbounds: ["node-two"], default: "node-two" },
      { type: "selector", tag: "select", outbounds: ["node-one"] },
    ],
    route: { final: "overseas", rules: [] as any[] },
  };
  applyCustomRuleSets(cfg, [entry({ target: "select" })], true);
  assert.equal(cfg.route.rules[0].outbound, "overseas");
});
test("persisted size limits count UTF-8 bytes, not JavaScript characters", () => {
  assert.throws(() => parseCustomRuleSets([entry({ rules: [{ domain: ["测".repeat(600000)] }] })]), /tooLarge/);
});
