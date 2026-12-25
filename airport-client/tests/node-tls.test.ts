import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { normalizeSubscription } from "../src/lib/subscription-normalize.ts";
import { effectiveProfile } from "../src/lib/node-tls.ts";

const uuid = "00000000-0000-4000-8000-000000000001";
const suite = "TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256";
const link = `vless://${uuid}@127.0.0.1:443?type=ws&security=tls&sni=example.com&host=example.com&path=%2Fws%3Fed%3D2048&fp=unsafe&cipherSuites=${suite}#Test`;
const node = {
  type: "vless",
  tag: "Test",
  server: "127.0.0.1",
  server_port: 443,
  uuid,
  tls: { enabled: true, server_name: "example.com", utls: { enabled: true, fingerprint: "unsafe" } },
  transport: { type: "ws", path: "/ws" },
};
const convert = async () => JSON.stringify({ outbounds: [node] });

test("base64 URI parameters are restored by endpoint, preserving certificate validation", async () => {
  const result = JSON.parse(
    await normalizeSubscription(Buffer.from(link.replace("fp=", "ed=512&fp=")).toString("base64"), convert)
  );
  const out = result.outbounds[0];
  assert.deepEqual(out.tls, { enabled: true, server_name: "example.com", cipher_suites: [suite] });
  assert.equal(out.transport.max_early_data, 512);
  assert.equal(out.transport.early_data_header_name, "Sec-WebSocket-Protocol");
});
test("mixed subscriptions cannot pass TLS parameters to the next node after a skipped link", async () => {
  const other = { ...node, tag: "second", server: "192.0.2.1", tls: { enabled: true } };
  const source = [
    link.replace("127.0.0.1", "192.0.2.1").replace(suite, "TLS_ECDHE_RSA_WITH_AES_256_GCM_SHA384"),
    "ssr://skipped",
    link,
  ].join("\n");
  const result = JSON.parse(
    await normalizeSubscription(source, async () => JSON.stringify({ outbounds: [node, other] }))
  );
  assert.deepEqual(result.outbounds[0].tls.cipher_suites, [suite]);
  assert.deepEqual(result.outbounds[1].tls.cipher_suites, ["TLS_ECDHE_RSA_WITH_AES_256_GCM_SHA384"]);
});
test("Clash certificate fingerprints are not TLS client fingerprints", async () => {
  const raw = JSON.stringify({
    proxies: [
      { type: "vless", name: "Test", server: node.server, port: 443, uuid, tls: true, fingerprint: "ab".repeat(32) },
    ],
  });
  const converted = async () => JSON.stringify({ outbounds: [{ ...node, tls: { enabled: true } }] });
  const profile = await normalizeSubscription(raw, converted);
  assert.equal(JSON.parse(profile).outbounds[0].tls.utls, undefined);
  assert.throws(() => effectiveProfile(profile, { Test: { suites: "TLS_AES_128_GCM_SHA256" } }), /TLS 1.2/);
});
test("unsupported settings fail explicitly without dropping rules or disabling verification", async () => {
  for (const [param, reason] of [
    [{ tls: { ...node.tls, reality: { enabled: true } } }, /REALITY/],
    [{ finalmask: {} }, /finalmask/],
    [{ tls: { ...node.tls, cipher_suites: ["TLS_BOGUS"] } }, /TLS_BOGUS/],
  ] as const) {
    await assert.rejects(
      normalizeSubscription(JSON.stringify({ outbounds: [{ ...node, ...param }] }), convert),
      reason
    );
  }
});
test("bundled converter and sing-box accept equivalent URI and Clash WS + TLS profiles", async t => {
  const os = { darwin: "apple-darwin", win32: "pc-windows-msvc.exe", linux: "unknown-linux-gnu" }[
    process.platform as string
  ];
  const suffix = (process.arch === "arm64" ? "aarch64" : "x86_64") + "-" + os;
  const binary = (name: string) => join("src-tauri", "binaries", name + "-" + suffix);
  if (!existsSync(binary("sing-box-sub")) || !existsSync(binary("airport-core")))
    return t.skip("prepare sidecars first");
  const dir = mkdtempSync(join(tmpdir(), "nova-ws-"));
  try {
    const file = join(dir, "fixture");
    const convertNative = async (text: string) => {
      writeFileSync(file, text);
      return JSON.stringify({
        outbounds: JSON.parse(
          execFileSync(binary("sing-box-sub"), [file, "--only-nodes", "--out", "-"], { encoding: "utf8" })
        ),
      });
    };
    const proxy = {
      type: "vless",
      name: "Test",
      uuid,
      server: "127.0.0.1",
      port: 443,
      tls: true,
      servername: "example.com",
      network: "ws",
      "client-fingerprint": "unsafe",
      "cipher-suites": [suite],
      "ws-opts": {
        path: "/ws",
        headers: { Host: "example.com" },
        "max-early-data": 2048,
        "early-data-header-name": "Sec-WebSocket-Protocol",
      },
    };
    for (const raw of [link, JSON.stringify({ proxies: [proxy] })]) {
      const normalized = await normalizeSubscription(raw, convertNative);
      const out = JSON.parse(normalized).outbounds[0];
      assert.equal(out.tls.insecure, false);
      assert.equal(out.tls.utls, undefined);
      assert.deepEqual(out.tls.cipher_suites, [suite]);
      assert.deepEqual(out.transport, {
        type: "ws",
        path: "/ws",
        headers: { Host: "example.com" },
        max_early_data: 2048,
        early_data_header_name: "Sec-WebSocket-Protocol",
      });
      for (const text of [
        normalized,
        effectiveProfile(normalized, { Test: { fragment: "record_fragment", max: "1.2", early: "0" } }),
      ]) {
        writeFileSync(file, text);
        execFileSync(binary("airport-core"), ["check", "-c", file]);
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
