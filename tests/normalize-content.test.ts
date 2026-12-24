import assert from "node:assert/strict";
import test from "node:test";
import { normalizeContent, type SubscriptionBackend } from "../app/src/services/normalize-content.ts";
import { parseSingBoxProfile } from "../src/lib/profiles.ts";

const surge =
  "[Proxy]\nNode = trojan, 127.0.0.1, 443, password=example-password, sni=example.test\n" +
  "[Proxy Group]\nProxy = select, Node, DIRECT\n[Rule]\nDOMAIN,example.test,Proxy\nFINAL,DIRECT";

function backend(overrides: Partial<SubscriptionBackend> = {}): SubscriptionBackend {
  return {
    fetch: async () => Promise.reject("no download was expected"),
    convert: async () => Promise.reject("the converter was not expected"),
    validate: async () => {},
    provider: async () => Promise.reject("no provider was expected"),
    load: async () => "null",
    save: async () => {},
    ...overrides,
  };
}

const singBox = (...outbounds: object[]) => JSON.stringify({ outbounds });
const socks = (tag: string, extra: object = {}) => ({
  type: "socks",
  tag,
  server: "127.0.0.1",
  server_port: 1080,
  ...extra,
});
const names = (config: string) => parseSingBoxProfile(config).nodes.map(node => [node.name, node.protocol]);

test("content in another client's format becomes a sing-box profile", async () => {
  const result = await normalizeContent(surge, backend());
  assert.deepEqual(names(result.config), [["Node", "trojan"]]);
  assert.deepEqual(result.skipped, []);
});

test("nodes left out are reported without the credentials a share link carries", async () => {
  const raw = singBox(socks("Working"), socks("vless://secret-uuid@example.test:443", { server_port: 0 }));
  const result = await normalizeContent(raw, backend());
  assert.deepEqual(names(result.config), [["Working", "socks"]]);
  assert.deepEqual(result.skipped, ["… (invalid server_port)"]);
});

test("a node the core rejects is isolated from the rest", async () => {
  // The rejection is a bare message key, which is what the native adapter passes on.
  const validate = async (config: string) => {
    if (config.includes("Broken")) return Promise.reject("native.configInvalid");
  };
  const result = await normalizeContent(singBox(socks("Broken"), socks("Working")), backend({ validate }));
  assert.deepEqual(names(result.config), [["Working", "socks"]]);
  assert.deepEqual(result.skipped, ["Broken (sing-box validation failed)"]);
});
