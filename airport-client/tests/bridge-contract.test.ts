import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { COMMAND_NAMES } from "../src/bridge/contracts/commands.ts";

// Contract consistency: every command in the frontend's contract (COMMAND_NAMES) really has to
// be in the registration list in src-tauri/build.rs. This is what catches a misspelt command name
// on the frontend, or a command the backend retired, before it becomes a runtime "command not
// found".
const buildRs = readFileSync(fileURLToPath(new URL("../src-tauri/build.rs", import.meta.url)), "utf8");
const registered = new Set(Array.from(buildRs.matchAll(/"([a-z0-9_]+)"/g), m => m[1]));

test("every bridge command is registered in src-tauri/build.rs", () => {
  const missing = COMMAND_NAMES.filter(name => !registered.has(name));
  assert.deepEqual(missing, [], `these bridge commands are not registered in build.rs: ${missing.join(", ")}`);
});
