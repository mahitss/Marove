import assert from "node:assert/strict";
import test from "node:test";

import { forwardToGo } from "./go-client.ts";

test("forwardToGo preserves query params in search, not pathname", async (t) => {
  const previousUrl = process.env.NEXT_PUBLIC_SYNC_URL;
  const originalFetch = globalThis.fetch;

  let capturedInput = "";

  globalThis.fetch = (async (input: string | URL | Request) => {
    capturedInput = String(input);
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;

  process.env.NEXT_PUBLIC_SYNC_URL = "ws://localhost:8080/ws";

  t.after(() => {
    globalThis.fetch = originalFetch;
    if (previousUrl === undefined) {
      delete process.env.NEXT_PUBLIC_SYNC_URL;
    } else {
      process.env.NEXT_PUBLIC_SYNC_URL = previousUrl;
    }
  });

  await forwardToGo("/v1/admin/audit-logs?limit=50", { method: "GET" });

  const url = new URL(capturedInput);
  assert.equal(url.protocol, "http:");
  assert.equal(url.hostname, "localhost");
  assert.equal(url.port, "8080");
  assert.equal(url.pathname, "/v1/admin/audit-logs");
  assert.equal(url.search, "?limit=50");
  assert.equal(
    url.href,
    "http://localhost:8080/v1/admin/audit-logs?limit=50",
  );
});

test("forwardToGo without query string keeps empty search", async (t) => {
  const previousUrl = process.env.NEXT_PUBLIC_SYNC_URL;
  const originalFetch = globalThis.fetch;

  let capturedInput = "";

  globalThis.fetch = (async (input: string | URL | Request) => {
    capturedInput = String(input);
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }) as typeof fetch;

  process.env.NEXT_PUBLIC_SYNC_URL = "ws://localhost:8080/ws";

  t.after(() => {
    globalThis.fetch = originalFetch;
    if (previousUrl === undefined) {
      delete process.env.NEXT_PUBLIC_SYNC_URL;
    } else {
      process.env.NEXT_PUBLIC_SYNC_URL = previousUrl;
    }
  });

  await forwardToGo("/v1/admin/overview", { method: "GET" });

  const url = new URL(capturedInput);
  assert.equal(url.pathname, "/v1/admin/overview");
  assert.equal(url.search, "");
  assert.equal(url.href, "http://localhost:8080/v1/admin/overview");
});
