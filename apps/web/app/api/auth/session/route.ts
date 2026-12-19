import { cookies } from "next/headers";
import { NextResponse } from "next/server";

import { readSessionCookie } from "@/lib/cookies";
import {
  getProfile,
  isSupabaseConfigured,
  verifySupabaseUser,
} from "@/lib/supabase/rest";

/**
 * Returns only safe public session state for the current browser session.
 * Never returns raw JWTs, access tokens, or server secrets.
 * The session is held in an HttpOnly cookie; this route reads it server-side.
 */
export async function GET(): Promise<NextResponse> {
  const cookieStore = await cookies();
  const session = readSessionCookie((name) =>
    cookieStore.get(name)?.value,
  );

  if (!session) {
    return NextResponse.json({ authenticated: false });
  }

  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      { authenticated: false, detail: "auth_service_not_configured" },
      { status: 503 },
    );
  }

  const verified = await verifySupabaseUser(session.accessToken);
  if ("error" in verified) {
    // Token expired, revoked, or invalid → treat as unauthenticated.
    return NextResponse.json({ authenticated: false });
  }

  const profile = await getProfile({
    accessToken: session.accessToken,
    userId: verified.user.id,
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
    typeof verified.user.raw_user_meta_data?.display_name === "string"
      ? verified.user.raw_user_meta_data.display_name.trim()
      : "";
  const metaFullName =
    typeof verified.user.raw_user_meta_data?.full_name === "string"
      ? verified.user.raw_user_meta_data.full_name.trim()
      : "";

  return NextResponse.json({
    authenticated: true,
    userId: verified.user.id,
    displayName:
      displayName ||
      metaDisplayName ||
      metaFullName ||
      verified.user.email ||
      "",
    platformRole,
    status,
  });
}
