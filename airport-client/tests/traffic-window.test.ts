import assert from "node:assert/strict";
import test from "node:test";
import { trafficWindow } from "../src/lib/traffic-window.ts";

test("traffic history uses elapsed seconds, leaving gaps and expiring old samples", () => {
  const slots = trafficWindow([
    { ageMs: 10, down: 1024, up: 32 },
    { ageMs: 5100, down: 500, up: 0 },
    { ageMs: 59999, down: 60, up: 0 },
    { ageMs: 60000, down: 99999, up: 0 },
    { ageMs: -1, down: 99999, up: 0 },
  ]);
  assert.equal(slots.length, 60);
  assert.equal(slots[59].down, 1024);
  assert.equal(slots[58].down, 0);
  assert.equal(slots[54].down, 500);
  assert.equal(slots[0].down, 60);
});

test("repeated reads do not append points and a new session has no old peaks", () => {
  const points = [{ ageMs: 150, down: 1000, up: 0 }, { ageMs: 900, down: 5, up: 0 }];
  assert.equal(trafficWindow(points)[59].down, 1000);
  assert.deepEqual(trafficWindow(points), trafficWindow(points));
  assert(trafficWindow([]).every(point => point.down === 0 && point.up === 0));
  assert(trafficWindow(points.map(point => ({ ...point, ageMs: point.ageMs + 60000 })))
    .every(point => point.down === 0));
});
