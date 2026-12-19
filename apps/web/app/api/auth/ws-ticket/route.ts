import { cookies } from "next/headers";
import { NextResponse } from "next/server";

import {
  clearSessionCookie,
  readSessionCookie,
  writeSessionCookie,
} from "@/lib/cookies";
import { isSupabaseConfigured } from "@/lib/supabase/rest";
import { resolveSupabaseSession } from "@/lib/supabase/session";
import { mapGoStatusToBff, postWsTicket } from "@/lib/ws-ticket";

const NO_STORE_HEADERS = { "Cache-Control": "no-store" };

/**
 * Mints a short-lived (30s), single-use opaque WebSocket ticket by proxying
 * the authenticated session server-side to Go POST /v1/auth/ws-ticket.
 * Refreshes expiring/expired access tokens via Supabase refresh token and
 * attaches rotated cookies directly to the returned NextResponse.
 */
export async function POST(request: Request): Promise<NextResponse> {
  const cookieStore = await cookies();
  const session = readSessionCookie((name) =>
    cookieStore.get(name)?.value,
  );

  if (!session) {
    return NextResponse.json(
      { error: "unauthenticated" },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }

  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      { error: "auth_service_not_configured" },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }

  const syncUrl = process.env.NEXT_PUBLIC_SYNC_URL;
  if (!syncUrl) {
    return NextResponse.json(
      { error: "sync_service_not_configured" },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }

  const resolved = await resolveSupabaseSession(session);
  if (!resolved.ok) {
    if (resolved.transient) {
      return NextResponse.json(
        { error: "auth_service_unavailable" },
        { status: 503, headers: NO_STORE_HEADERS },
      );
    }
    const unauth = NextResponse.json(
      { error: "unauthenticated" },
      { status: 401, headers: NO_STORE_HEADERS },
    );
    clearSessionCookie((name, value, options) =>
      unauth.cookies.set(name, value, options),
    );
    return unauth;
  }

  const attachRotatedCookie = (response: NextResponse) => {
    if (resolved.rotated) {
      writeSessionCookie(
        (name, value, options) => response.cookies.set(name, value, options),
        resolved.session,
      );
    }
    return response;
  };

  const ticketUrl = new URL(syncUrl);
  ticketUrl.protocol = ticketUrl.protocol === "wss:" ? "https:" : "http:";
  ticketUrl.pathname = "/v1/auth/ws-ticket";
  ticketUrl.search = "";
  ticketUrl.hash = "";

  try {
    const response = await postWsTicket(
      ticketUrl.toString(),
      resolved.session.accessToken,
      request.headers.get("origin") ?? new URL(request.url).origin,
    );

    if (!response.ok) {
      return attachRotatedCookie(
        NextResponse.json(
          { error: "ws_ticket_failed" },
          {
            status: mapGoStatusToBff(response.status),
            headers: NO_STORE_HEADERS,
          },
        ),
      );
    }

    const payload = (await response.json()) as {
      ticket?: string;
      expires_at?: string;
    };

    if (!payload.ticket) {
      return attachRotatedCookie(
        NextResponse.json(
          { error: "ws_ticket_failed" },
          { status: 502, headers: NO_STORE_HEADERS },
        ),
      );
    }

    return attachRotatedCookie(
      NextResponse.json(
        {
          ticket: payload.ticket,
          expiresAt: payload.expires_at ?? null,
        },
        { headers: NO_STORE_HEADERS },
      ),
    );
  } catch {
    return attachRotatedCookie(
      NextResponse.json(
        { error: "sync_service_unreachable" },
        { status: 502, headers: NO_STORE_HEADERS },
      ),
    );
  }
}
