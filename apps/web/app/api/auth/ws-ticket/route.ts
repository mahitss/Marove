import { cookies } from "next/headers";
import { NextResponse } from "next/server";

import { readSessionCookie } from "@/lib/cookies";
import { isSupabaseConfigured } from "@/lib/supabase/rest";
import { mapGoStatusToBff, postWsTicket } from "@/lib/ws-ticket";

/**
 * Mints a short-lived (30s), single-use opaque WebSocket ticket by proxying
 * the authenticated session server-side to Go POST /v1/auth/ws-ticket.
 * The user's access token is forwarded as a Bearer header server-side; it is
 * never placed in a WebSocket URL or query string.
 */
export async function POST(request: Request): Promise<NextResponse> {
  const cookieStore = await cookies();
  const session = readSessionCookie((name) =>
    cookieStore.get(name)?.value,
  );

  if (!session) {
    return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  }

  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      { error: "auth_service_not_configured" },
      { status: 503 },
    );
  }

  const syncUrl = process.env.NEXT_PUBLIC_SYNC_URL;
  if (!syncUrl) {
    return NextResponse.json(
      { error: "sync_service_not_configured" },
      { status: 503 },
    );
  }

  const ticketUrl = new URL(syncUrl);
  ticketUrl.protocol = ticketUrl.protocol === "wss:" ? "https:" : "http:";
  ticketUrl.pathname = "/v1/auth/ws-ticket";
  ticketUrl.search = "";
  ticketUrl.hash = "";

  try {
    const response = await postWsTicket(
      ticketUrl.toString(),
      session.accessToken,
      request.headers.get("origin") ?? new URL(request.url).origin,
    );

    if (!response.ok) {
      return NextResponse.json(
        { error: "ws_ticket_failed" },
        { status: mapGoStatusToBff(response.status) },
      );
    }

    const payload = (await response.json()) as {
      ticket?: string;
      expires_at?: string;
    };

    if (!payload.ticket) {
      return NextResponse.json(
        { error: "ws_ticket_failed" },
        { status: 502 },
      );
    }

    return NextResponse.json({
      ticket: payload.ticket,
      expiresAt: payload.expires_at ?? null,
    });
  } catch {
    return NextResponse.json(
      { error: "sync_service_unreachable" },
      { status: 502 },
    );
  }
}
