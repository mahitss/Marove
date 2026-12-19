import { NextResponse } from "next/server";

import { writeSessionCookie } from "@/lib/cookies";
import { isSupabaseConfigured, signInWithPassword } from "@/lib/supabase/rest";

const NO_STORE_HEADERS = { "Cache-Control": "no-store" };

/**
 * Signs in with email + password via Supabase Auth and establishes a
 * persistent HttpOnly session cookie directly on the returned response.
 * The access token is never exposed to browser JavaScript.
 */
export async function POST(request: Request): Promise<NextResponse> {
  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      { error: "auth_service_not_configured" },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }

  let body: { email?: unknown; password?: unknown };
  try {
    body = (await request.json()) as { email?: unknown; password?: unknown };
  } catch {
    return NextResponse.json(
      { error: "invalid_request" },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  const email = typeof body.email === "string" ? body.email.trim() : "";
  const password = typeof body.password === "string" ? body.password : "";

  if (!email || !password) {
    return NextResponse.json(
      { error: "email_and_password_required" },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  const result = await signInWithPassword(email, password);
  if ("error" in result) {
    return NextResponse.json(
      { error: result.error },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  const session = result.session;
  const response = NextResponse.json(
    {
      ok: true,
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
