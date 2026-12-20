import { cookies } from "next/headers";
import { NextResponse } from "next/server";

import {
  clearSessionCookie,
  readSessionCookie,
  writeSessionCookie,
  type SessionCookiePayload,
} from "@/lib/cookies";
import { isSupabaseConfigured } from "@/lib/supabase/rest";
import { resolveSupabaseSession } from "@/lib/supabase/session";

export const NO_STORE_HEADERS = { "Cache-Control": "no-store" };

export type AuthenticatedPlaylistContext =
  | {
      ok: true;
      userId: string;
      accessToken: string;
      rotatedSession: SessionCookiePayload | null;
    }
  | {
      ok: false;
      response: NextResponse;
    };

export async function requirePlaylistSession(): Promise<AuthenticatedPlaylistContext> {
  const cookieStore = await cookies();
  const session = readSessionCookie((name) => cookieStore.get(name)?.value);
  if (!session) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "unauthorized" },
        { status: 401, headers: NO_STORE_HEADERS },
      ),
    };
  }
  if (!isSupabaseConfigured()) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "auth_service_not_configured" },
        { status: 503, headers: NO_STORE_HEADERS },
      ),
    };
  }
  const resolved = await resolveSupabaseSession(session);
  if (!resolved.ok) {
    if (resolved.transient) {
      return {
        ok: false,
        response: NextResponse.json(
          { error: "auth_service_unavailable" },
          { status: 503, headers: NO_STORE_HEADERS },
        ),
      };
    }
    const response = NextResponse.json(
      { error: "unauthorized" },
      { status: 401, headers: NO_STORE_HEADERS },
    );
    clearSessionCookie((name, value, options) =>
      response.cookies.set(name, value, options),
    );
    return { ok: false, response };
  }
  return {
    ok: true,
    userId: resolved.user.id,
    accessToken: resolved.session.accessToken,
    rotatedSession: resolved.rotated ? resolved.session : null,
  };
}

export function attachRotatedSession(
  response: NextResponse,
  rotatedSession: SessionCookiePayload | null,
): NextResponse {
  if (rotatedSession) {
    writeSessionCookie(
      (name, value, options) => response.cookies.set(name, value, options),
      rotatedSession,
    );
  }
  return response;
}
