import { cookies } from "next/headers";
import { NextResponse } from "next/server";

import {
  clearSessionCookie,
  readSessionCookie,
  writeSessionCookie,
} from "@/lib/cookies";
import { getProfile, isSupabaseConfigured } from "@/lib/supabase/rest";
import { resolveSupabaseSession } from "@/lib/supabase/session";

const NO_STORE_HEADERS = { "Cache-Control": "no-store" };

/**
 * Returns only safe public session state for the current browser session.
 * Never returns raw JWTs, access tokens, or server secrets.
 *
 * Refreshes expiring/expired access tokens using the stored Supabase refresh
 * token and attaches the rotated persistent HttpOnly cookie directly to the
 * returned NextResponse. Transient network/5xx errors return 503 WITHOUT
 * clearing cookies so users are never signed out during redeploys or blips.
 */
export async function GET(): Promise<NextResponse> {
  const cookieStore = await cookies();
  const session = readSessionCookie((name) =>
    cookieStore.get(name)?.value,
  );

  if (!session) {
    return NextResponse.json(
      { authenticated: false },
      { headers: NO_STORE_HEADERS },
    );
  }

  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      { authenticated: false, detail: "auth_service_not_configured" },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }

  const resolved = await resolveSupabaseSession(session);
  if (!resolved.ok) {
    if (resolved.transient) {
      // Keep the existing cookie intact on transient outages / redeploys.
      return NextResponse.json(
        { error: "auth_service_unavailable" },
        { status: 503, headers: NO_STORE_HEADERS },
      );
    }
    // Token and refresh token were definitively rejected → clear stale cookie.
    const unauthResponse = NextResponse.json(
      { authenticated: false },
      { headers: NO_STORE_HEADERS },
    );
    clearSessionCookie((name, value, options) =>
      unauthResponse.cookies.set(name, value, options),
    );
    return unauthResponse;
  }

  const profile = await getProfile({
    accessToken: resolved.session.accessToken,
    userId: resolved.user.id,
  });

  let displayName = "";
  let platformRole = "user";
  let status = "active";
  if (typeof profile === "object" && profile !== null && !("error" in profile)) {
    displayName = profile.displayName ?? "";
    platformRole = profile.platformRole ?? "user";
    status = profile.status ?? "active";
  }

  const metaDisplayName =
    typeof resolved.user.raw_user_meta_data?.display_name === "string"
      ? resolved.user.raw_user_meta_data.display_name.trim()
      : "";
  const metaFullName =
    typeof resolved.user.raw_user_meta_data?.full_name === "string"
      ? resolved.user.raw_user_meta_data.full_name.trim()
      : "";

  const response = NextResponse.json(
    {
      authenticated: true,
      userId: resolved.user.id,
      displayName:
        displayName ||
        metaDisplayName ||
        metaFullName ||
        resolved.user.email ||
        "",
      platformRole,
      status,
    },
    { headers: NO_STORE_HEADERS },
  );

  if (resolved.rotated) {
    writeSessionCookie(
      (name, value, options) => response.cookies.set(name, value, options),
      resolved.session,
    );
  }

  return response;
}
