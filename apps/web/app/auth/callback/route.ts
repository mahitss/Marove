import { cookies } from "next/headers";
import { NextResponse } from "next/server";

import {
  clearOAuthPkceCookie,
  readOAuthPkceCookie,
  writeSessionCookie,
} from "@/lib/cookies";
import { sanitizeNextPath } from "@/lib/oauth";
import { exchangeOAuthCode, isSupabaseConfigured } from "@/lib/supabase/rest";

const NO_STORE_HEADERS = { "Cache-Control": "no-store" };

function redirectToLogin(
  origin: string,
  errorCode: string,
  nextPath: string,
): NextResponse {
  const loginUrl = new URL("/login", origin);
  loginUrl.searchParams.set("error", errorCode);
  if (nextPath !== "/") {
    loginUrl.searchParams.set("next", nextPath);
  }
  const response = NextResponse.redirect(loginUrl, {
    headers: NO_STORE_HEADERS,
  });
  clearOAuthPkceCookie((name, value, options) =>
    response.cookies.set(name, value, options),
  );
  return response;
}

/**
 * Handles the Supabase Auth OAuth PKCE callback (`GET /auth/callback?code=...`).
 *
 * Exchanges the authorization code with the HttpOnly-stored PKCE verifier,
 * establishes a persistent HttpOnly `marove_session` cookie directly on the
 * redirect response, clears the temporary PKCE cookie, and redirects to the
 * sanitized `next` path (default `/`).
 */
export async function GET(request: Request): Promise<NextResponse> {
  const requestUrl = new URL(request.url);
  const cookieStore = await cookies();
  const pkceCookie = readOAuthPkceCookie(
    (name) => cookieStore.get(name)?.value,
  );

  const nextPath = sanitizeNextPath(
    pkceCookie?.next ?? requestUrl.searchParams.get("next"),
  );

  if (!isSupabaseConfigured()) {
    return redirectToLogin(
      requestUrl.origin,
      "auth_service_not_configured",
      nextPath,
    );
  }

  const providerError = requestUrl.searchParams.get("error");
  if (providerError) {
    return redirectToLogin(
      requestUrl.origin,
      providerError === "access_denied"
        ? "oauth_cancelled"
        : "oauth_exchange_failed",
      nextPath,
    );
  }

  const code = requestUrl.searchParams.get("code")?.trim() ?? "";
  if (!code || !pkceCookie?.codeVerifier) {
    return redirectToLogin(
      requestUrl.origin,
      code ? "oauth_session_expired" : "oauth_missing_code",
      nextPath,
    );
  }

  const result = await exchangeOAuthCode({
    authCode: code,
    codeVerifier: pkceCookie.codeVerifier,
  });

  if ("error" in result) {
    return redirectToLogin(
      requestUrl.origin,
      "oauth_exchange_failed",
      nextPath,
    );
  }

  const session = result.session;
  const response = NextResponse.redirect(
    new URL(nextPath, requestUrl.origin),
    { headers: NO_STORE_HEADERS },
  );
  clearOAuthPkceCookie((name, value, options) =>
    response.cookies.set(name, value, options),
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
