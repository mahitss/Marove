import assert from "node:assert/strict";
import test from "node:test";

import { parseSyncEnv } from "./env.ts";

test("accepts ws:// and wss:// URLs and derives the health URL", () => {
  assert.deepEqual(parseSyncEnv("ws://localhost:8080/ws"), {
    ok: true,
    syncUrl: "ws://localhost:8080/ws",
    healthUrl: "http://localhost:8080/healthz",
  });

  assert.deepEqual(parseSyncEnv("  wss://sync.marove.example/ws  "), {
    ok: true,
    syncUrl: "wss://sync.marove.example/ws",
    healthUrl: "https://sync.marove.example/healthz",
  });

  assert.deepEqual(parseSyncEnv("ws://127.0.0.1:9000"), {
    ok: true,
    syncUrl: "ws://127.0.0.1:9000/",
    healthUrl: "http://127.0.0.1:9000/healthz",
  });
});

test("fails gracefully when unset, malformed, or using the wrong scheme", () => {
  for (const value of [
    undefined,
    "",
    "   ",
    "not a url",
    "http://localhost:8080/ws",
    "https://sync.marove.example/ws",
    "ftp://localhost:8080/ws",
    "ws://",
  ]) {
    const result = parseSyncEnv(value);
    assert.equal(result.ok, false, `expected ${JSON.stringify(value)} to fail`);
    if (!result.ok) {
      assert.ok(result.reason.length > 0);
    }
  }
});

test("rejects credentials, queries, and fragments in the public URL", () => {
  for (const value of [
    "ws://user:pass@localhost:8080/ws",
    "ws://user@localhost:8080/ws",
    "ws://localhost:8080/ws?token=secret",
    "ws://localhost:8080/ws#fragment",
  ]) {
    const result = parseSyncEnv(value);
    assert.equal(result.ok, false, `expected ${JSON.stringify(value)} to fail`);
  }
});
