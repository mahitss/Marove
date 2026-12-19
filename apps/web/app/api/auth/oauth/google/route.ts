import { NextResponse } from "next/server";

import { writeOAuthPkceCookie } from "@/lib/cookies";
import { createPkcePair, sanitizeNextPath } from "@/lib/oauth";
import { buildGoogleOAuthUrl, isSupabaseConfigured } from "@/lib/supabase/rest";

const NO_STORE_HEADERS = { "Cache-Control": "no-store" };

/**
 * Initiates Google OAuth sign-in via Supabase Auth with PKCE (S256).
 *
 * Stores the PKCE code verifier and sanitized post-auth `next` path in a
 * short-lived HttpOnly cookie attached directly to the redirect response so
 * `redirect_to` stays strictly equal to `${origin}/auth/callback`.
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
    return NextResponse.redirect(loginUrl, { headers: NO_STORE_HEADERS });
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
    return NextResponse.redirect(loginUrl, { headers: NO_STORE_HEADERS });
  }

  const response = NextResponse.redirect(authorizeUrl, {
    headers: NO_STORE_HEADERS,
  });
  writeOAuthPkceCookie(
    (name, value, options) => response.cookies.set(name, value, options),
    { codeVerifier, next: nextPath },
  );

  return response;
}
