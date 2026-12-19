import { NextResponse } from "next/server";

import { writeSessionCookie } from "@/lib/cookies";
import { isSupabaseConfigured, signUpWithPassword } from "@/lib/supabase/rest";

const MIN_PASSWORD_LENGTH = 8;
const MAX_DISPLAY_NAME_LENGTH = 50;
const NO_STORE_HEADERS = { "Cache-Control": "no-store" };

/**
 * Registers a new standard user account via Supabase Auth.
 *
 * - If Supabase returns a session immediately (email confirmation disabled),
 *   writes a persistent HttpOnly session cookie directly on the response.
 * - If Supabase returns no session (email confirmation enabled), leaves cookies
 *   untouched and returns `needsEmailConfirmation: true`.
 *
 * Role escalation is impossible here: Supabase signup metadata is never trusted
 * for platform roles, and `public.profiles.platform_role` defaults to `user`.
 */
export async function POST(request: Request): Promise<NextResponse> {
  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      { error: "auth_service_not_configured" },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }

  let body: { email?: unknown; password?: unknown; displayName?: unknown };
  try {
    body = (await request.json()) as {
      email?: unknown;
      password?: unknown;
      displayName?: unknown;
    };
  } catch {
    return NextResponse.json(
      { error: "invalid_request" },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  const email = typeof body.email === "string" ? body.email.trim() : "";
  const password = typeof body.password === "string" ? body.password : "";
  const displayName =
    typeof body.displayName === "string" ? body.displayName.trim() : "";

  if (!email || !email.includes("@")) {
    return NextResponse.json(
      { error: "invalid_email" },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }
  if (password.length < MIN_PASSWORD_LENGTH) {
    return NextResponse.json(
      { error: "password_too_short" },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }
  if (!displayName) {
    return NextResponse.json(
      { error: "display_name_required" },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }
  if (displayName.length > MAX_DISPLAY_NAME_LENGTH) {
    return NextResponse.json(
      { error: "display_name_too_long" },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  const result = await signUpWithPassword({ email, password, displayName });
  if ("error" in result) {
    return NextResponse.json(
      { error: result.error },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  if (!result.session) {
    return NextResponse.json(
      {
        ok: true,
        authenticated: false,
        needsEmailConfirmation: true,
      },
      { headers: NO_STORE_HEADERS },
    );
  }

  const session = result.session;
  const response = NextResponse.json(
    {
      ok: true,
      authenticated: true,
      needsEmailConfirmation: false,
      userId: result.user?.id ?? null,
    },
    { headers: NO_STORE_HEADERS },
  );
  writeSessionCookie(
    (name, value, options) => response.cookies.set(name, value, options),
    {
      accessToken: session.accessToken,
      refreshToken: session.refreshToken,
      expiresAt: Date.now() + session.expiresIn * 1000,
    },
  );

  return response;
}
