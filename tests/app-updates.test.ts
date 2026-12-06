import test from "node:test";
import assert from "node:assert/strict";
import {
  defaultUpdateSettings,
  parseUpdateSettings,
  validUpdateResume,
  installPreparedUpdate,
} from "../src/lib/app-updates.ts";
test("update URLs require HTTPS and disallow credentials; mirror directory rejects queries", () => {
  assert.deepEqual(parseUpdateSettings(defaultUpdateSettings), defaultUpdateSettings);
  for (const endpoint of [
    "http://example.test/x",
    "file:///etc/passwd",
    "https://u:p@example.test/x",
    "https://example.test/#x",
  ])
    assert.equal(parseUpdateSettings({ ...defaultUpdateSettings, endpoint }), null);
  assert.equal(parseUpdateSettings({ ...defaultUpdateSettings, downloadBase: "https://example.test/?url=x" }), null);
  assert.ok(parseUpdateSettings({ ...defaultUpdateSettings, endpoint: "https://example.test/latest.json" }));
});
test("failed download/signature check never pauses proxy", async () => {
  const calls: string[] = [];
  await assert.rejects(
    installPreparedUpdate({
      download: async () => {
        throw Error("signature");
      },
      prepare: async () => {
        calls.push("stop");
      },
      install: async () => {
        calls.push("install");
      },
      recover: async () => {
        calls.push("recover");
      },
    })
  );
  assert.deepEqual(calls, []);
});
test("installation failure restores connection after preparation", async () => {
  const calls: string[] = [];
  await assert.rejects(
    installPreparedUpdate({
      download: async () => {
        calls.push("verified");
      },
      prepare: async () => {
        calls.push("stop");
      },
      install: async () => {
        calls.push("install");
        throw Error("installer");
      },
      recover: async () => {
        calls.push("restore");
      },
    })
  );
  assert.deepEqual(calls, ["verified", "stop", "install", "restore"]);
});
test("successful installation respects ordering, and resume intent expires", async () => {
  const calls: string[] = [];
  await installPreparedUpdate({
    download: async () => {
      calls.push("verified");
    },
    prepare: async () => {
      calls.push("stop");
    },
    install: async () => {
      calls.push("install");
    },
    recover: async () => {
      calls.push("restore");
    },
  });
  assert.deepEqual(calls, ["verified", "stop", "install"]);
  assert.ok(validUpdateResume({ connected: true, version: "0.2", at: 100 }, 101));
  assert.equal(validUpdateResume({ connected: true, version: "0.2", at: 100 }, 86400101), false);
  assert.equal(validUpdateResume({ connected: true, version: "0.2", at: 102 }, 101), false);
});
