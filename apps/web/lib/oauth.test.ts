import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { createPkcePair, sanitizeNextPath } from "./oauth.ts";

test("createPkcePair produces RFC 7636 S256 verifier/challenge pair", () => {
  const { codeVerifier, codeChallenge } = createPkcePair();
  assert.ok(codeVerifier.length >= 43);
  assert.match(codeVerifier, /^[A-Za-z0-9_-]+$/);
  assert.equal(
    codeChallenge,
    createHash("sha256").update(codeVerifier).digest("base64url"),
  );

  const second = createPkcePair();
  assert.notEqual(second.codeVerifier, codeVerifier);
});

test("sanitizeNextPath allows safe relative paths and rejects unsafe targets", () => {
  assert.equal(sanitizeNextPath("/room/ABCD-EFGH"), "/room/ABCD-EFGH");
  assert.equal(sanitizeNextPath("/admin?tab=logs"), "/admin?tab=logs");
  assert.equal(sanitizeNextPath("  /  "), "/");
  assert.equal(sanitizeNextPath(null), "/");
  assert.equal(sanitizeNextPath(""), "/");
  assert.equal(sanitizeNextPath("https://evil.example"), "/");
  assert.equal(sanitizeNextPath("//evil.example/path"), "/");
  assert.equal(sanitizeNextPath("/\\evil.example"), "/");
  assert.equal(sanitizeNextPath("room/ABCD"), "/");
  assert.equal(sanitizeNextPath("/ok\r\nHeader: bad"), "/");
});
