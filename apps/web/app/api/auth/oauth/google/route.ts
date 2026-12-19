import { cookies } from "next/headers";
import { NextResponse } from "next/server";

import { writeOAuthPkceCookie } from "@/lib/cookies";
import { createPkcePair, sanitizeNextPath } from "@/lib/oauth";
import { buildGoogleOAuthUrl, isSupabaseConfigured } from "@/lib/supabase/rest";

/**
 * Initiates Google OAuth sign-in via Supabase Auth with PKCE (S256).
 *
 * Stores the PKCE code verifier and sanitized post-auth `next` path in a
 * short-lived HttpOnly cookie so `redirect_to` stays strictly equal to
 * `${origin}/auth/callback` (matching Supabase Redirect URL allowlists).
 */
export async function GET(request: Request): Promise<NextResponse> {
  const requestUrl = new URL(request.url);
  const nextPath = sanitizeNextPath(requestUrl.searchParams.get("next"));

  if (!isSupabaseConfigured()) {
    const loginUrl = new URL("/login", requestUrl.origin);
    loginUrl.searchParams.set("error", "auth_service_not_configured");
    if (nextPath !== "/") {
      loginUrl.searchParams.set("next", nextPath);
    }
    return NextResponse.redirect(loginUrl);
  }

  const { codeVerifier, codeChallenge } = createPkcePair();
  const callbackUrl = new URL("/auth/callback", requestUrl.origin).toString();
  const authorizeUrl = buildGoogleOAuthUrl({
    redirectTo: callbackUrl,
    codeChallenge,
  });

  if (!authorizeUrl) {
    const loginUrl = new URL("/login", requestUrl.origin);
    loginUrl.searchParams.set("error", "auth_service_not_configured");
    if (nextPath !== "/") {
      loginUrl.searchParams.set("next", nextPath);
    }
    return NextResponse.redirect(loginUrl);
  }

  const cookieStore = await cookies();
  writeOAuthPkceCookie(
    (name, value, options) => cookieStore.set(name, value, options),
    { codeVerifier, next: nextPath },
  );

  return NextResponse.redirect(authorizeUrl);
}
