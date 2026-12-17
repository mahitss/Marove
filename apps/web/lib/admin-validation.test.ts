import assert from "node:assert/strict";
import test from "node:test";

import {
  validateModerationReason,
  validateRoomCode,
  validateUserId,
} from "./admin-validation.ts";

test("validateModerationReason accepts valid reasons", () => {
  const result = validateModerationReason("Spam in the room queue.");
  assert.equal("error" in result, false);
  if ("error" in result) {
    assert.fail("unexpected error");
  } else {
    assert.equal(result.reason, "Spam in the room queue.");
  }
});

test("validateModerationReason trims and rejects empty/whitespace", () => {
  for (const value of [undefined, null, "", "   "]) {
    const result = validateModerationReason(value);
    assert.equal("error" in result, true);
    if ("error" in result) {
      assert.equal(result.error, "reason_required");
    }
  }
});

test("validateModerationReason rejects reasons over 1000 chars", () => {
  const result = validateModerationReason("a".repeat(1001));
  assert.equal("error" in result, true);
  if ("error" in result) {
    assert.equal(result.error, "reason_too_long");
  }
});

test("validateModerationReason accepts exactly 1000 chars", () => {
  const result = validateModerationReason("a".repeat(1000));
  assert.equal("error" in result, false);
  if ("error" in result) {
    assert.fail("unexpected error");
  } else {
    assert.equal(result.reason, "a".repeat(1000));
  }
});

test("validateRoomCode canonicalizes to uppercase and accepts valid codes", () => {
  for (const input of ["abcd-efgh", "ABCD-EFGH", "a1-", "Z"]) {
    const result = validateRoomCode(input);
    assert.equal("error" in result, false, `expected ${input} to be valid`);
    if ("error" in result) {
      assert.fail("unexpected error");
    } else {
      assert.equal(result.code, result.code.toUpperCase());
    }
  }
});

test("validateRoomCode rejects invalid codes", () => {
  for (const value of [undefined, null, "", "   ", "a b", "a@b", "-abc", "a".repeat(65)]) {
    const result = validateRoomCode(value);
    assert.equal("error" in result, true, `expected ${JSON.stringify(value)} to be invalid`);
    if ("error" in result) {
      assert.equal(result.error, "invalid_room_code");
    }
  }
});

test("validateUserId accepts non-empty ids", () => {
  const result = validateUserId("user-123");
  assert.equal("error" in result, false);
  if ("error" in result) {
    assert.fail("unexpected error");
  } else {
    assert.equal(result.id, "user-123");
  }
});

test("validateUserId rejects empty ids", () => {
  for (const value of [undefined, null, "", "   "]) {
    const result = validateUserId(value);
    assert.equal("error" in result, true);
    if ("error" in result) {
      assert.equal(result.error, "invalid_user_id");
    }
  }
});
