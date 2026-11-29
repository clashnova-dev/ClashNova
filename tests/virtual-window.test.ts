import assert from "node:assert/strict";
import test from "node:test";
import { virtualWindow } from "../src/lib/virtual-window.ts";

test("large lists keep the rendered range bounded to viewport plus overscan", () => {
  const range = virtualWindow(10000, 320000, 640, 40);
  assert.equal(range.start, 7996);
  assert.equal(range.end, 8020);
  assert.equal(range.before + (range.end - range.start) * 40 + range.after, 400000);
});
test("shrinking a filtered list clamps a previously deep scroll position", () => {
  assert.deepEqual(virtualWindow(2, 30000, 640, 40), { start: 0, end: 2, before: 0, after: 0 });
  assert.deepEqual(virtualWindow(0, 30000, 640, 40), { start: 0, end: 0, before: 0, after: 0 });
});
test("end of list and negative overscroll never expose an invalid row", () => {
  assert.deepEqual(virtualWindow(100, 100000, 400, 40), { start: 86, end: 100, before: 3440, after: 0 });
  assert.deepEqual(virtualWindow(100, -80, 400, 40), { start: 0, end: 14, before: 0, after: 3440 });
});
