import { cookies } from "next/headers";
import { NextResponse } from "next/server";

import { writeSessionCookie } from "@/lib/cookies";
import { isSupabaseConfigured, signInWithPassword } from "@/lib/supabase/rest";

/**
 * Signs in with email + password via Supabase Auth and establishes a
 * server-held HttpOnly session cookie. The access token is never exposed to
 * browser JavaScript.
 */
export async function POST(request: Request): Promise<NextResponse> {
  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      { error: "auth_service_not_configured" },
      { status: 503 },
    );
  }

  let body: { email?: unknown; password?: unknown };
  try {
    body = (await request.json()) as { email?: unknown; password?: unknown };
  } catch {
    return NextResponse.json({ error: "invalid_request" }, { status: 400 });
  }

  const email = typeof body.email === "string" ? body.email.trim() : "";
  const password = typeof body.password === "string" ? body.password : "";

  if (!email || !password) {
    return NextResponse.json(
      { error: "email_and_password_required" },
      { status: 400 },
    );
  }

  const result = await signInWithPassword(email, password);
  if ("error" in result) {
    return NextResponse.json({ error: result.error }, { status: 400 });
  }

  const session = result.session;
  const cookieStore = await cookies();
  writeSessionCookie(
    (name, value, options) => cookieStore.set(name, value, options),
    {
      accessToken: session.accessToken,
      refreshToken: session.refreshToken,
      expiresAt: Date.now() + session.expiresIn * 1000,
    },
    session.expiresIn,
  );

  return NextResponse.json({
    ok: true,
    userId: result.user?.id ?? null,
  });
}
