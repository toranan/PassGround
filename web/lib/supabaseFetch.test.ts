import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error Node's native TypeScript test runner requires the explicit extension.
import { isRestrictedBody } from "./supabaseFetch.ts";

test("한도 초과 제한 응답만 점검 안내로 바꾼다", () => {
  const body = '{"message":"Service for this project is restricted due to the following violations: exceed_cached_egress_quota."}';
  assert.equal(isRestrictedBody(402, body), true);
  assert.equal(isRestrictedBody(402, '{"message":"payment required for feature"}'), false);
  assert.equal(isRestrictedBody(500, body), false);
});
