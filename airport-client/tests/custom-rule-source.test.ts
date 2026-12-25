import test from "node:test";
import assert from "node:assert/strict";
import { customRuleSource } from "../src/lib/custom-rule-source.ts";

test("Clash YAML preserves exact, suffix, wildcard and Unicode domain matches", async () => {
  assert.deepEqual(
    await customRuleSource("\uFEFF---\r\npayload:\r\n - example.com\r\n - '+.example.org'\r\n - '*.测试.example'\r\n"),
    [{ domain: ["example.com"] }, { domain_suffix: ["example.org"] }, { domain_regex: ["(?i)^.*\\.测试\\.example$"] }]
  );
});
test("text IP sets and decoded MRS preserve IPv4 and IPv6", async () => {
  const expected = [{ ip_cidr: ["192.0.2.0/24"] }, { ip_cidr: ["2001:db8::/32"] }];
  assert.deepEqual(await customRuleSource("# test\r\n192.0.2.0/24\r\n2001:db8::/32"), expected);
  assert.deepEqual(
    await customRuleSource(JSON.stringify({ behavior: "ipcidr", payload: ["192.0.2.0/24", "2001:db8::/32"] })),
    expected
  );
});
test("text domains ignore comments without changing wildcard scope", async () => {
  assert.deepEqual(await customRuleSource("// list\n; comment\n# comment\n+.example.test\nexact.example"), [
    { domain_suffix: ["example.test"] },
    { domain: ["exact.example"] },
  ]);
});
test("classical headless lists retain process, port, logical and no-resolve matchers", async () => {
  const rules = await customRuleSource(
    JSON.stringify({
      behavior: "classical",
      payload: [
        "PROCESS-NAME,Example.exe",
        "DST-PORT,80/443",
        "IP-CIDR,192.0.2.0/24,no-resolve",
        "AND,((DOMAIN-SUFFIX,example.test),(NETWORK,tcp))",
      ],
    })
  );
  assert.deepEqual(rules, [
    { process_name: ["Example.exe"] },
    { port: [80, 443] },
    { ip_cidr: ["192.0.2.0/24"] },
    { type: "logical", mode: "and", rules: [{ domain_suffix: ["example.test"] }, { network: ["tcp"] }] },
  ]);
});
test("malformed and unsupported rows fail the entire import", async () => {
  for (const text of [
    "payload: [",
    "payload: [false]",
    "example.test\n192.0.2.0/24",
    "<html>Forbidden</html>",
    "DOMAIN-SUFFIX,good.test\nMATCH,DIRECT",
    "IP-CIDR,192.0.2.0/24",
    "GEOIP,CN",
    "IN-NAME,mixed-in",
    "DOMAIN-SUFFIX,example.test,REJECT",
    '{"version":3,"rules":[]}',
    '{"payload":[],"proxies":[]}',
  ]) {
    await assert.rejects(customRuleSource(text), undefined, text);
  }
});
test("empty provider is a valid empty set; expansion and source sizes are bounded", async () => {
  assert.deepEqual(await customRuleSource("payload: []"), []);
  await assert.rejects(customRuleSource("测".repeat(600000)), /tooLarge/);
  await assert.rejects(customRuleSource("payload: &rules [*rules]"));
});
test("wildcard-first plain text is not parsed as a YAML alias", async () => {
  assert.deepEqual(await customRuleSource("*.example.test\n+.example.org"), [
    { domain_regex: ["(?i)^.*\\.example\\.test$"] },
    { domain_suffix: ["example.org"] },
  ]);
});

// Validates the conversion against the real core already built on this machine; on another
// platform run prepare:sidecars first.
const { existsSync, mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
const { tmpdir } = await import("node:os");
const { join } = await import("node:path");
const { execFileSync } = await import("node:child_process");
const { fileURLToPath } = await import("node:url");
const triple =
  process.platform === "darwin"
    ? `${process.arch === "arm64" ? "aarch64" : "x86_64"}-apple-darwin`
    : process.platform === "win32"
      ? "x86_64-pc-windows-msvc.exe"
      : `${process.arch === "arm64" ? "aarch64" : "x86_64"}-unknown-linux-gnu`;
const binary = fileURLToPath(new URL(`../src-tauri/binaries/airport-core-${triple}`, import.meta.url));
test("real core validates imported YAML, classical text, MRS and BOM JSON", { skip: !existsSync(binary) }, async () => {
  const directory = mkdtempSync(join(tmpdir(), "clashnova-rule-source-"));
  try {
    const mrs = execFileSync(
      binary,
      ["decode-mrs", "-c", fileURLToPath(new URL("../testdata/custom-rule-ipv4-ipv6.mrs", import.meta.url))],
      { encoding: "utf8", timeout: 10000 }
    );
    for (const raw of [
      mrs,
      "payload: ['+.example.test','*.example.org']",
      "PROCESS-NAME,Example.exe\nIP-CIDR,192.0.2.0/24,no-resolve\nDST-PORT,443",
    ]) {
      const rules = await customRuleSource(raw);
      const file = join(directory, "config.json");
      writeFileSync(
        file,
        JSON.stringify({
          outbounds: [{ type: "direct", tag: "direct" }],
          route: {
            rule_set: [{ type: "inline", tag: "test", rules }],
            rules: [{ rule_set: ["test"], outbound: "direct" }],
            final: "direct",
          },
        })
      );
      execFileSync(binary, ["check", "-c", file], { timeout: 10000, stdio: "pipe" });
    }
    const file = join(directory, "bom.json");
    writeFileSync(file, '\uFEFF{"version":3,"rules":[{"domain":["example.test"]}]}');
    const imported = JSON.parse(
      execFileSync(binary, ["import-rule-set", "-c", file], { encoding: "utf8", timeout: 10000 })
    );
    assert.equal(imported.rules.length, 1);
    const domain = imported.rules[0].domain;
    assert.deepEqual(Array.isArray(domain) ? domain : [domain], ["example.test"]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
