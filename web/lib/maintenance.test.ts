import assert from "node:assert/strict";
import { test } from "node:test";
// @ts-expect-error Node's native TypeScript test runner requires the explicit extension.
import { parseMaintenance } from "./maintenanceState.ts";

test("점검 스위치 값을 안전하게 읽는다", () => {
  assert.equal(parseMaintenance(undefined, "기본").on, false);
  assert.equal(parseMaintenance("on", "기본").on, false);
  assert.equal(parseMaintenance({ on: "true" }, "기본").on, false);
  assert.equal(parseMaintenance(true, "기본").on, true);
  const state = parseMaintenance({ on: true, message: " 잠시 쉬어가요 ", until: "2026-12-30T18:00:00+09:00" }, "기본");
  assert.deepEqual([state.on, state.message, state.until], [true, "잠시 쉬어가요", "2026-12-30T18:00:00+09:00"]);
  assert.equal(parseMaintenance({ on: true, until: "아무때나" }, "기본").until, null);
  assert.ok(parseMaintenance({ on: true }, "기본").message.length > 0);
});
