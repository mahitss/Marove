import assert from "node:assert/strict";
import test from "node:test";

import {
  generateRoomCode,
  isValidRoomCode,
  normalizeRoomCode,
} from "./room-code.ts";

test("generates deterministic, valid ABCD-EFGH room codes", () => {
  const allZeros = generateRoomCode((bytes) => bytes);
  assert.equal(allZeros, "AAAA-AAAA");
  assert.equal(isValidRoomCode(allZeros), true);

  const sequential = generateRoomCode((bytes) => {
    for (let index = 0; index < bytes.length; index += 1) {
      bytes[index] = index;
    }
    return bytes;
  });
  assert.equal(sequential, "ABCD-EFGH");
});

test("random room codes always match the server room ID pattern", () => {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const code = generateRoomCode();
    assert.match(code, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    assert.equal(isValidRoomCode(code), true);
  }
});

test("room code validation mirrors the Go hub pattern", () => {
  assert.equal(isValidRoomCode("ABCD-EFGH"), true);
  assert.equal(isValidRoomCode("a"), true);
  assert.equal(isValidRoomCode("room_01"), true);
  assert.equal(isValidRoomCode(""), false);
  assert.equal(isValidRoomCode("-ABCD"), false);
  assert.equal(isValidRoomCode("_ABCD"), false);
  assert.equal(isValidRoomCode("ABCD EFGH"), false);
  assert.equal(isValidRoomCode("ABCD/EFGH"), false);
  assert.equal(isValidRoomCode("A".repeat(65)), false);
  assert.equal(isValidRoomCode("A".repeat(64)), true);
  assert.equal(normalizeRoomCode("  abcd-efgh  "), "ABCD-EFGH");
});
