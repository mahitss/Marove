const SESSION_COOKIE_NAME = "marove_session";
const OAUTH_PKCE_COOKIE_NAME = "marove_oauth_pkce";
const OAUTH_PKCE_MAX_AGE_SECONDS = 600;
/** Persistent cookie lifetime (30 days) so the refresh token survives access-token expiry and redeploys. */
export const SESSION_COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 30;

/**
 * Whether the app is running in a production environment.
 * Secure cookies are only set in production so localhost development over
 * plain HTTP keeps working. Accepts an optional environment record for
 * testing without mutating process.env.
 */
export function isProduction(nodeEnv: string | undefined = process.env.NODE_ENV): boolean {
  return nodeEnv === "production";
}

export interface SessionCookiePayload {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: number; // epoch milliseconds
}

/**
 * Reads the MAROVE session cookie from a cookie-store-like object.
 * Returns null when absent or malformed. Never returns the raw token to
 * callers beyond the structured payload they asked for.
 */
export function readSessionCookie(
  get: (name: string) => string | undefined,
): SessionCookiePayload | null {
  const raw = get(SESSION_COOKIE_NAME);
  if (!raw) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed === "object" &&
      typeof parsed.accessToken === "string" &&
      parsed.accessToken.length > 0
    ) {
      return parsed as SessionCookiePayload;
    }
  } catch {
    // Malformed cookie — treat as absent.
  }
  return null;
}

/**
 * Writes the MAROVE session cookie with safe flags:
 * - HttpOnly: never readable by browser JavaScript
 * - SameSite=Lax: CSRF protection for same-site navigations
 * - Secure: production only (localhost dev over HTTP keeps working)
 * - Path=/ : sent to the same-origin BFF and /api routes
 */
export function writeSessionCookie(
  set: (name: string, value: string, options: Record<string, unknown>) => void,
  payload: SessionCookiePayload,
  maxAgeSeconds: number = SESSION_COOKIE_MAX_AGE_SECONDS,
): void {
  const effectiveMaxAge =
    Number.isFinite(maxAgeSeconds) && maxAgeSeconds > 0
      ? Math.floor(maxAgeSeconds)
      : SESSION_COOKIE_MAX_AGE_SECONDS;
  const options: Record<string, unknown> = {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure: isProduction(),
    maxAge: effectiveMaxAge,
  };
  set(SESSION_COOKIE_NAME, JSON.stringify(payload), options);
}

/**
 * Clears the MAROVE session cookie by expiring it immediately.
 */
export function clearSessionCookie(
  set: (name: string, value: string, options: Record<string, unknown>) => void,
): void {
  set(SESSION_COOKIE_NAME, "", {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure: isProduction(),
    maxAge: 0,
  });
}

export interface OAuthPkceCookiePayload {
  codeVerifier: string;
  next?: string;
}

/**
 * Reads the temporary HttpOnly OAuth PKCE cookie. Returns null if absent or
 * malformed.
 */
export function readOAuthPkceCookie(
  get: (name: string) => string | undefined,
): OAuthPkceCookiePayload | null {
  const raw = get(OAUTH_PKCE_COOKIE_NAME);
  if (!raw) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed === "object" &&
      typeof parsed.codeVerifier === "string" &&
      parsed.codeVerifier.length > 0
    ) {
      return {
        codeVerifier: parsed.codeVerifier,
        next: typeof parsed.next === "string" ? parsed.next : undefined,
      };
    }
  } catch {
    // Malformed cookie — treat as absent.
  }
  return null;
}

/**
 * Writes the short-lived HttpOnly OAuth PKCE cookie used to bind the OAuth
 * callback code exchange to the browser session that started the flow.
 */
export function writeOAuthPkceCookie(
  set: (name: string, value: string, options: Record<string, unknown>) => void,
  payload: OAuthPkceCookiePayload,
): void {
  set(OAUTH_PKCE_COOKIE_NAME, JSON.stringify(payload), {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure: isProduction(),
    maxAge: OAUTH_PKCE_MAX_AGE_SECONDS,
  });
}

/**
 * Clears the temporary OAuth PKCE cookie immediately after callback handling.
 */
export function clearOAuthPkceCookie(
  set: (name: string, value: string, options: Record<string, unknown>) => void,
): void {
  set(OAUTH_PKCE_COOKIE_NAME, "", {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure: isProduction(),
    maxAge: 0,
  });
}
