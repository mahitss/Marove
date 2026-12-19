import assert from "node:assert/strict";
import test from "node:test";

import { mapGoStatusToBff, postWsTicket } from "./ws-ticket.ts";

test("mapGoStatusToBff maps only 401/403 to client 401; other errors to 502", () => {
  assert.equal(mapGoStatusToBff(400), 502);
  assert.equal(mapGoStatusToBff(401), 401);
  assert.equal(mapGoStatusToBff(403), 401);
  assert.equal(mapGoStatusToBff(500), 502);
  assert.equal(mapGoStatusToBff(501), 502);
  assert.equal(mapGoStatusToBff(502), 502);
});

test("postWsTicket forwards the Origin header to Go", async (t) => {
  const originalFetch = globalThis.fetch;
  let capturedOrigin: string | undefined;
  let capturedAuth: string | undefined;

  globalThis.fetch = (async (
    _input: string | URL | Request,
    init?: RequestInit,
  ) => {
    const headers = init?.headers as Record<string, string> | undefined;
    capturedOrigin = headers?.["Origin"];
    capturedAuth = headers?.["Authorization"];
    return new Response(JSON.stringify({ ticket: "abc-123" }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;

  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  const response = await postWsTicket(
    "http://localhost:8080/v1/auth/ws-ticket",
    "supabase-access-token",
    "http://localhost:3000",
  );

  assert.equal(response.status, 200);
  assert.equal(response.ok, true);
  assert.equal(capturedOrigin, "http://localhost:3000");
  assert.equal(capturedAuth, "Bearer supabase-access-token");
});

test("postWsTicket propagates Go 400 so the BFF maps it to 502", async (t) => {
  const originalFetch = globalThis.fetch;

  globalThis.fetch = (async () => {
    return new Response(
      JSON.stringify({ error: "origin header is required" }),
      {
        status: 400,
        headers: { "Content-Type": "application/json" },
      },
    );
  }) as typeof fetch;

  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  const response = await postWsTicket(
    "http://localhost:8080/v1/auth/ws-ticket",
    "supabase-access-token",
    "http://localhost:3000",
  );

  assert.equal(response.status, 400);
  assert.equal(response.ok, false);
  assert.equal(mapGoStatusToBff(response.status), 502);
});
