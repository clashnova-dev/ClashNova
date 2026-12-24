import { test } from "node:test";
import assert from "node:assert/strict";
import { AUTOMATIC_NODE_ID, AUTOMATIC_OUTBOUND_TAG } from "../src/lib/automatic-selection.ts";
import { buildProfileConfig, type ProfileChoices } from "../src/lib/profile-config.ts";

const raw = JSON.stringify({
  experimental: { clash_api: { external_controller: "0.0.0.0:9090" } },
  services: [{ type: "example" }],
  outbounds: [
    { type: "selector", tag: "select", outbounds: ["Tokyo", "Osaka"] },
    { type: "socks", tag: "Tokyo", server: "127.0.0.1", server_port: 1080 },
    { type: "socks", tag: "Osaka", server: "127.0.0.1", server_port: 1081 },
    { type: "direct", tag: "direct" },
  ],
  route: { final: "direct", rules: [{ domain: ["example.test"], outbound: "Osaka" }] },
});

const choices = (patch: Partial<ProfileChoices> = {}): ProfileChoices => ({
  raw,
  external: true,
  routeMode: "rule",
  chinaGeosite: false,
  adBlock: false,
  chain: [],
  selectedNode: "Osaka",
  nodes: [
    { id: "Tokyo", agentOnline: true },
    { id: "Osaka", agentOnline: true },
  ],
  customRules: [],
  appPolicies: {},
  allowLan: false,
  proxyPort: 2081,
  ...patch,
});

const build = (patch?: Partial<ProfileChoices>) => JSON.parse(buildProfileConfig(choices(patch)));
const outbound = (config: any, tag: string) => config.outbounds.find((item: any) => item.tag === tag);
/** The rules without the three reserved per-app ones the core always starts with. */
const routed = (config: any) =>
  config.route.rules.filter((item: any) => !item.inbound?.[0]?.startsWith("clashnova-app-"));

test("listens on the chosen port and drops what a subscription must not open", () => {
  const config = build();
  assert.equal(config.experimental, undefined);
  assert.equal(config.services, undefined);
  assert.deepEqual(config.inbounds, [{ type: "mixed", tag: "mixed-in", listen: "127.0.0.1", listen_port: 2081 }]);
  assert.equal(build({ allowLan: true }).inbounds[0].listen, "0.0.0.0");
});

test("the route mode decides the default exit and whether rules apply", () => {
  const rule = build();
  assert.equal(rule.route.final, "direct");
  assert.ok(routed(rule).some((item: any) => item.domain?.includes("example.test")));
  assert.equal(build({ routeMode: "global" }).route.final, "select");
  assert.deepEqual(routed(build({ routeMode: "global" })), []);
  assert.equal(build({ routeMode: "direct" }).route.final, "direct");
});

test("the chosen node is the selector default, and a chain dials hop by hop", () => {
  assert.equal(outbound(build(), "select").default, "Osaka");
  const chained = build({ chain: ["Tokyo", "Osaka"] });
  assert.equal(outbound(chained, "Osaka").detour, "Tokyo");
  assert.equal(outbound(chained, "select").default, "Osaka");
  // A hop that is gone leaves the chain out instead of connecting half of it.
  assert.equal(outbound(build({ chain: ["Missing", "Osaka"] }), "Osaka").detour, undefined);
});

test("automatic selection adds a url test group and app policies come first", () => {
  const config = build({ selectedNode: AUTOMATIC_NODE_ID, appPolicies: { "/usr/bin/curl": "block" } });
  assert.deepEqual(outbound(config, AUTOMATIC_OUTBOUND_TAG).outbounds, ["Tokyo", "Osaka"]);
  assert.equal(outbound(config, "select").default, AUTOMATIC_OUTBOUND_TAG);
  assert.equal(config.route.rules[0].action, "reject");
  assert.ok(config.route.rules[0].process_path_regex.some((item: string) => item.includes("curl")));
});
