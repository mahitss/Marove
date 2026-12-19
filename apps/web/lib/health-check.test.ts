import assert from "node:assert/strict";
import test from "node:test";

import {
  HEALTH_RETRY_DELAYS_MS,
  getHealthRetryDelayMs,
  isRetryableHealthError,
  isRetryableHealthStatus,
} from "./health-check.ts";

test("getHealthRetryDelayMs returns 3 progressive backoff delays then stops", () => {
  assert.equal(HEALTH_RETRY_DELAYS_MS.length, 3);
  assert.equal(getHealthRetryDelayMs(0), null);
  assert.equal(getHealthRetryDelayMs(1), 2_000);
  assert.equal(getHealthRetryDelayMs(2), 4_000);
  assert.equal(getHealthRetryDelayMs(3), 8_000);
  assert.equal(getHealthRetryDelayMs(4), null);
});

test("isRetryableHealthStatus retries only transient gateway/wake statuses", () => {
  assert.equal(isRetryableHealthStatus(502), true);
  assert.equal(isRetryableHealthStatus(503), true);
  assert.equal(isRetryableHealthStatus(504), true);
  assert.equal(isRetryableHealthStatus(400), false);
  assert.equal(isRetryableHealthStatus(403), false);
  assert.equal(isRetryableHealthStatus(404), false);
  assert.equal(isRetryableHealthStatus(500), false);
});

test("isRetryableHealthError classifies network failures and excludes aborts", () => {
  assert.equal(isRetryableHealthError(new TypeError("Failed to fetch")), true);
  assert.equal(isRetryableHealthError(new Error("Failed to fetch")), true);
  assert.equal(isRetryableHealthError(new Error("Load failed")), true);
  assert.equal(isRetryableHealthError(new Error("NetworkError when attempting to fetch resource.")), true);
  assert.equal(isRetryableHealthError(new Error("retry:502")), true);
  assert.equal(isRetryableHealthError(new Error("Health check returned HTTP 404.")), false);
  assert.equal(
    isRetryableHealthError(new DOMException("The operation was aborted.", "AbortError")),
    false,
  );
});
