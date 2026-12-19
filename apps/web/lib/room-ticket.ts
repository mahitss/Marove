/**
 * Browser-side helpers for minting and reconciling the room WebSocket ticket.
 *
 * Kept free of React/Next imports so the signed-in reconnect logic is unit
 * testable with node:test.
 */

export const WS_TICKET_PATH = "/api/auth/ws-ticket";

export const WS_TICKET_RETRY_BASE_MS = 2_000;
export const WS_TICKET_RETRY_MAX_MS = 30_000;

export type WsTicketResult =
  | { kind: "ticket"; ticket: string }
  | { kind: "guest" }
  | { kind: "error" };

export type RoomAuthMode = "none" | "guest" | "authenticated";

export type RoomTicketDecision = {
  mode: RoomAuthMode;
  /** When non-null, replace the current SyncClient with this ticket (null = guest). */
  createClient: { ticket: string | null } | null;
  /** A transient failure occurred; schedule another ticket check. */
  retry: boolean;
};

/**
 * Fetches a short-lived WS ticket from the BFF.
 *
 * Only an explicit 401 means "no authenticated session" (guest mode). Any
 * other non-2xx, malformed payload, or network failure is retryable and must
 * not permanently downgrade a signed-in user to guest.
 */
export async function fetchWsTicket(
  fetchImpl: typeof fetch = fetch,
): Promise<WsTicketResult> {
  try {
    const response = await fetchImpl(WS_TICKET_PATH, {
      method: "POST",
      cache: "no-store",
      headers: { Accept: "application/json" },
    });
    if (response.status === 401) {
      return { kind: "guest" };
    }
    if (!response.ok) {
      return { kind: "error" };
    }
    const payload: unknown = await response.json();
    if (
      payload !== null &&
      typeof payload === "object" &&
      typeof (payload as { ticket?: unknown }).ticket === "string" &&
      (payload as { ticket: string }).ticket.length > 0
    ) {
      return { kind: "ticket", ticket: (payload as { ticket: string }).ticket };
    }
    return { kind: "error" };
  } catch {
    return { kind: "error" };
  }
}

/**
 * Decides whether a ticket result should replace the live SyncClient.
 * Recreates the socket when auth mode changes (guest -> signed in or
 * signed out), when a rejected/expired ticket must be replaced, or on first
 * connect. Repeated successful checks while already authenticated keep the
 * existing socket to avoid needless reconnects.
 */
export function applyWsTicketResult(
  mode: RoomAuthMode,
  result: WsTicketResult,
  options: { forceReconnect?: boolean } = {},
): RoomTicketDecision {
  const forceReconnect = options.forceReconnect === true;

  if (result.kind === "ticket") {
    return {
      mode: "authenticated",
      createClient:
        forceReconnect || mode !== "authenticated"
          ? { ticket: result.ticket }
          : null,
      retry: false,
    };
  }

  if (result.kind === "guest") {
    return {
      mode: "guest",
      createClient:
        forceReconnect || mode !== "guest" ? { ticket: null } : null,
      retry: false,
    };
  }

  // Transient failure: keep a live authenticated connection intact, and give
  // a brand-new room a read-only guest fallback while retries continue.
  if (mode === "none") {
    return {
      mode: "guest",
      createClient: { ticket: null },
      retry: true,
    };
  }
  return {
    mode,
    createClient: null,
    retry: true,
  };
}

export function wsTicketRetryDelayMs(attempt: number): number {
  const safeAttempt = Number.isFinite(attempt)
    ? Math.max(0, Math.floor(attempt))
    : 0;
  return Math.min(
    WS_TICKET_RETRY_MAX_MS,
    WS_TICKET_RETRY_BASE_MS * 2 ** safeAttempt,
  );
}
