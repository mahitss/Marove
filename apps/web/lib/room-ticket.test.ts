import assert from "node:assert/strict";
import test from "node:test";

import {
  WS_TICKET_RETRY_MAX_MS,
  applyWsTicketResult,
  fetchWsTicket,
  wsTicketRetryDelayMs,
} from "./room-ticket.ts";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

test("fetchWsTicket mints a ticket for a signed-in session", async () => {
  let capturedUrl = "";
  let capturedInit: RequestInit | undefined;
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    capturedUrl = String(input);
    capturedInit = init;
    return jsonResponse({ ticket: "ticket-abc", expiresAt: "2026-12-19T00:00:00Z" });
  }) as typeof fetch;

  const result = await fetchWsTicket(fetchImpl);

  assert.deepEqual(result, { kind: "ticket", ticket: "ticket-abc" });
  assert.equal(capturedUrl, "/api/auth/ws-ticket");
  assert.equal(capturedInit?.method, "POST");
  assert.equal(capturedInit?.cache, "no-store");
});

test("fetchWsTicket treats only 401 as guest; other failures stay retryable", async () => {
  const guest = await fetchWsTicket(
    (async () => jsonResponse({ error: "unauthenticated" }, 401)) as typeof fetch,
  );
  assert.deepEqual(guest, { kind: "guest" });

  const serverError = await fetchWsTicket(
    (async () => jsonResponse({ error: "ws_ticket_failed" }, 502)) as typeof fetch,
  );
  assert.deepEqual(serverError, { kind: "error" });

  const missingTicket = await fetchWsTicket(
    (async () => jsonResponse({ expiresAt: "2026-12-19T00:00:00Z" }, 200)) as typeof fetch,
  );
  assert.deepEqual(missingTicket, { kind: "error" });

  const networkError = await fetchWsTicket(
    (async () => {
      throw new Error("network down");
    }) as typeof fetch,
  );
  assert.deepEqual(networkError, { kind: "error" });
});

test("guest client reconnects as authenticated when a ticket becomes available", () => {
  const initialGuest = applyWsTicketResult("none", { kind: "guest" });
  assert.deepEqual(initialGuest, {
    mode: "guest",
    createClient: { ticket: null },
    retry: false,
  });

  // The browser signs in after the room mounted; a fresh ticket must replace
  // the live guest client rather than leaving the room read-only.
  const signedIn = applyWsTicketResult(initialGuest.mode, {
    kind: "ticket",
    ticket: "fresh-ticket",
  });
  assert.deepEqual(signedIn, {
    mode: "authenticated",
    createClient: { ticket: "fresh-ticket" },
    retry: false,
  });

  // Repeated auth checks while already authenticated keep the socket stable.
  const steady = applyWsTicketResult("authenticated", {
    kind: "ticket",
    ticket: "newer-ticket",
  });
  assert.deepEqual(steady, {
    mode: "authenticated",
    createClient: null,
    retry: false,
  });
});

test("signed-out session replaces an authenticated client with guest", () => {
  const signedOut = applyWsTicketResult("authenticated", { kind: "guest" });
  assert.deepEqual(signedOut, {
    mode: "guest",
    createClient: { ticket: null },
    retry: false,
  });
});

test("transient ticket failure keeps authenticated client and retries to recovery", () => {
  const kept = applyWsTicketResult("authenticated", { kind: "error" });
  assert.deepEqual(kept, {
    mode: "authenticated",
    createClient: null,
    retry: true,
  });

  // First load with a 502 still falls back to a usable guest view, but the
  // retry promotes it once the service recovers.
  const fallback = applyWsTicketResult("none", { kind: "error" });
  assert.deepEqual(fallback, {
    mode: "guest",
    createClient: { ticket: null },
    retry: true,
  });

  const recovered = applyWsTicketResult(fallback.mode, {
    kind: "ticket",
    ticket: "recovered-ticket",
  });
  assert.deepEqual(recovered, {
    mode: "authenticated",
    createClient: { ticket: "recovered-ticket" },
    retry: false,
  });
});

test("rejected ticket forces a reconnect with a freshly minted ticket", () => {
  const forced = applyWsTicketResult(
    "authenticated",
    { kind: "ticket", ticket: "fresh-ticket" },
    { forceReconnect: true },
  );
  assert.deepEqual(forced, {
    mode: "authenticated",
    createClient: { ticket: "fresh-ticket" },
    retry: false,
  });
});

test("ticket retry backoff grows exponentially and is capped", () => {
  assert.equal(wsTicketRetryDelayMs(0), 2_000);
  assert.equal(wsTicketRetryDelayMs(1), 4_000);
  assert.equal(wsTicketRetryDelayMs(2), 8_000);
  assert.equal(wsTicketRetryDelayMs(10), WS_TICKET_RETRY_MAX_MS);
  assert.equal(wsTicketRetryDelayMs(-1), 2_000);
});
