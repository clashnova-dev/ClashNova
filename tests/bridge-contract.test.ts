import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { COMMAND_NAMES } from "../src/bridge/contracts/commands.ts";

// 契约一致性：前端命令契约（COMMAND_NAMES）中的每个命令，都必须在 src-tauri/build.rs
// 的命令注册列表里真实存在。防止前端写错命令名或后端下线命令导致的运行时「command not found」。
const buildRs = readFileSync(fileURLToPath(new URL("../src-tauri/build.rs", import.meta.url)), "utf8");
const registered = new Set(Array.from(buildRs.matchAll(/"([a-z0-9_]+)"/g), m => m[1]));

test("every bridge command is registered in src-tauri/build.rs", () => {
  const missing = COMMAND_NAMES.filter(name => !registered.has(name));
  assert.deepEqual(missing, [], `these bridge commands are not registered in build.rs: ${missing.join(", ")}`);
});
