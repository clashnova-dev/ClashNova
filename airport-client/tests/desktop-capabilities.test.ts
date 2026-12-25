import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
test('every desktop invoke handler has a generated permission and main-window capability', () => {
  const lib = read('../src-tauri/src/lib.rs');
  const handlers = lib.match(/invoke_handler\(tauri::generate_handler!\[([\s\S]*?)\]\)/)?.[1];
  assert.ok(handlers, 'Tauri invoke handler list must be found');
  const commands = handlers.split(',').map(value => value.trim().split('::').at(-1)).filter(Boolean) as string[];
  const build = read('../src-tauri/build.rs');
  const capabilities = JSON.parse(read('../src-tauri/capabilities/default.json')).permissions;
  for (const command of commands) {
    assert.ok(build.includes(`"${command}"`), `${command} missing from app manifest`);
    assert.ok(capabilities.includes(`allow-${command.replaceAll('_', '-')}`), `${command} denied for main window`);
  }
});
