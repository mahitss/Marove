/**
 * Helpers for the POST /api/auth/ws-ticket BFF route.
 *
 * Kept separate from the route handler so the Origin forwarding and Go
 * status mapping can be unit-tested without importing next/server or
 * next/headers (which are unavailable outside the Next.js runtime).
 */

/**
 * Calls Go POST /v1/auth/ws-ticket with the caller's access token and the
 * request origin bound to the ticket. Returns the raw Response so the
 * route can read status, ok, and the JSON body.
 */
export async function postWsTicket(
  ticketUrl: string,
  accessToken: string,
  origin: string,
): Promise<Response> {
  return fetch(ticketUrl, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Origin: origin,
      "Content-Type": "application/json",
    },
    cache: "no-store",
  });
}

/**
 * Maps a Go /v1/auth/ws-ticket status to the BFF response status.
 * Only 401 and 403 are surfaced as client-facing 401s; every other
 * non-2xx (e.g. Go 400 missing Origin, 500 internal) becomes 502 so
 * configuration failures are not mistaken for "signed out".
 */
export function mapGoStatusToBff(status: number): number {
  return [401, 403].includes(status) ? 401 : 502;
}
